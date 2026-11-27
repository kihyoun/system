'use strict';
// Runs only inside the owned private candidate, after cold recovery has proved
// existing database, repository, registry, TLS and encrypted-state identity.
const release=require('../../infrastructure/gitlab/security-release.json');
const recovery=require('./recovery');
const trust=require('../../apps/bootstrapper/dist/modules/host-bootstrap/caVerification.service');
const representative=require('./representative-migration');
function sanitizeEvidence(value){
  if(value?.fromImage!==release.fromImage||value.toImage!==release.toImage||
    !/^sha256:[a-f0-9]{64}$/.test(value.fromImageId||'')||!/^sha256:[a-f0-9]{64}$/.test(value.toImageId||''))return undefined;
  const result={fromImage:release.fromImage,toImage:release.toImage,fromImageId:value.fromImageId,toImageId:value.toImageId};
  if(value.runnerImage===release.runner.toImage&&value.runnerVersion===release.runner.toVersion&&value.helperImage===release.runner.helperImage&&value.jobCaBundleSha256===release.jobCaBundleSha256&&[value.runnerImageId,value.fromRunnerImageId,value.helperImageId,value.fromHelperImageId].every(id=>/^sha256:[a-f0-9]{64}$/.test(id||''))){
    result.runnerImage=value.runnerImage;result.runnerImageId=value.runnerImageId;result.fromRunnerImageId=value.fromRunnerImageId;result.helperImageId=value.helperImageId;result.fromHelperImageId=value.fromHelperImageId;
    result.runnerVersion=release.runner.toVersion;result.helperImage=release.runner.helperImage;result.jobCaBundleSha256=release.jobCaBundleSha256;
  }
  for(const name of ['checkpointVerified','migrationVerified','registryVerified','rollbackVerified','securityTrustVerified','runnerUpgradeVerified','runnerManagerIdentityPreserved'])result[name]=value[name]===true;
  const dataset=representative.sanitize(value.representative);
  if(dataset)result.representative=dataset;
  return result;
}
function prepared(candidate){
  if(candidate.spec.gitlabUpgradeAcceptance!==true||!candidate.spec.supportImages?.previousGitlab||!candidate.spec.supportImages?.previousRunner||!candidate.spec.supportImages?.previousHelper||!candidate.spec.supportImages?.helper||!candidate.spec.restore?.base)throw Error('upgrade-restored-candidate-required');
  const imageIds={[release.fromImage]:candidate.spec.supportImages.previousGitlab.id,[release.toImage]:candidate.spec.images.gitlab.id,[release.runner.toImage]:candidate.spec.images.runner?.id,[release.runner.fromImage]:candidate.spec.supportImages.previousRunner.id,[release.runner.helperImage]:candidate.spec.supportImages.helper.id,[release.runner.fromHelperImage]:candidate.spec.supportImages.previousHelper.id};
  if(Object.values(imageIds).some(id=>!/^sha256:[a-f0-9]{64}$/.test(id))||imageIds[release.fromImage]===imageIds[release.toImage]||imageIds[release.runner.fromImage]===imageIds[release.runner.toImage])throw Error('upgrade-distinct-images-required');
  return {imageIds,runnerAliases:{[release.runner.fromImage]:'candidate-runner:under-test',[release.runner.toImage]:'candidate-runner:target'},helperAliases:{[release.runner.fromHelperImage]:'candidate-helper:under-test',[release.runner.helperImage]:'candidate-helper:target'},aliases:{[release.fromImage]:'candidate-gitlab:under-test',[release.toImage]:'candidate-gitlab:target'},options:{sourceRevision:candidate.spec.sourceRevision,
    stateDir:'/state',persistentDir:candidate.spec.restore.base,checkpointDir:'/state/gitlab-upgrades/candidate-'+candidate.id,evidence:'/state/candidate-migration-evidence.json',readyTimeoutSeconds:900}};
}
async function invoke(candidate,action,checkpointSha256){
  const input={...prepared(candidate),action,checkpointSha256};
  if(candidate.spec.representativeMigration===true){
    representative.owned(candidate);
    input.limits={maxKiBps:representative.maxKiBps,interruptedKiBps:representative.interruptedKiBps,
      interruptionMilliseconds:representative.interruptionMilliseconds,
      boundedTransferMilliseconds:representative.boundedTransferMilliseconds};
    input.publicCheckpoint=candidate.spec.publicUpgrade?.edge?.databaseMigration===true;
    if(['interrupt','abort'].includes(action))input.options.checkpointDir+='-interrupted';
  }
  const script=`const fs=require('fs');let raw='';process.stdin.on('data',chunk=>raw+=chunk);process.stdin.on('end',async()=>{try{
    const input=JSON.parse(raw),{release}=require('/system/dist/modules/gitlab-upgrade/types'),{hash}=require('/system/dist/modules/gitlab-upgrade/policy');
    const path=require('node:path'),instrumentCheckpoint=(${representative.instrumentCheckpoint.toString()});
    const {NestFactory}=require('/system/node_modules/@nestjs/core'),{GitLabUpgradeModule}=require('/system/dist/modules/gitlab-upgrade/gitlabUpgrade.module'),{GitLabUpgradeService}=require('/system/dist/modules/gitlab-upgrade/gitlabUpgrade.service');
    const app=await NestFactory.createApplicationContext(GitLabUpgradeModule,{logger:false,abortOnError:false});
    try {
    // These image IDs were loaded from outer-driver archives whose public pins
    // were verified before the network-isolated daemon was created. Only this
    // test adapter supplies aliases; the production CLI requires RepoDigests.
    const engine=app.get(GitLabUpgradeService).create(input.options,{imageIds:input.imageIds,aliases:input.aliases,runnerAliases:input.runnerAliases,helperAliases:input.helperAliases});let result;
    if(input.action==='migrate'||input.action==='interrupt'){
      if(input.action==='interrupt'&&!input.limits)throw Error();
      engine.lock('a'.repeat(64));engine.syncIdle();
      const before=await engine.preflight(release.fromVersion);
      if(before.Image!==engine.image(release.fromImage))throw Error();
      const plan={fromImageId:engine.image(release.fromImage),toImageId:engine.image(release.toImage),sourceRevision:input.options.sourceRevision,configurationSha256:hash(engine.configuration()),runner:engine.runnerPlan()};
      if(input.action==='interrupt'){
        const stats=instrumentCheckpoint(engine,input.limits,true);
        try{await engine.migrate(plan);throw Error();}
        catch(error){
          if(error?.message!=='upgrade-command-checkpoint-timeout'||error.failureKind!=='timeout'||
            !Number.isSafeInteger(stats.elapsed())||engine.owner.checkpointSha256||
            ['checkpoint.json','operation.json'].some(name=>fs.existsSync(path.join(engine.checkpoints,name)))||
            !fs.lstatSync(path.join(engine.checkpoints,'gitlab/data')).isDirectory()||
            fs.readdirSync(path.join(engine.checkpoints,'gitlab/data')).length===0||
            engine.held.length!==4||engine.held.some(lock=>{
              const owner=JSON.parse(fs.readFileSync(path.join(lock,'upgrade-owner.json'),'utf8'));
              return owner.operation!==engine.owner.operation||owner.pid!==process.pid||owner.checkpointSha256!==undefined;
            }))throw Error();
        }
        result={status:'interrupted-checkpoint-copy',interruption:{maxKiBps:input.limits.interruptedKiBps,
          milliseconds:input.limits.interruptionMilliseconds,elapsedMilliseconds:stats.elapsed(),nativeTimeout:true,
          checkpointUnpublished:true,leasesRetained:true}};
        if(input.publicCheckpoint){
          // Preserve the public CLI's own later migration. Complete an
          // independently named verified pressure checkpoint under the still
          // cold, exact native lease, and leave the interrupted path untouched.
          engine.checkpoints+='-pressure';
          const completed=instrumentCheckpoint(engine,input.limits,false);
          try {
            const receipt=engine.snapshot(plan);
            engine.checkpoint(receipt.checkpointSha256);
            if(fs.realpathSync(engine.checkpoints)!==engine.checkpoints)throw Error();
            fs.rmSync(engine.checkpoints,{recursive:true});
            result.transfer=completed.transfer();
          }catch{
            // The original operation still owns only the incomplete checkpoint.
            // The next invocation must recover it even if this pressure copy failed.
          }
        }
      }else{
        const stats=input.limits?instrumentCheckpoint(engine,input.limits,false):undefined;
        result=await engine.migrate(plan);
        if(stats)result.transfer=stats.transfer();
      }
    }else if(input.action==='abort'&&input.limits){
      result=await engine.abort('a'.repeat(64));
      if(engine.held.length!==0||fs.existsSync(path.join(engine.state,'.gitlab-upgrade-lock')))throw Error();
    }else if(input.action==='rollback')result=await engine.rollback(input.checkpointSha256);else throw Error();
    process.stdout.write(JSON.stringify(result));
    }finally{await app.close();}
  }catch{process.exitCode=1;}});`;
  const raw=await candidate.inner(['exec','-i','system_bootstrapper_1','node','-e',script],
    {input:JSON.stringify(input),timeout:1200000}).catch(error=>{
      if(!['interrupt','abort'].includes(action)||['candidate-overall-timeout','canceled-or-overall-timeout'].includes(error.message))throw error;
      throw Error(action==='interrupt'?'representative-migration-native-interruption-not-proven':'representative-migration-abort-not-proven');
    });
  return JSON.parse(raw.split('\n').at(-1));
}
async function run(candidate,dependencies={}){
  const checked=prepared(candidate),call=dependencies.invoke||invoke;
  const workload=candidate.spec.representativeMigration===true?(dependencies.representative||representative):undefined;
  let expected,checkpointSha256,runnerBefore,runnerPromoted,publicSession,dataset,transfer,interruption;
  await candidate.stage('gitlab-upgrade-record-existing-data',async()=>{expected=await (dependencies.recordIdentity||recovery.recordIdentity)(candidate);runnerBefore=await (dependencies.runnerState||runnerState)(candidate,false);});
  if(workload)await candidate.stage('gitlab-upgrade-representative-data',async()=>{
    dataset=await workload.prepare(candidate,expected);
    await workload.verify(candidate,expected,dataset);
  });
  if(workload)await candidate.stage('gitlab-upgrade-representative-interrupted-checkpoint',async()=>{
    const interrupted=await call(candidate,'interrupt');
    if(interrupted.status!=='interrupted-checkpoint-copy')throw Error('representative-migration-native-interruption-not-proven');
    const result=await call(candidate,'abort');
    if(result.status!=='previous-generation-resumed')throw Error('representative-migration-abort-not-proven');
    await workload.verify(candidate,expected,dataset);
    transfer=interrupted.transfer;
    if(candidate.spec.publicUpgrade?.edge?.databaseMigration===true&&!transfer)throw Error('representative-migration-checkpoint-evidence-invalid');
    interruption={...interrupted.interruption,previousGenerationResumed:true,dataVerified:true};
  });
  await candidate.stage('gitlab-upgrade-migrated-data',async()=>{
    if(candidate.spec.publicUpgrade?.edge.databaseMigration) publicSession=await (dependencies.preparePublicMigration||require('./public-upgrade').prepareGitlabMigration)(candidate,expected);
    const result=publicSession?await publicSession.migrate():await call(candidate,'migrate');checkpointSha256=result.checkpointSha256;
    if(result.status!=='promoted'||result.toImage!==release.toImage||!/^[a-f0-9]{64}$/.test(checkpointSha256||''))throw Error('upgrade-checkpoint-proof-invalid');
    await (dependencies.verifyServiceIdentity||recovery.verifyServiceIdentity)(candidate,expected);
    if(workload){
      await workload.verify(candidate,expected,dataset);
      transfer=result.transfer||transfer;
      // The upgrade rehearsal consumes a hypothetical published release before the real rollback.
      candidate.futurePublicationWorkload={...representative.proof(dataset,transfer,interruption),rollbackVerified:false};
    }
    runnerPromoted=await (dependencies.runnerState||runnerState)(candidate,true,runnerBefore);
    candidate.evidence.gitlabUpgrade={fromImage:release.fromImage,toImage:release.toImage,fromImageId:checked.imageIds[release.fromImage],toImageId:checked.imageIds[release.toImage],runnerImage:release.runner.toImage,runnerImageId:runnerPromoted.imageId,runnerVersion:runnerPromoted.version,fromRunnerImageId:runnerBefore.imageId,helperImageId:runnerPromoted.helperImageId,fromHelperImageId:runnerBefore.helperImageId,helperImage:release.runner.helperImage,jobCaBundleSha256:release.jobCaBundleSha256,checkpointVerified:true,migrationVerified:true,registryVerified:false,rollbackVerified:false,securityTrustVerified:false,runnerUpgradeVerified:true,runnerManagerIdentityPreserved:false};
  });
  await candidate.stage('gitlab-upgrade-security-trust',async()=>{
    await (dependencies.verifyTrust||verifyTrust)(candidate);
    candidate.evidence.gitlabUpgrade.securityTrustVerified=true;
  });
  await candidate.stage('gitlab-upgrade-registry-ci',async()=>{
    await candidate.inner(['exec','runner_docker_1','gitlab-runner','verify']);
    await (dependencies.verifyRegistryBlob||recovery.verifyRegistryBlob)(candidate,{expected,runnerImageId:runnerPromoted.imageId,phase:'upgraded'});
    candidate.evidence.gitlabUpgrade.registryVerified=true;
  });
  if(candidate.spec.publicUpgrade)await (dependencies.publicUpgrade||require('./public-upgrade').run)(candidate,expected);
  await candidate.stage('gitlab-upgrade-restored-checkpoint',async()=>{
    const result=publicSession?await publicSession.rollback(checkpointSha256):await call(candidate,'rollback',checkpointSha256);
    if(result.status!=='restored-checkpoint'||result.checkpointSha256!==checkpointSha256)throw Error('upgrade-checkpoint-proof-invalid');
    try {
      if(publicSession)await publicSession.restoreAfterRollback();
      await (dependencies.verifyServiceIdentity||recovery.verifyServiceIdentity)(candidate,expected);
      if(workload){
        await workload.verify(candidate,expected,dataset);
        const proof=representative.sanitize(representative.proof(dataset,transfer,interruption));
        if(!proof)throw Error('representative-migration-checkpoint-evidence-invalid');
        candidate.evidence.gitlabUpgrade.representative=proof;
      }
      const runnerRestored=await (dependencies.runnerState||runnerState)(candidate,false,runnerBefore);
      await (dependencies.verifyRegistryBlob||recovery.verifyRegistryBlob)(candidate,{expected,runnerImageId:runnerRestored.imageId,phase:'rollback'});
      if(publicSession) {
        const actual=await (dependencies.configuration||require('./public-upgrade').configuration)(candidate);
        if(JSON.stringify(actual)!==JSON.stringify(publicSession.originalFiles))throw Error('public-upgrade-original-configuration-not-restored');
      }
      candidate.evidence.gitlabUpgrade.runnerManagerIdentityPreserved=true;
      candidate.evidence.gitlabUpgrade.rollbackVerified=true;
    } finally {if(publicSession)await publicSession.revokeCredential();}
  });
}
async function runnerState(candidate,promoted,previous){
  const version=promoted?release.runner.toVersion:release.runner.fromVersion;
  const image=promoted?candidate.spec.images.runner:candidate.spec.supportImages.previousRunner;
  const helper=promoted?candidate.spec.supportImages.helper:candidate.spec.supportImages.previousHelper;
  const alias=promoted?'candidate-helper:target':'candidate-helper:under-test';
  const container=JSON.parse(await candidate.inner(['inspect','runner_docker_1']))[0];
  const actual=await candidate.inner(['exec','runner_docker_1','gitlab-runner','--version']);
  const actualVersion=/^Version:\s+(\d+\.\d+\.\d+)\s*$/m.exec(actual)?.[1];
  const toml=await candidate.inner(['exec','runner_docker_1','cat','/etc/gitlab-runner/config.toml']);
  const helperPin=promoted?release.runner.helperImage:release.runner.fromHelperImage;
  const selected=/^\s*helper_image\s*=\s*"([^"]+)"\s*$/m.exec(toml)?.[1];
  if(![alias,helperPin].includes(selected))throw Error('upgrade-runner-transition-not-proven');
  // The aliases and public pins were loaded from the same reviewed archives.
  const helperImage=JSON.parse(await candidate.inner(['image','inspect',alias]))[0];
  if(!container.State?.Running||container.Image!==image.id||actualVersion!==version||helperImage.Id!==helper.id)throw Error('upgrade-runner-transition-not-proven');
  const script="const fs=require('fs'),c=require('crypto'),path=require('path');const base=process.argv[1],result={};for(const name of fs.readdirSync(base).sort()){if(!/^[0-9]+$/.test(name))continue;const file=path.join(base,name,'config/.runner_system_id');result[name]=c.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}process.stdout.write(JSON.stringify(result));";
  const identity=JSON.parse(await candidate.inner(['exec','system_bootstrapper_1','node','-e',script,candidate.spec.restore.base+'/runners/runner']));
  if(!Object.keys(identity).length||Object.values(identity).some(value=>!/^[a-f0-9]{64}$/.test(value))||(previous&&JSON.stringify(identity)!==JSON.stringify(previous.identity)))throw Error('upgrade-runner-manager-identity-changed');
  return {version:actualVersion,imageId:container.Image,helperImageId:helperImage.Id,identity};
}
async function verifyTrust(candidate){
  const proof=JSON.parse(await candidate.inner(['exec','system_bootstrapper_1','node','-e',"process.stdout.write(JSON.stringify(new (require('/system/dist/modules/host-bootstrap/caVerification.service').CaVerificationService)().system('/system')))"]));
  if(proof.bundleSha256!==release.jobCaBundleSha256||proof.systemCertificates<50||proof.nodeCertificates<50)throw Error('upgrade-controller-CA-trust-invalid');
  for(const args of [
    ['exec','runner_docker_1','cat','/etc/ssl/certs/ca-certificates.crt'],
    ['run','--rm','--network','none','--entrypoint','cat','candidate-helper:target','/etc/ssl/certs/ca-certificates.crt'],
    ['exec','system_gitlab_1','cat','/opt/gitlab/embedded/ssl/certs/cacert.pem']
  ])trust.check(trust.certificates(await candidate.inner(args)));
}
module.exports={run,prepared,invoke,sanitizeEvidence,verifyTrust,runnerState};
