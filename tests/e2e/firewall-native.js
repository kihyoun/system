'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ownership='com.system-bootstrapper.test-run';
const {firewallReceipt:sanitize,firewallHostReceipt:sanitizeHost}=require('../../apps/bootstrapper/dist/modules/firewall/proof');
const {bootFailureCodes}=require('../firewall/systemd-guest');

const namespaceFailureCodes={
  'Firewall namespace fixture requires launcher and inherited namespace isolation.':'firewall-native-namespace-isolation-required',
  'unshare: unshare failed: Operation not permitted':'firewall-native-namespace-creation-refused',
  'unshare: write failed /proc/self/uid_map: Operation not permitted':'firewall-native-namespace-creation-refused',
};
const hostBootFailures=new Set(Object.values(bootFailureCodes));
const specificFailures=new Set([
  'canceled-or-overall-timeout','candidate-overall-timeout','candidate-cleanup-timeout',
  'firewall-native-private-owner-required','firewall-native-verification-image-required',
  'firewall-native-verification-image-mismatch','firewall-native-evidence-invalid',
  'firewall-host-reboot-evidence-invalid',
  ...Object.values(namespaceFailureCodes),
]);

async function operation(name,action) {
  try {
    return await action();
  } catch(cause) {
    if(specificFailures.has(cause?.message)||(name==='host-reboot'&&hostBootFailures.has(cause?.message)))throw cause;
    throw Object.assign(new Error('firewall-native-'+name+'-failed',{cause}),{
      exitCode:cause?.exitCode,systemCode:cause?.systemCode,
    });
  }
}

async function ownedVerifier(candidate) {
  const {id,name,daemon,resources,spec}=candidate;
  const archive=spec.firewallVerifier;
  const owned=(kind)=>resources.find((row)=>row.kind===kind&&row.name===name)?.id;
  assert(!spec.restore&&/^[a-f0-9]{24}$/.test(id)&&name==='system-candidate-'+id&&
    owned('container')===daemon&&/^[a-f0-9]{64}$/.test(daemon)&&owned('volume')===name,
    'firewall-native-private-owner-required');
  assert(/^sha256:[a-f0-9]{64}$/.test(archive?.id||'')&&path.isAbsolute(archive?.archive||''),
    'firewall-native-verification-image-required');
  const stat=fs.lstatSync(archive.archive);
  assert(stat.isFile()&&!stat.isSymbolicLink(),'firewall-native-verification-image-required');
  const [running]=JSON.parse(await candidate.call(['container','inspect',daemon]));
  assert(running?.Id===daemon&&running.Name==='/'+name&&running.Config.Labels?.[ownership]===id&&
    running.Config.Image===spec.daemonImage&&running.State.Running&&running.HostConfig.Privileged&&
    running.Config.Cmd?.includes('--host=unix:///var/run/docker.sock')&&
    !Object.keys(running.HostConfig.PortBindings||{}).length&&running.Mounts?.every((mount)=>
      mount.Type==='volume'&&((mount.Name===name&&mount.Destination==='/var/lib/docker')||
        (mount.Name===candidate.backupOwner?.name&&mount.Destination==='/seed-device'))),
  'firewall-native-private-owner-required');
  return archive;
}

async function verifyImage(candidate,archive) {
  const [image]=JSON.parse(await candidate.inner(['image','inspect',archive.id],{boundedTransport:true}));
  const labels=image?.Config?.Labels;
  const {sourceRevision,sourceTree,ciIdentity}=candidate.spec;
  assert(image?.Id===archive.id&&/^[a-f0-9]{40}$/.test(sourceRevision)&&/^[a-f0-9]{40}$/.test(sourceTree)&&
    Number.isSafeInteger(ciIdentity?.candidateJobId)&&ciIdentity.candidateJobId>0&&
    Number.isSafeInteger(ciIdentity.projectId)&&ciIdentity.projectId>0&&
    labels?.['org.system-bootstrapper.source-revision']===sourceRevision&&
    labels['org.system-bootstrapper.source-tree']===sourceTree&&
    labels['org.system-bootstrapper.test-kind']==='platform'&&
    labels['org.system-bootstrapper.test-project']===String(ciIdentity.projectId)&&
    labels['org.system-bootstrapper.test-job']===String(ciIdentity.candidateJobId),
  'firewall-native-verification-image-mismatch');
}

async function run(candidate) {
  const archive=await operation('owner-validation',()=>ownedVerifier(candidate));
  await operation('verifier-archive-load',()=>candidate.inner(['load'],{
    inputFile:archive.archive,timeout:300000,boundedTransport:true,
  }));
  await operation('verifier-image-check',()=>verifyImage(candidate,archive));
  await operation('module-smoke',()=>require('./firewall-web').verifierSmoke(candidate,archive.id));
  const proof=await operation('namespace-proof',async()=>{
    const output=await candidate.inner(['run','--rm','--pull','never','--network','none','--read-only',
      '--memory','256m','--cpus','1','--pids-limit','128',
      '--cap-drop','ALL','--cap-add','SYS_ADMIN','--cap-add','SETFCAP',
      '--security-opt','no-new-privileges','--security-opt','seccomp=unconfined',
      '--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777','--entrypoint','node',archive.id,
      '/system/tests/firewall/namespace.js'],{timeout:90000,boundedTransport:true,failureCodes:namespaceFailureCodes});
    const receipt=sanitize(JSON.parse(output));
    assert(receipt,'firewall-native-evidence-invalid');
    return receipt;
  });
  candidate.evidence={...candidate.evidence,firewallNative:proof};
}

async function runHost(candidate) {
  const archive=await operation('owner-validation',()=>ownedVerifier(candidate));
  await operation('verifier-image-check',()=>verifyImage(candidate,archive));
  const proof=await operation('host-reboot',async()=>{
    const output=await candidate.inner(['run','--rm','--pull','never','--network','none','--read-only',
      '--memory','4g','--cpus','2','--pids-limit','256','--cap-drop','ALL',
      '--security-opt','no-new-privileges','--tmpfs','/tmp:rw,size=3g,mode=1777',
      '--entrypoint','node',archive.id,'/system/tests/firewall/systemd-guest.js'],
    {timeout:1200000,boundedTransport:true,failureCodes:bootFailureCodes});
    const receipt=sanitizeHost(JSON.parse(output));
    assert(receipt,'firewall-host-reboot-evidence-invalid');
    return receipt;
  });
  candidate.evidence={...candidate.evidence,firewallHost:proof};
}

module.exports={run,runHost,sanitize,sanitizeHost};
