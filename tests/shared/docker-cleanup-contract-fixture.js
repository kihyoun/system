'use strict';

const {cleanupAuthority}=require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const containerId='b'.repeat(64);
const imageId='sha256:'+'c'.repeat(64);
const created='2025-01-01T00:00:00Z';
const labels=(env,owner)=>({'org.system-bootstrapper.cleanup-authority':cleanupAuthority(env),...owner});

function containerRow(env,name,owner) {
 return JSON.stringify({
  id:containerId,name:'/'+name,created,labels:labels(env,owner),image:imageId,imageReference:imageId,
  configuredMounts:null,status:'exited',running:false,paused:false,restarting:false,mounts:[],
  networks:{},networkMode:'none',pidMode:'',ipcMode:'private',volumesFrom:null,links:null,ports:null,
  privileged:false,restartPolicy:'',
 });
}

function imageRow(env,name,owner) {
 return JSON.stringify({id:imageId,created,labels:labels(env,owner),tags:[name],digests:null,size:1});
}

module.exports={containerId,imageId,containerRow,imageRow};
