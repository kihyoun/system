'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const nodeImage='node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f';
const imageId=/^sha256:[a-f0-9]{64}$/;
const marker='org.system-bootstrapper.cleanup-fixture';
const ownership='com.system-bootstrapper.test-run';
const failureCodes=Object.fromEntries([
  'daemon','lease','build','protected','cli','inventory','sweep','capacity','retire',
  'create-active-container','create-lookalike','create-foreign-container','create-compose-container',
  'create-recovery-volume','create-active-runner-cache','create-legacy-runner-cache',
  'capacity-baseline','inventory-baseline','protected-inventory',
  'retain-active-container','retain-lookalike','retain-compose-container','retain-recovery-volume',
  'retain-active-runner-cache','retain-legacy-runner-cache','retain-active-build-cache','exclude-foreign-container',
  'cli-result','cli-side-effects','create-abandoned-network','create-abandoned-volume','populate-abandoned-volume',
  'create-abandoned-container','create-abandoned-runner-cache','inventory-dry-run','inventory-image',
  'inventory-abandoned-container','inventory-retention','sweep-removal','sweep-scope','sweep-space',
  'sweep-baseline','sweep-running-container','sweep-running-builder','sweep-followup',
  'post-create','post-scratch','post-removal','post-ownership','post-space','post-baseline','capacity-refusal','retire-build-cache','retire-containers','retire-volumes',
  'private-alias-list','private-load','private-inspect-digest','private-tag','private-inspect-pin','private-run',
]
  .map(step=>['cleanup-native-proof-'+step,'cleanup-native-proof-'+step]));

function references(){
  return {node:nodeImage,buildkit:require('../../apps/bootstrapper/dist/modules/project-ci/deliveryPolicy').buildkitImage};
}

function pinnedReference(reference){
  const [,repository,,digest]=/^([^:@]+)(:[^@]+)?@(sha256:[a-f0-9]{64})$/.exec(reference)||[];
  assert(repository,'cleanup-native-image-pin-invalid');
  return {repository,digest};
}

function inspectIdentity(raw){
  try {
    const rows=JSON.parse(raw);
    if(Array.isArray(rows)&&rows.length===1)return {id:rows[0]?.Id,digest:rows[0]?.Descriptor?.digest};
  } catch { /* Unreadable inspection cannot establish image identity. */ }
}

function prepare(output,execute=(args,options)=>execFileSync('docker',args,options)){
  const images={};
  for(const [role,reference] of Object.entries(references())){
    const {digest}=pinnedReference(reference);
    execute(['image','pull',reference],{stdio:['ignore',2,2],timeout:180000});
    const identity=inspectIdentity(execute(['image','inspect',reference],
      {encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:20000}));
    assert(imageId.test(identity?.id||'')&&identity.digest===digest,'cleanup-native-oci-image-handoff-required');
    const archive=path.resolve(output,'cleanup-'+role+'.tar');
    // Export the descriptor directly. A temporary tag on the shared outer
    // daemon can conflict with another build referencing the same public pin.
    execute(['image','save','--output',archive,reference],{stdio:['ignore',2,2],timeout:180000});
    fs.chmodSync(archive,0o600);
    images[role]={id:identity.id,archive};
  }
  return images;
}

function validate(images){
  assert(images&&Object.keys(images).sort().join()===Object.keys(references()).sort().join(),
    'cleanup-native-two-pinned-images-required');
  for(const image of Object.values(images)){
    assert(imageId.test(image?.id||'')&&path.isAbsolute(image?.archive||''),'cleanup-native-invalid-image-input');
    const stat=fs.lstatSync(image.archive);
    assert(stat.isFile()&&!stat.isSymbolicLink(),'cleanup-native-image-archive-required');
  }
}

async function run(candidate){
  const {id,name,daemon,resources,spec}=candidate;
  assert(!spec.restore&&/^[a-f0-9]{24}$/.test(id)&&name==='system-candidate-'+id,'cleanup-native-private-owner-required');
  const owned=kind=>resources.find(item=>item.kind===kind&&item.name===name)?.id;
  assert(owned('container')===daemon&&/^[a-f0-9]{64}$/.test(daemon)&&owned('volume')===name&&
    /^[a-f0-9]{64}$/.test(owned('network')||''),'cleanup-native-private-owner-required');
  const container=JSON.parse(await candidate.call(['container','inspect',daemon]))[0];
  assert(container?.Id===daemon&&container.Name==='/'+name&&container.Config.Labels?.[ownership]===id&&
    container.Config.Image===spec.daemonImage&&container.State.Running&&container.HostConfig.Privileged&&
    container.Config.Cmd?.includes('--host=unix:///var/run/docker.sock')&&container.Config.Cmd?.includes('--label='+marker+'='+id)&&
    !Object.keys(container.HostConfig.PortBindings||{}).length&&
    container.Mounts?.every(mount=>mount.Type==='volume'&&
      ((mount.Name===name&&mount.Destination==='/var/lib/docker')||
       (mount.Name===candidate.backupOwner?.name&&mount.Destination==='/seed-device')))&&
    container.Mounts.some(mount=>mount.Name===name&&mount.Destination==='/var/lib/docker'),
  'cleanup-native-private-owner-required');
  const network=JSON.parse(await candidate.call(['network','inspect',owned('network')]))[0];
  assert(network?.Id===owned('network')&&network.Labels?.[ownership]===id&&
    Object.keys(container.NetworkSettings.Networks||{}).length===1&&
    container.NetworkSettings.Networks?.[name]?.NetworkID===network.Id&&
    (!candidate.cleanupOnly||network.Internal===true),'cleanup-native-private-network-required');

  validate(spec.cleanupImages);
  async function inner(step,args,options){
    try {return await candidate.inner(args,options);}
    catch(error){
      if(error.message!=='docker-exec-failed')throw error;
      throw Object.assign(new Error('cleanup-native-proof-private-'+step,{cause:error}),{
        exitCode:error.exitCode,systemCode:error.systemCode});
    }
  }
  for(const [role,reference] of Object.entries(references())){
    const image=spec.cleanupImages[role];
    const {repository,digest}=pinnedReference(reference);
    const tag=repository+':system-cleanup-handoff-'+id;
    const tagged=()=>inner('alias-list',['image','ls','--all','--filter','reference='+tag,'--format','{{.Repository}}:{{.Tag}}']);
    const inspect=async (step,target)=>inspectIdentity(await inner(step,['image','inspect',target]));
    const expected={id:image.id,digest};
    assert.equal(await tagged(),'','cleanup-native-private-image-tag-conflict');
    await inner('load',['load'],{inputFile:image.archive,timeout:180000,boundedTransport:true});
    assert.deepEqual(await inspect('inspect-digest',digest),expected,'cleanup-native-exact-image-unavailable');
    assert.equal(await tagged(),'','cleanup-native-private-image-tag-conflict');
    // Image load preserves the OCI digest but may omit repository aliases.
    // Bind that verified descriptor only in the owned private daemon.
    await inner('tag',['image','tag',digest,tag]);
    assert.equal(await tagged(),tag,'cleanup-native-private-image-tag-conflict');
    assert.deepEqual(await inspect('inspect-pin',reference),expected,'cleanup-native-exact-image-unavailable');
  }
  const daemonId=await candidate.inner(['info','--format','{{.ID}}']);
  assert(/^[a-zA-Z0-9:.-]{12,128}$/.test(daemonId),'cleanup-native-daemon-identity-unavailable');
  const output=await inner('run',['run','--rm','--pull','never','--network','none','--read-only',
    '--memory','256m','--cpus','1','--pids-limit','128','--cap-drop','ALL','--security-opt','no-new-privileges',
    '--tmpfs','/tmp:rw,size=128m,mode=1777','--mount','type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
    '--entrypoint','node',spec.images.candidate.id,'/system/tests/e2e/cleanup-native-fixture.js',id,daemonId],
  {timeout:300000,boundedTransport:true,failureCodes});
  const evidence=sanitize(JSON.parse(output));
  assert(evidence?.postScratchStorage,'cleanup-native-evidence-invalid');
  candidate.evidence={...candidate.evidence,cleanupNative:evidence};
}

function sanitize(value){
  if(value?.format!=='system-cleanup-native-v1'||value.jobEvidence!=='isolated-job-state-fixture'||
    value.repeatedSweeps!==3||value.protectedResourcesVerified!==true||value.killedOwnerVerified!==true||
    value.capacityVerified!==true||value.cliVerified!==true||value.buildCacheVerified!==true||value.postCleanupVerified!==true||
    !Array.isArray(value.volumeAvailableBytesChange)||value.volumeAvailableBytesChange.length!==3||
    !value.volumeAvailableBytesChange.every(Number.isSafeInteger))return;
  const evidence={format:value.format,jobEvidence:value.jobEvidence,repeatedSweeps:value.repeatedSweeps,
    protectedResourcesVerified:true,killedOwnerVerified:true,capacityVerified:true,cliVerified:true,buildCacheVerified:true,postCleanupVerified:true,
    volumeAvailableBytesChange:[...value.volumeAvailableBytesChange]};
  const post=value.postScratchStorage;
  if(post===undefined)return evidence;
  if(post?.scratchRemoved!==true||post.unverifiedScratchRetained!==true)return;
  const postScratchStorage={scratchRemoved:true,unverifiedScratchRetained:true};
  for(const role of ['volume','snapshot']){
    const {before,after,change}=post[role]||{};
    if(!Number.isSafeInteger(before)||before<0||!Number.isSafeInteger(after)||after<0||
      !Number.isSafeInteger(change)||change!==after-before)return;
    postScratchStorage[role]={before,after,change};
  }
  return {...evidence,postScratchStorage};
}

module.exports={marker,nodeImage,references,prepare,validate,run,sanitize,failureCodes};
