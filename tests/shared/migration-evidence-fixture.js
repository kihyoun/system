'use strict';
function representativeFixture(){
  const workload=require('../e2e/representative-migration');
  const dataset=Array.from({length:workload.objects},(_,index)=>({bytes:workload.objectBytes,sha256:String(index).repeat(64)}));
  const transfer={maxKiBps:workload.maxKiBps,bytes:workload.totalBytes,milliseconds:41000};
  const interruption={maxKiBps:workload.interruptedKiBps,milliseconds:workload.interruptionMilliseconds,
    elapsedMilliseconds:3250,nativeTimeout:true,checkpointUnpublished:true,leasesRetained:true};
  return {workload,dataset,transfer,interruption};
}

function storageMigrationFixture(gitlabImageId) {
  const {workload,dataset,transfer,interruption}=representativeFixture();
  const selectedRestore={configurationSha256:'1'.repeat(64),manifestSha256:'2'.repeat(64),
    ready:true,revisionVerified:true,gitlabImageId};
  const representative=workload.proof(dataset,transfer,{...interruption,previousGenerationResumed:true,dataVerified:true});
  const {storageMigrationStages}=require('../../apps/bootstrapper/dist/modules/release/storageMigrationEvidence');
  return {selectedRestore,representative,stages:storageMigrationStages.map(name=>({name,status:'passed'}))};
}
module.exports={representativeFixture,storageMigrationFixture};
