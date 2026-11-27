'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ownership='com.system-bootstrapper.test-run';
const {firewallReceipt:sanitize}=require('../../apps/bootstrapper/dist/modules/firewall/proof');

async function run(candidate) {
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
  await candidate.inner(['load'],{inputFile:archive.archive,timeout:180000,boundedTransport:true});
  assert.equal(await candidate.inner(['image','inspect','--format','{{.Id}}',archive.id]),archive.id,
    'firewall-native-verification-image-mismatch');
  const output=await candidate.inner(['run','--rm','--pull','never','--network','none','--read-only',
    '--memory','256m','--cpus','1','--pids-limit','128',
    '--cap-drop','ALL','--cap-add','SYS_ADMIN','--cap-add','NET_ADMIN','--cap-add','NET_BIND_SERVICE',
    '--security-opt','no-new-privileges','--security-opt','seccomp=unconfined',
    '--tmpfs','/tmp:rw,size=64m,mode=1777','--entrypoint','node',archive.id,
    '/system/tests/firewall/namespace.js'],{timeout:90000,boundedTransport:true});
  const proof=sanitize(JSON.parse(output));
  assert(proof,'firewall-native-evidence-invalid');
  candidate.evidence={...candidate.evidence,firewallNative:proof};
}

module.exports={run,sanitize};
