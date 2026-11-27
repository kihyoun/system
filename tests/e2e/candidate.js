'use strict';
const fs=require('fs');
const path=require('path');
const {Candidate,recover}=require('../shared/disposable-candidate');
const {verifyWizardBuildOutput}=require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');

function cleanupAll(directory,dependencies={}) {
  const io=dependencies.fs||fs,restore=dependencies.recover||recover;
  if(!io.existsSync(directory))return true;
  if(!io.lstatSync(directory).isDirectory()||io.lstatSync(directory).isSymbolicLink())return false;
  const records=[];let failed=false,blockedRank=Infinity;
  for(const name of io.readdirSync(directory).filter(name=>/^[a-f0-9]{24}$/.test(name))) {
    const target=path.join(directory,name),filename=path.join(target,'results.json');
    try {
      if(!io.lstatSync(target).isDirectory()||io.lstatSync(target).isSymbolicLink()||
        !io.lstatSync(filename).isFile()||io.lstatSync(filename).isSymbolicLink())throw Error();
      const receipt=JSON.parse(io.readFileSync(filename,'utf8'));
      if(receipt.runId!==name||!Array.isArray(receipt.resources))throw Error();
      // Heavy daemon endpoints must disappear first. Then remove tiny clients,
      // finally the authority that owns their shared network and data volume.
      const rank=receipt.fullAcceptance===true?0:receipt.resources.some(item=>item.kind==='network')?2:1;
      records.push({receipt,target,rank});
    }catch {failed=true;blockedRank=1;}
  }
  records.sort((a,b)=>a.rank-b.rank||a.receipt.runId.localeCompare(b.receipt.runId));
  for(const item of records) {
    if(item.rank>=blockedRank){failed=true;continue;}
    let clean=false;
    try {const instance=restore(item.receipt);clean=instance.cleanup();instance.report(item.target);}
    catch {clean=false;}
    if(!clean){failed=true;blockedRank=Math.min(blockedRank,item.rank+1);}
  }
  return !failed;
}
async function scenario(candidate,reportDirectory,ownership={},dependencies={}) {
  const spec=candidate.spec;
  if(spec.guidedPreviewAcceptance===true&&
    (spec.fullAcceptance!==true||spec.recoveryAcceptance!==true||spec.acmeRenewalAcceptance!==true))throw Error('guided-preview-requires-complete-owned-platform');
  await candidate.start();await candidate.smoke();
  if(spec.buildMetadata)await candidate.stage('routed-build-metadata',async()=>{
    const get=route=>candidate.request(candidate.url+route,{headers:{Host:'wizard.candidate.test'}});
    const controller=await get('/controller-runtime.json');
    const version=controller.status===200&&JSON.parse(controller.body);
    if(!version||Object.keys(version).length!==1||version.version!==spec.buildMetadata.controller.version)
      throw Error('routed-controller-version-mismatch');
    const wizard=await get('/wizard-build.json');
    if(wizard.status!==200)throw Error('routed-wizard-build-metadata-unavailable');
    verifyWizardBuildOutput(JSON.parse(wizard.body),spec.buildMetadata.wizard);
  });
  if(spec.fullAcceptance===true)await candidate.platform();
  if(spec.guidedPreviewAcceptance===true){
    const LocalAcme=dependencies.LocalAcme||require('./local-acme').LocalAcme;
    ownership.acme=new LocalAcme(candidate,reportDirectory);await ownership.acme.start();
    await (dependencies.prepareGuided||require('./guided-preview-platform').prepare)(candidate,ownership.acme);
    candidate.url='https://sync.candidate.test';candidate.gitlabUrl='https://gitlab.candidate.test';
    await (dependencies.guided||require('./guided-preview').run)(candidate);
  }
  if(spec.recoveryAcceptance===true){
    ownership.acmeHandedToRecovery=true;
    await (dependencies.recovery||require('./recovery').run)(candidate,reportDirectory,{acme:ownership.acme});
  }
}
async function main() {
  if(process.env.SYSTEM_DISPOSABLE_CANDIDATE!=='I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION') {
    throw new Error('explicit-disposable-opt-in-and-spec-required');
  }
  if(process.platform!=='linux') throw new Error('linux-driver-required');
  if(process.argv[2]==='cleanup-all' && process.argv.length===4) {
    process.exitCode=cleanupAll(path.resolve(process.argv[3]))?0:1;return;
  }
  if(process.argv[2]==='cleanup' && process.argv.length===4) {
    const receipt=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));
    const instance=recover(receipt);
    const ok=instance.cleanup();
    instance.report(path.dirname(path.resolve(process.argv[3])));
    process.exitCode=ok?0:1; return;
  }
  const cleanupOnly=process.argv[2]==='cleanup-native'&&process.argv.length===4;
  if(!cleanupOnly&&process.argv.length!==3) throw new Error('spec-required');
  const spec=JSON.parse(fs.readFileSync(process.argv[cleanupOnly?3:2],'utf8'));
  if(cleanupOnly||spec.fullAcceptance===true)require('./cleanup-native').validate(spec.cleanupImages);
  if(cleanupOnly){
    // A standalone proof never starts platform services or uses outside peers.
    for(const key of Object.keys(spec))if(!['daemonImage','images','cleanupImages'].includes(key))delete spec[key];
    spec.images={candidate:spec.images?.candidate};
  }
  for(const image of Object.values({...spec.images,...spec.supportImages})) {
    const stat=fs.lstatSync(image.archive);
    if(!stat.isFile() || stat.isSymbolicLink()) throw new Error('regular-image-archives-required');
  }
  // Only the tracked public example is accepted, never a private workstation config.
  spec.example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  const reportDirectory=instance=>path.join(__dirname,'../../test-results/e2e',instance.id);
  const progress=({name,status,milliseconds,reason,systemCode})=>{
    // Only source-owned stage names and sanitized error codes, never argv or output.
    if(!/^[a-z][a-z0-9-]{0,80}$/.test(name)||!['started','passed','failed'].includes(status))return;
    console.log('[candidate] '+name+': '+status+(Number.isFinite(milliseconds)?' ('+milliseconds+' ms)':'')+
      (reason?' '+reason:'')+(systemCode?' '+systemCode:''));
  };
  const candidate=new Candidate(spec,{checkpoint:instance=>instance.report(reportDirectory(instance)),progress,cleanupOnly});
  candidate.report(reportDirectory(candidate));
  console.log('Disposable candidate run: '+candidate.id);
  const cancel=()=>{candidate.canceled=true;};
  process.on('SIGINT',cancel); process.on('SIGTERM',cancel);
  let failed=false;const ownership={};
  try {if(cleanupOnly)await candidate.start();else await scenario(candidate,reportDirectory,ownership);}
  catch { failed=true; console.error('Disposable candidate failed; see sanitized stage report.'); }
  finally {
    if(!candidate.cleanup()) failed=true;
    if(ownership.acme&&!ownership.acmeHandedToRecovery&&!ownership.acme.cleanup())failed=true;
    candidate.report(reportDirectory(candidate));
    process.removeListener('SIGINT',cancel); process.removeListener('SIGTERM',cancel);
  }
  process.exitCode=failed?1:0;
}
if(require.main===module) main().catch(()=>{console.error('Invalid disposable candidate invocation.');process.exitCode=1;});
module.exports={main,cleanupAll,scenario};
