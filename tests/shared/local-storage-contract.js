'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const vm=require('node:vm');
const {EventEmitter}=require('node:events');
const {test}=require('node:test');
const storage=require('../e2e/local-storage');
const {Candidate,LABEL}=require('./disposable-candidate');

test('backup media has an independent journaled owner and shares cancellation/deadline',async()=>{
  const calls=[],parent={spec:{fullAcceptance:true,recoveryAcceptance:true},deadline:123,checkpoint:owner=>calls.push(['checkpoint',owner.id]),canceled:false};
  class Owner {
    constructor(spec,options){this.spec=spec;this.id='b'.repeat(24);this.name='system-candidate-'+this.id;this.checkpoint=options.checkpoint;}

    async create(kind,args){calls.push([kind,args]);return this.name;}
  }
  const mounts=await storage.prepareOwner(parent,{Owner});
  assert.equal(parent.backupOwner.spec.fullAcceptance,false);
  assert.equal(parent.backupOwner.spec.recoveryAcceptance,false);
  assert.equal(parent.backupOwner.deadline,parent.deadline);
  assert.equal(calls[0][0],'checkpoint','the independent receipt exists before backup volume creation');
  assert.deepEqual(mounts,['--mount','type=volume,source='+parent.backupOwner.name+',target=/seed-device']);
  assert(calls[1][1].includes(LABEL+'='+parent.backupOwner.id));
  parent.canceled=true;assert.equal(parent.backupOwner.canceled,true);
});

test('local preparation invokes committed host-root guard without backup medium or Docker socket',async()=>{
  const calls=[],candidate={inner:async args=>calls.push(args)};
  await storage.prepareLocal(candidate,'/candidate-data/platform');
  const command=calls[0];
  assert(command.includes('type=bind,src=/,dst=/host'));
  assert(command.includes('PERSISTENCE_MODE=local'));
  assert.equal(command.at(-1),'prepare-local');
  assert(!command.some(value=>value.includes('docker.sock')||value.includes('dst=/seed')||value.startsWith('SEED_')));
  await assert.rejects(()=>storage.prepareLocal(candidate,'/production'),/owned-root/);
  assert.equal(calls.length,1);
});

test('missing backup refusal must preserve the running service and never treats transport failure as success',async()=>{
  const calls=[],candidate={daemon:'owned',call:async args=>{calls.push(args);return 'absent';},inner:async args=>{
    if(args[0]==='inspect')return 'a'.repeat(64)+' true 0';
    throw Object.assign(Error('seed-target-unavailable'),{exitCode:1});
  }};
  await storage.refuseMissingTarget(candidate);
  assert.equal(candidate.missingBackupGuardVerified,true);
  candidate.inner=async args=>{if(args[0]==='inspect')return 'a'.repeat(64)+' true 0';throw Error('docker-exec-failed');};
  await assert.rejects(()=>storage.refuseMissingTarget(candidate),/docker-exec-failed/);
});

test('local data proof rejects permanent Seed bindings and checks the real storage marker',async()=>{
  const candidate={daemon:'owned',call:async args=>args.includes('cat')?'system-bootstrapper-persistence-v1':'local',
    inner:async()=>JSON.stringify([{Mounts:[]},{Mounts:[]}])};
  await storage.verifyLocalLive(candidate,'/candidate-data/platform');
  assert.equal(candidate.localLiveVerified,true);
  candidate.inner=async()=>JSON.stringify([{Mounts:[{Destination:'/seed',Source:storage.SEED}]},{Mounts:[]}]);
  await assert.rejects(()=>storage.verifyLocalLive(candidate,'/candidate-data/platform'),/permanent-backup-binding/);
  candidate.call=async()=> 'wrong-marker';
  await assert.rejects(()=>storage.verifyLocalLive(candidate,'/candidate-data/platform'),/live-not-on-root/);
});

test('backup target detaches before absence verification and cleanup will not remove media while a daemon survives',async()=>{
  const calls=[],candidate={daemon:'owned',call:async args=>{calls.push(args);return calls.length===1?'':'absent';}};
  await storage.detach(candidate);
  assert(calls[0].at(-1).includes('umount /external-seed; umount /seed-device'));
  assert(calls[1].at(-1).includes('test ! -e /external-seed/seed'));
  let removed=false;
  const owner=Object.create(Candidate.prototype);
  Object.assign(owner,{id:'a'.repeat(24),name:'system-candidate-'+'a'.repeat(24),resources:[{kind:'container',id:'b'.repeat(64),name:'system-candidate-'+'a'.repeat(24)}],results:[],
    exec:args=>{if(args[1]==='ls')return JSON.stringify({ID:'b'.repeat(12)});throw Error('daemon unavailable');},
    backupOwner:{cleanup(){removed=true;return true;},checkpoint(){}}});
  assert.equal(owner.cleanup(),false);
  assert.equal(removed,false);
});

test('public upgrade reuses the owned device while its configured backup target is detached',async()=>{
  const calls=[],candidate={daemon:'owned',call:async args=>{calls.push(args);return calls.length===1?'':'absent';}};
  await storage.detach(candidate,{retainDevice:true});
  assert.equal(calls[0].at(-1),'umount /external-seed; rmdir /external-seed');
  assert(calls[1].at(-1).includes('test ! -e /external-seed/seed'));
});

function corruptionFixture(t,failure) {
  const native=require('../../apps/bootstrapper/dist/modules/storage/manifest');
  const {ensureSeedRepository}=require('../../apps/bootstrapper/dist/modules/storage/retention');
  const {restoreEmpty}=require('../../apps/bootstrapper/dist/modules/storage/validation');
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-storage-'));
  const medium=path.join(temporary,'external'),live=path.join(temporary,'live'),seed=path.join(medium,'seed');
  const image='candidate-gitlab:under-test',imageId='sha256:'+'d'.repeat(64);
  const scratch=storage.MOUNT+'/.candidate-corrupt-seed.';
  const base='/recovered-data/platform';
  const proof='srv/gitlab/config/.storage-acceptance-proof';
  const liveDirs=['gitlab/config','gitlab/logs','gitlab/data','ssl','host/letsencrypt'];
  const previousImage=process.env.GITLAB_IMAGE,previousId=process.env.GITLAB_IMAGE_ID;
  process.env.GITLAB_IMAGE=image;process.env.GITLAB_IMAGE_ID=imageId;
  t.after(()=>{
    if(previousImage===undefined)delete process.env.GITLAB_IMAGE;else process.env.GITLAB_IMAGE=previousImage;
    if(previousId===undefined)delete process.env.GITLAB_IMAGE_ID;else process.env.GITLAB_IMAGE_ID=previousId;
    fs.rmSync(temporary,{recursive:true,force:true});
  });
  for(const directory of liveDirs)fs.mkdirSync(path.join(live,directory),{recursive:true,mode:0o700});
  fs.mkdirSync(seed,{recursive:true,mode:0o700});
  const generations=[];
  for(const key of ['1','2']){
    const generation='g-'+key.repeat(32)+'-abcdef';
    const stage=path.join(seed,'.harvest-'+generation);
    for(const directory of ['srv/gitlab/config','srv/gitlab/log','srv/gitlab/data','ssl','letsencrypt']){
      fs.mkdirSync(path.join(stage,directory),{recursive:true,mode:0o700});
    }
    if(generations.length)fs.linkSync(path.join(generations[0].root,proof),path.join(stage,proof));
    else {
      fs.writeFileSync(path.join(stage,proof),'storage-seed-fixture',{mode:0o600,flag:'wx'});
      fs.utimesSync(path.join(stage,proof),1760000000.123456,1760000000.123456);
    }
    native.create(stage,{generation,repository:ensureSeedRepository(seed),owner:'coordinated'});
    generations.push(native.publish(seed,stage));
  }
  const originalCurrent=fs.readlinkSync(path.join(seed,'current'));
  const inspect=()=>generations.map(({root})=>{
    const {entries,publication}=native.verify(root);
    const metadata=entries.map(entry=>{
      const {ino,mtimeNs,nlink,mode}=fs.lstatSync(path.join(root,entry.path),{bigint:true});
      return {ino,mtimeNs,nlink,mode};
    });
    return {entries,publication,metadata};
  });
  const prior=inspect();
  const proofIndex=prior[0].entries.findIndex(entry=>entry.path===proof);
  assert.equal(prior[0].metadata[proofIndex].ino,prior[1].metadata[proofIndex].ino);
  assert.equal(prior[0].metadata[proofIndex].nlink,2n);
  const real=value=>value.replaceAll(storage.MOUNT,medium).replaceAll(base,live);
  const operations=[],preexisting='a'.repeat(64),unresolved='b'.repeat(64);
  let isolated;
  const candidate={
    daemon:'owned',stage:Candidate.prototype.stage,results:[],now:()=>0,checkpoint:()=>{},
    async call(args){
      const [,daemon,command,...operands]=args;
      assert.equal(daemon,'owned');
      if(command==='mktemp'){
        assert.deepEqual(operands,['-d',scratch+'XXXXXX']);
        isolated=execFileSync(command,operands.map(real),{encoding:'utf8'}).trim();
        return isolated.replace(medium,storage.MOUNT);
      }
      if(command==='sh'&&operands[1].includes('rm -rf --')){
        assert.equal(operands[3],isolated.replace(medium,storage.MOUNT));
        assert.match(operands[4],/^[0-9]+:[0-9]+$/);
        operations.push('cleanup');
        if(failure==='cleanup')throw Object.assign(Error('private-cleanup-path'),{exitCode:1});
      }
      if(command==='sh'&&operands[1].includes('contents=$(ls')&&failure==='missing-live')
        fs.rmdirSync(path.join(live,'gitlab/data'));
      try{return execFileSync(command,operands.map(real),{encoding:'utf8'}).trim();}
      catch(error){throw Object.assign(error,{exitCode:error.status});}
    },
    async inner(args,options){
      if(args[0]==='container'){
        const corruptRan=operations.some(step=>Array.isArray(step)&&step.join(':')==='restore:isolated');
        if(args[1]==='inspect'){
          const id=args.at(-1),label='system-storage-restore-'+id.slice(0,24);
          assert.deepEqual(args.slice(2,3),['--format']);
          assert(args[3].includes('.Config.Labels')&&args[3].includes('.HostConfig.RestartPolicy.Name'));
          return JSON.stringify({id,name:'/'+label,label,state:id===unresolved&&failure==='running-helper'?'running':'exited',
            exit:1,running:id===unresolved&&failure==='running-helper',paused:false,restarting:false,dead:false,restartPolicy:'no'});
        }
        assert.deepEqual(args,['container','ls','--all','--quiet','--no-trunc','--filter','label=org.system-bootstrapper.storage-operation']);
        operations.push('helper-inventory');
        const prior=['preexisting-helper','helper-cleanup','running-helper'].includes(failure)?[preexisting]:[];
        if(corruptRan&&['helper-cleanup','running-helper'].includes(failure))prior.unshift(unresolved);
        if(corruptRan&&failure==='unknown-helper')return 'private-inventory-token';
        return prior.join('\n');
      }
      if(args[0]==='image'){
        assert.deepEqual(args,['image','inspect','--format','{{.Id}}',image]);
        return imageId;
      }
      if(args[0]==='run'){
        assert(args.includes('type=bind,src='+isolated.replace(medium,storage.MOUNT)+',dst=/seed'));
        assert(args.includes('--read-only')&&args.includes('--pull')&&args.includes('never'));
        assert(args.includes('GITLAB_IMAGE='+image)&&args.includes('GITLAB_IMAGE_ID='+imageId));
        let value;
        vm.runInNewContext(args.at(-2),{require:name=>name.startsWith('/system/dist/')
          ? require('../../apps/bootstrapper/dist/'+name.slice('/system/dist/'.length)) : require(name),
        process:{argv:['node',isolated],stdout:{write:output=>{value=output;}}}});
        return value;
      }
      assert(args.includes('/system/dist/modules/storage/entry.js'));
      assert(args.includes('launch')&&args.includes('restore'));
      const override=args.find(arg=>arg.startsWith('SEED_DIR='));
      const target=override?real(override.slice('SEED_DIR='.length)):seed;
      const checkOnly=args.includes('--check-only');
      operations.push([checkOnly?'check':'restore',target===seed?'original':'isolated']);
      if(failure==='nonempty-success'&&!override||failure==='corrupt-success'&&override&&!checkOnly)return '';
      if(failure==='transport'&&override&&!checkOnly)throw Object.assign(Error('private-transfer-token'),{systemCode:'ETIMEDOUT',noRetry:true});
      if(failure==='unconfirmed-refusal'&&override&&!checkOnly)
        throw Object.assign(Error('seed-payload-invalid'),{exitCode:1,uncertain:true});
      if(checkOnly)assert.equal(options.timeout,null);
      if(override&&!checkOnly)assert.equal(options.failureCodes['Seed operation failed: seed-payload-invalid.'],'seed-payload-invalid');
      try{
        restoreEmpty(live);
        const result=native.inspectGeneration(target,undefined,true);
        assert.equal(result.identity.gitlabImage,image);
        assert.equal(result.identity.gitlabImageId,imageId);
        assert(result.record.publication?.mtimeNs.length>0);
        assert(checkOnly,'the native verifier should refuse corrupt payload before restore can write');
      }catch(error){throw Object.assign(error,{exitCode:1});}
    },
  };
  const unchanged=(markerRetained=false)=>{
    assert.deepEqual(inspect(),prior);
    assert.equal(fs.readlinkSync(path.join(seed,'current')),originalCurrent);
    assert.equal(native.current(seed),generations[1].root);
    if(markerRetained){
      assert.equal(fs.readFileSync(path.join(live,'gitlab/data/.storage-existing'),'utf8'),'retained');
      assert.deepEqual(fs.readdirSync(path.join(live,'gitlab/data')),['.storage-existing']);
    }else if(failure==='missing-live'){
      assert.equal(fs.existsSync(path.join(live,'gitlab/data')),false);
    }else restoreEmpty(live);
  };
  return {candidate,unchanged,operations,isolated:()=>isolated};
}

test('corrupt restore uses a fully verified isolated Seed and preserves two native generations sharing a file',async t=>{
  const f=corruptionFixture(t);
  await storage.refuseInvalidRestore(f.candidate,'/recovered-data/platform');
  // Both publications, their files/directories, and the current link must still
  // pass the same native checks used by a subsequent valid restore.
  f.unchanged();
  assert.deepEqual(f.operations,['helper-inventory',['restore','original'],'helper-inventory',
    ['check','isolated'],'helper-inventory',['restore','isolated'],'helper-inventory','cleanup']);
  assert.equal(f.candidate.invalidRestoreGuardVerified,true);
  assert.equal(fs.existsSync(f.isolated()),false);
});

test('corrupt restore settles independently from a previously exited original-Seed helper',async t=>{
  const f=corruptionFixture(t,'preexisting-helper');
  await storage.refuseInvalidRestore(f.candidate,'/recovered-data/platform');
  f.unchanged();
  assert.equal(f.candidate.invalidRestoreGuardVerified,true);
  assert.equal(fs.existsSync(f.isolated()),false);
});

test('negative restore reports the failed phase and retains unresolved inputs',async t=>{
  const {recover}=require('./disposable-candidate');
  const cases=[
    ['nonempty-success','storage-restore-nonempty-not-refused'],
    ['corrupt-success','storage-restore-corrupt-not-refused'],
    ['transport','storage-restore-corrupt-transport-failed',{systemCode:'ETIMEDOUT'}],
    ['unconfirmed-refusal','storage-restore-corrupt-transport-failed'],
    ['helper-cleanup','storage-restore-helper-settlement-unverified'],
    ['running-helper','storage-restore-helper-inventory-unverified'],
    ['unknown-helper','storage-restore-helper-inventory-unverified'],
    ['missing-live','storage-restore-live-readback-unrecognized-exit',{exitCode:1}],
    ['cleanup','storage-restore-isolated-cleanup-unrecognized-exit',{exitCode:1}],
  ];
  for(const [failure,reason,details={}]of cases)await t.test(failure,async t=>{
    const f=corruptionFixture(t,failure);
    await assert.rejects(()=>storage.refuseInvalidRestore(f.candidate,'/recovered-data/platform'),error=>{
      assert.equal(error.message,reason);
      if(failure==='unconfirmed-refusal')assert.equal(error.uncertain,true);
      if(failure==='transport')assert.equal(error.noRetry,true);
      return true;
    });
    assert.equal(f.candidate.invalidRestoreGuardVerified,undefined);
    assert.equal(f.operations.includes('cleanup'),failure==='cleanup');
    if(failure==='nonempty-success')assert.equal(f.isolated(),undefined);
    else assert.equal(fs.existsSync(f.isolated()),true);
    f.unchanged(failure==='nonempty-success');
    const receipt=recover({runId:'a'.repeat(24),resources:[],results:f.candidate.results});
    assert.deepEqual(receipt.results,[{name:'storage-refuse-nonempty-and-corrupt-restore',status:'failed',milliseconds:0,reason,...details}]);
    assert(!JSON.stringify(receipt.results).includes('private-'));
  });
});

test('restored receipts retain only the bounded native storage proof fields',()=>{
  const {recover}=require('./disposable-candidate');
  const expected={localLiveVerified:true,externalSeedRestored:true,backupDetached:true,missingBackupGuardVerified:true,globalLeaseVerified:true,invalidRestoreGuardVerified:false};
  const receipt={runId:'a'.repeat(24),resources:[],results:[],evidence:{storage:{...expected,private:'never publish this value'}}};
  assert.deepEqual(recover(receipt).evidence.storage,expected);
});

test('fresh restore takes a real owned startup lease and proves settlement before releasing it',async t=>{
  const {startupBegin,startupFinish,helperLeaseReleased}=require('../../apps/bootstrapper/dist/modules/storage/lease');
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-startup-lease-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const lock=path.join(state,'.storage-operation-lock'),helper='system-storage-restore-'+'a'.repeat(24);
  fs.mkdirSync(lock,{mode:0o700});
  assert.equal(helperLeaseReleased(state,helper),false,'the previous bare barrier leaves the helper unresolved');
  fs.rmdirSync(lock);
  const calls=[],candidate={inner:async args=>{
    calls.push(args);
    if(args.includes('startup-begin'))return startupBegin(state,args.at(-1));
    if(args.includes('startup-finish')){
      startupFinish(state,args.find(arg=>arg.startsWith('SYSTEM_STARTUP_OPERATION=')).split('=')[1]);
      return '';
    }
    if(args.includes('launch')){
      assert.deepEqual(args.slice(-3),['/system/dist/modules/storage/entry.js','launch','restore']);
      assert(fs.existsSync(path.join(lock,'startup-owner.json')));
      assert.equal(helperLeaseReleased(state,helper),true);
      throw Object.assign(Error('storage-operation-busy'),{exitCode:1});
    }
    return '';
  }};
  await storage.refuseLockedLive(candidate,'restore');
  assert.equal(candidate.globalLeaseVerified,true);
  assert.equal(fs.existsSync(lock),false);
  assert.deepEqual(calls.map(args=>args.includes('launch')?'launch':args[0]==='exec'?args.find(arg=>arg.startsWith('startup-')):args[0]),
    ['ps','container','startup-begin','launch','container','ps','startup-finish']);
});

function restartedControlFixture(responses={},readinessMilliseconds=5000,deadline=20000,control={}) {
  let time=0,restarted=false;
  const requests=[],results=[],commands=[],scripts=[],config=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  let pushed=false;
  const candidate={daemon:'owned',spec:{readinessMilliseconds},secrets:{user:'fixture-user',password:'private-fixture-password'},
    now:()=>time,deadline,sleep:async milliseconds=>{time+=milliseconds;},checkpoint:()=>{},results,
    stage:Candidate.prototype.stage,wait:Candidate.prototype.wait,call:async()=>'absent',
    inner:async(args,options)=>{
      commands.push(args);
      if(args[0]==='inspect')return args.includes('{{json .NetworkSettings.Networks}}')?JSON.stringify({bridge:{Gateway:'172.17.0.1'}}):
        JSON.stringify({id:restarted&&control.replaced?'other-controller':'owned-controller',image:'controller-image',
          started:restarted&&!control.noRestart||pushed&&control.pushRestart?'later':'earlier',running:true});
      if(args[0]==='restart'){restarted=true;return 'system_bootstrapper_1';}
      const input=JSON.parse(options.input);
      if(Object.hasOwn(input,'user')){
        assert.equal(input.user,candidate.secrets.user);assert.equal(input.password,candidate.secrets.password);
        scripts.push({source:args.at(-1),input:options.input});
        pushed=true;return 'accepted';
      }
      requests.push({host:input.host,route:input.route});
      assert.equal(input.certificate,'/ssl/live/recovery-fixture/fullchain.pem');
      if(input.route==='/')return JSON.stringify({status:200,body:'<html>Wizard ready</html>'});
      if(input.route==='/login')assert.deepEqual(JSON.parse(input.options.body),{username:candidate.secrets.user,password:candidate.secrets.password});
      else assert.equal(input.options.headers.Authorization,'Bearer private-fixture-token');
      const pending=responses[input.route],reply=typeof pending==='function'?pending():pending?.shift();
      if(reply instanceof Error)throw reply;
      if(reply!==undefined)return JSON.stringify(typeof reply==='number'?{status:reply,body:'private-response-with-secrets'}:reply);
      return JSON.stringify({status:200,body:JSON.stringify(input.route==='/login'?{accessToken:'private-fixture-token'}:
        input.route==='/config/main'?{data:config}:[{filename:'.wizard.env'}])});
    }};
  return {candidate,requests,results,commands,scripts,time:()=>time,run:()=>candidate.stage('storage-detached-backup-normal-operation',()=>storage.verifyControlWithoutBackup(candidate))};
}

test('detached backup no-op Push preserves the controller, then explicit restart waits for Sync and retries configuration endpoints',async()=>{
  const f=restartedControlFixture({'/login':[502,new Error('private-transport-details')],'/config/main':[503],'/config/projects':[504]});
  await f.run();
  assert.equal(f.candidate.backupDetached,true);assert.equal(f.time(),4000);
  assert.deepEqual(f.requests.map(({route})=>route),['/','/login','/login','/login','/config/main','/config/main','/config/projects','/config/projects']);
  assert.equal(f.requests[0].host,'wizard.candidate.test');
  assert(f.requests.slice(1).every(request=>request.host==='sync.candidate.test'));
  assert.deepEqual(f.commands.filter(args=>args[0]==='restart'),[['restart','--time','30','system_bootstrapper_1']]);
  assert(!f.commands.some(args=>args.includes('{{.RestartCount}}')),'manual restart is verified through start time, not automatic restart count');
  assert.equal(f.results.at(-1).status,'passed');assert(!JSON.stringify(f.results).includes('private-'));
});

test('detached backup proof rejects a restarted no-op Push or a replaced controller and never marks either accepted',async()=>{
  for(const [control,reason]of [[{pushRestart:true},'storage-unchanged-push-restarted-controller'],
    [{replaced:true},'storage-restart-controller-identity-changed']]){
    const f=restartedControlFixture({},5000,20000,control);
    await assert.rejects(f.run,{message:reason});
    assert.equal(f.time(),0);assert.notEqual(f.candidate.backupDetached,true);
    assert.equal(f.commands.filter(args=>args[0]==='restart').length,control.pushRestart?0:1);
  }
});

test('detached backup startup proof requires an actual changed start time within the shared deadline',async()=>{
  const f=restartedControlFixture({},5000,2500,{noRestart:true});
  await assert.rejects(f.run,{message:'canceled-or-overall-timeout'});
  assert.notEqual(f.candidate.backupDetached,true);
});

test('actual detached Push transport accepts only an authenticated no-op response without a requested restart',async()=>{
  const f=restartedControlFixture();await f.run();
  for(const [response,accepted]of [
    [{applyMode:'none',status:{needRestart:false}},true],
    [{applyMode:'none',status:{needRestart:true}},false],
    [{applyMode:'routing',status:{needRestart:false}},false],
    [{applyMode:'restart',status:{needRestart:true}},false],
    [{},false]]){
    const input=JSON.parse(f.scripts[0].input),calls=[],stdin=new EventEmitter();
    let output='',exitCode;
    const done=new Promise(resolve=>{
      const process={stdin,stdout:{write:value=>{output+=value;resolve();}},set exitCode(value){exitCode=value;resolve();}};
      vm.runInNewContext(f.scripts[0].source,{Buffer,process,require:name=>{
        if(name==='fs')return {readFileSync:filename=>Buffer.from(filename.endsWith('.zip')?'archive':'certificate')};
        if(name==='crypto')return require('node:crypto');
        assert.equal(name,'https');
        return {request:(options,callback)=>{
          calls.push(options);const request=new EventEmitter();
          request.end=body=>queueMicrotask(()=>{
            if(options.path==='/login')assert.deepEqual(JSON.parse(body),{username:input.user,password:input.password});
            else {assert.equal(options.path,'/config/zip');assert.equal(options.headers.Authorization,'Bearer fixture-token');}
            const reply=new EventEmitter();reply.statusCode=200;callback(reply);
            reply.emit('data',Buffer.from(JSON.stringify(options.path==='/login'?{accessToken:'fixture-token'}:response)));reply.emit('end');
          });return request;
        }};
      }});
      stdin.emit('data',f.scripts[0].input);stdin.emit('end');
    });
    await done;
    assert.deepEqual(calls.map(call=>call.path),['/login','/config/zip']);
    assert(calls.every(call=>call.rejectUnauthorized===true&&call.timeout===10000));
    assert.equal(output,accepted?'accepted':'');assert.equal(exitCode,accepted?undefined:1);
  }
});

test('post-restart Sync rejects bad credentials and forbidden configuration immediately without exposing response data',async()=>{
  for(const route of ['/login','/config/main','/config/projects'])for(const status of [401,403]){
    const f=restartedControlFixture({[route]:[status]});
    await assert.rejects(f.run, {message:route==='/login'?'recovery-sync-login-failed':'recovery-fetch-failed'});
    assert.equal(f.requests.filter(request=>request.route===route).length,1);
    assert.equal(f.requests.at(-1).route,route);assert.equal(f.time(),0);
    assert.notEqual(f.candidate.backupDetached,true);assert.equal(f.results.at(-1).status,'failed');
    assert(!JSON.stringify(f.results).includes('private-'));
  }
});

test('post-restart Sync readiness retains its finite retry window and shared cancellation deadline',async()=>{
  for(const [deadline,reason,expectedTime]of [[20000,'readiness-timeout',3000],[1500,'canceled-or-overall-timeout',2000]]){
    const f=restartedControlFixture({'/login':()=>({status:502,body:'private-proxy-response'})},3000,deadline);
    await assert.rejects(f.run,{message:reason});
    assert.equal(f.time(),expectedTime);assert.equal(f.requests.filter(request=>request.route==='/login').length,expectedTime/1000);
    assert.equal(f.results.at(-1).reason,reason);assert.notEqual(f.candidate.backupDetached,true);
    assert(!JSON.stringify(f.results).includes('private-'));
  }
});

// Exercise the same Candidate.call used by the full-platform CI, not just a
// mocked storage adapter. Advance a virtual clock past the previous 30 s cap.
test('full acceptance waits for native storage refusal and retains a shared deadline',async()=>{
  const example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  const id='sha256:'+'a'.repeat(64),archive=path.resolve('fixture.tar'),calls=[];
  let clock=0,lock=false;
  const operation='startup-'+'a'.repeat(32);
  const candidate=new Candidate({example,daemonImage:'docker:29-dind@'+id,fullAcceptance:true,
    guidedPreviewAcceptance:true,gitlabUpgradeAcceptance:true,publicUpgrade:{},
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id,archive}]))},
    {now:()=>clock,sleep:async ms=>{clock+=ms;},docker:(args,options)=>{
      calls.push({args,timeout:options.timeout});
      if(args.includes('startup-begin')){lock=true;return operation;}
      if(args.includes('startup-finish')){assert(lock&&args.includes('SYSTEM_STARTUP_OPERATION='+operation));lock=false;return '';}
      if(args.includes('launch')){
        assert(lock);assert(options.timeout>3600000,'native helper must not be cut off by transport');
        clock+=35000;
        throw Object.assign(Error('storage-operation-busy'),{exitCode:1});
      }
      return '';
    }});
  candidate.daemon='owned';
  assert.equal(candidate.deadline,360*60000);
  await storage.refuseLockedLive(candidate,'restore');
  assert.equal(candidate.globalLeaseVerified,true);assert.equal(lock,false);
  assert.equal(calls.filter(call=>call.args.includes('launch')).length,1);
  assert.equal(clock,35000);
  // An ordinary operation inherits the remaining absolute budget even with a
  // legacy numeric limit. Explicit diagnostics and readiness keep their bounds.
  await candidate.call(['info'],{timeout:1000});
  assert.equal(calls.at(-1).timeout,candidate.deadline-clock);
  await candidate.call(['info'],{timeout:5000,boundedTransport:true});
  assert.equal(calls.at(-1).timeout,5000);
  await candidate.wait(async()=>{await candidate.call(['info'],{timeout:5000});return true;},2000);
  assert.equal(calls.at(-1).timeout,5000);
  assert.equal(candidate.polling,undefined);
  await candidate.stage('system-beta-native-stop',()=>candidate.call(['info'],{timeout:30000}));
  assert.equal(calls.at(-1).timeout,30000);
  clock=candidate.deadline;
  const count=calls.length;
  await assert.rejects(()=>candidate.call(['info']),/canceled-or-overall-timeout/);
  assert.equal(calls.length,count);
});

test('uncertain refusal or unresolved helper never releases the fixture lock or publishes acceptance',async t=>{
  for(const failure of ['transport','unresolved-helper'])await t.test(failure,async()=>{
    const calls=[];
    let launched=false;
    const id='b'.repeat(64),label='system-storage-restore-'+'a'.repeat(24);
    const candidate={inner:async(args,options)=>{
      calls.push({args,options});
      if(args.includes('startup-begin'))return 'startup-'+'c'.repeat(32);
      if(args.includes('launch')){
        launched=true;
        if(failure==='transport')throw Object.assign(Error('docker-exec-failed'),{systemCode:'ETIMEDOUT'});
        throw Object.assign(Error('storage-operation-busy'),{exitCode:1});
      }
      if(args[0]==='container'&&launched){
        if(args[1]==='ls')return id;
        return JSON.stringify({id,name:'/'+label,label,state:'exited',exit:1,running:false,paused:false,
          restarting:false,dead:false,restartPolicy:'no'});
      }
      return '';
    }};
    await assert.rejects(()=>storage.refuseLockedLive(candidate,'restore'),
      {message:failure==='transport'?'docker-exec-failed':'storage-restore-helper-settlement-unverified'});
    assert.equal(calls.find(call=>call.args.includes('launch')).options.timeout,null);
    assert.equal(calls.filter(call=>call.args.includes('launch')).length,1);
    assert.equal(calls.some(call=>call.args.includes('startup-finish')),false);
    assert.equal(candidate.globalLeaseVerified,undefined);
  });
});
