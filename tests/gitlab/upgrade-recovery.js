'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Upgrade,release,hash,atomic,run,json,INPUT_JSON_MAX_BYTES:inputJsonMaxBytes,CHECKPOINT_JSON_MAX_BYTES:checkpointJsonMaxBytes}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility');
const example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
const old='sha256:'+'b'.repeat(64),next='sha256:'+'c'.repeat(64);
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'upgrade-recovery-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const state=path.join(root,'state'),serviceData=path.join(root,'service'),seed=path.join(root,'seed'),certbot=path.join(root,'certbot');
  for(const directory of [state,serviceData,seed,certbot,path.join(state,'.projects.env')])fs.mkdirSync(directory,{recursive:true});
  for(const name of ['config','data','log']){fs.mkdirSync(path.join(serviceData,name));fs.writeFileSync(path.join(serviceData,name,'original'),'saved-'+name);}
  const originalConfig=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility').imageAssignment(example,release.fromImage);atomic(path.join(state,'.docker.env'),originalConfig);atomic(path.join(state,'sync-auth.env'),'export SYNC_USER=fixture\n');
  let current={Id:'d'.repeat(64),Image:old,State:{Running:false,ExitCode:0,OOMKilled:false}},failRestore=false,refuseStop=false;const events=[];
  const engine=new Upgrade({sourceRevision:'a'.repeat(40),stateDir:'/state',persistentDir:'/operator/platform',checkpointDir:'/state/gitlab-upgrades/operation',evidence:'/state/accepted.json',readyTimeoutSeconds:600},{serviceData,seed,certbot,run(binary,args,options){
    events.push([binary,...args]);if(binary==='docker'){
      if(args[0]==='inspect')return JSON.stringify([current]);
      if(args[0]==='stop'){if(!refuseStop)current.State.Running=false;return '';}
      throw Error('unexpected Docker fixture operation');
    }
    if(binary===process.execPath&&args[0]===path.resolve(__dirname,'../../apps/bootstrapper/dist/cli/main.js')&&args[1]==='projects-routing')return '';
    if(binary==='rsync'&&failRestore&&args.includes('--delete'))throw Error('injected-restore-copy-failure');
    return run(binary,args,options);
  }});
  engine.state=state;engine.config=path.join(state,'.docker.env');engine.checkpoints=path.join(state,'gitlab-upgrades/operation');
  engine.image=reference=>reference===release.fromImage?old:next;engine.verifyMounts=()=>{};
  engine.quiesceScheduling=async()=>{events.push(['scheduling-quiesced']);};
  engine.stop=()=>{events.push(['cold-stop']);current.State={Running:false,ExitCode:0,OOMKilled:false};};
  engine.start=(reference,restore)=>{events.push(['start',reference]);if(!restore)atomic(engine.config,require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility').imageAssignment(engine.configuration(),reference));current={...current,Image:reference===release.fromImage?old:next,State:{Running:true,ExitCode:0,OOMKilled:false}};};
  engine.ready=async(version,id)=>{assert.equal(current.Image,id);events.push(['ready',version]);};
  const plan={fromImageId:old,toImageId:next,sourceRevision:'a'.repeat(40),configurationSha256:hash(originalConfig)};
  return {engine,events,state,serviceData,originalConfig,plan,crash(exitCode=1,oom=true){current.State={Running:false,ExitCode:exitCode,OOMKilled:oom};},refuseStop(){refuseStop=true;},failRestore(){failRestore=true;}};
}
test('cold checkpoint is verified before B starts, and an exit1/OOM successor can restore exact old data/config',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);
  assert.equal(migrated.status,'promoted');assert(fs.existsSync(path.join(f.engine.checkpoints,'checkpoint.json')));
  assert.equal(fs.readFileSync(path.join(f.engine.checkpoints,'gitlab/data/original'),'utf8'),'saved-data');
  fs.writeFileSync(path.join(f.serviceData,'data/original'),'migrated-data');fs.writeFileSync(path.join(f.serviceData,'data/new'),'migration-only');f.crash();
  const rolled=await f.engine.rollback(migrated.checkpointSha256);assert.equal(rolled.status,'restored-checkpoint');
  assert.equal(fs.readFileSync(path.join(f.serviceData,'data/original'),'utf8'),'saved-data');assert(!fs.existsSync(path.join(f.serviceData,'data/new')));
  assert.equal(fs.readFileSync(f.engine.config,'utf8'),f.originalConfig);assert(!fs.existsSync(path.join(f.serviceData,'data/.system-bootstrapper-restore-incomplete')));
  assert(!fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock')));
});
test('cold checkpoint sizing, creation and restore do not consume service readiness time',async t=>{
  const f=fixture(t),nativeRun=f.engine.run,copies=[];
  f.engine.run=(binary,args,options)=>{
    if(binary==='du'||binary==='rsync'){
      assert.equal(options?.timeout,null);
      copies.push([binary,args.includes('--delete')]);
    }
    return nativeRun(binary,args,options);
  };
  f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);f.crash();
  await f.engine.rollback(migrated.checkpointSha256);
  assert(copies.some(([binary])=>binary==='du'));
  assert.equal(copies.filter(([binary,restore])=>binary==='rsync'&&!restore).length,3);
  assert.equal(copies.filter(([binary,restore])=>binary==='rsync'&&restore).length,3);
});
test('corrupt cold checkpoint fails before restoring or acquiring operation leases',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);fs.writeFileSync(path.join(f.engine.checkpoints,'gitlab/data/original'),'corrupted');
  await assert.rejects(()=>f.engine.rollback(migrated.checkpointSha256),/verification/);assert(!fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock')));
});
test('a real copied inventory larger than 4MiB is readable and still rejects changed checkpoint data',t=>{
  const f=fixture(t);let directory=path.join(f.serviceData,'data');
  // Long but valid retained paths exercise a realistic inventory size with fewer
  // filesystem operations than tens of thousands of short-path files.
  for(let depth=0;depth<9;depth++){directory=path.join(directory,'retained-'+String(depth)+'-'+'x'.repeat(180));fs.mkdirSync(directory);}
  for(let index=0;index<2400;index++)fs.writeFileSync(path.join(directory,'entry-'+String(index).padStart(4,'0')),'saved');
  const receipt=f.engine.snapshot(f.plan),file=path.join(f.engine.checkpoints,'checkpoint.json');
  assert(fs.statSync(file).size>inputJsonMaxBytes,'The regression requires a genuine >4MiB filesystem inventory.');
  assert(fs.statSync(file).size<checkpointJsonMaxBytes);
  assert.deepEqual(f.engine.checkpoint(receipt.checkpointSha256),receipt.checkpoint);
  fs.writeFileSync(path.join(f.engine.checkpoints,'gitlab/data/original'),'wrong-data');
  assert.throws(()=>f.engine.checkpoint(receipt.checkpointSha256),/checkpoint-verification-failed/);
});
test('checkpoint size is bounded before reading or publishing, while options and evidence retain the 4MiB limit',t=>{
  const f=fixture(t),large=path.join(f.state,'large-input.json');
  atomic(large,'{}'+' '.repeat(inputJsonMaxBytes));
  assert.throws(()=>json(large),/upgrade-input-too-large/,'The CLI options reader keeps the small private-input budget.');
  f.engine.options.evidence=large;assert.throws(()=>f.engine.evidence(),/upgrade-input-too-large/);
  fs.mkdirSync(f.engine.checkpoints,{recursive:true});const checkpoint=path.join(f.engine.checkpoints,'checkpoint.json');
  atomic(checkpoint,'{}');fs.truncateSync(checkpoint,checkpointJsonMaxBytes+1);
  let read=false;const originalRead=fs.readSync;fs.readSync=(...args)=>{read=true;return originalRead(...args);};
  try{assert.throws(()=>f.engine.checkpoint('a'.repeat(64)),/upgrade-checkpoint-too-large/);}finally{fs.readSync=originalRead;}
  assert(!read,'An oversized checkpoint must be refused from metadata before reading payload bytes.');
  fs.rmSync(f.engine.checkpoints,{recursive:true});
  assert.throws(()=>f.engine.snapshot({...f.plan,oversized:'x'.repeat(checkpointJsonMaxBytes)}),/upgrade-checkpoint-too-large/);
  assert(!fs.existsSync(checkpoint),'An unreadable checkpoint must not be published.');
});
test('evidence validation and its plan hash use the same bounded bytes even if the pathname is replaced',t=>{
  const f=fixture(t),filename=path.join(f.state,'accepted-evidence.json'),candidate='sha256:'+'e'.repeat(64);
  const raw=JSON.stringify({sourceRevision:f.plan.sourceRevision,fullAcceptance:true,
    results:['gitlab-upgrade-migrated-data','gitlab-upgrade-registry-ci','gitlab-upgrade-restored-checkpoint','gitlab-upgrade-security-trust'].map(name=>({name,status:'passed'})),
    images:{candidate,gitlab:next,runner:next},evidence:{gitlabUpgrade:{fromImage:release.fromImage,toImage:release.toImage,fromImageId:old,toImageId:next,migrationVerified:true,rollbackVerified:true,registryVerified:true,checkpointVerified:true,runnerImage:release.runner.toImage,runnerImageId:next,fromRunnerImageId:next,helperImageId:next,fromHelperImageId:next,runnerUpgradeVerified:true,runnerManagerIdentityPreserved:true,runnerVersion:release.runner.toVersion,helperImage:release.runner.helperImage,jobCaBundleSha256:release.jobCaBundleSha256,securityTrustVerified:true}}});
  atomic(filename,raw);f.engine.options.evidence=filename;f.engine.inspect=()=>({Image:candidate});
  let replaced=false;const originalRead=fs.readSync;
  fs.readSync=(descriptor,...args)=>{
    const count=originalRead(descriptor,...args);
    if(count>0&&!replaced&&fs.readlinkSync('/proc/self/fd/'+descriptor)===filename){replaced=true;atomic(filename,' '.repeat(inputJsonMaxBytes+1));}
    return count;
  };
  try{assert.deepEqual(f.engine.evidence(),{sha256:hash(raw),candidateImage:candidate});}finally{fs.readSync=originalRead;}
  assert(replaced);assert.throws(()=>f.engine.evidence(),/upgrade-input-too-large/);
});
test('failed restore preserves the durable startup barrier and owned leases',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);f.failRestore();f.crash();
  await assert.rejects(()=>f.engine.rollback(migrated.checkpointSha256),/restore-copy/);assert(fs.existsSync(path.join(f.serviceData,'data/.system-bootstrapper-restore-incomplete')));assert(fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock/upgrade-owner.json')));
  const owner=JSON.parse(fs.readFileSync(path.join(f.state,'.gitlab-upgrade-lock/upgrade-owner.json'),'utf8'));assert.equal(owner.checkpointSha256,migrated.checkpointSha256);
  assert.throws(()=>f.engine.adopt(migrated.checkpointSha256,'checkpointSha256'),/still-running/);
});
test('a still-running writer prevents restoration even if Docker stop returns success',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);f.refuseStop();
  await assert.rejects(()=>f.engine.rollback(migrated.checkpointSha256),/writer-still-running/);assert.equal(fs.readFileSync(path.join(f.serviceData,'data/original'),'utf8'),'saved-data');
});
test('a foreign Harvest/certificate lease is never removed when acquisition fails',t=>{
  const f=fixture(t);const foreign=path.join(f.engine.state,'.storage-operation-lock');fs.mkdirSync(foreign);fs.writeFileSync(path.join(foreign,'foreign'),'keep');assert.throws(()=>f.engine.lock('a'.repeat(64)));assert.equal(fs.readFileSync(path.join(foreign,'foreign'),'utf8'),'keep');assert(!fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock')));
});

test('every copied checkpoint directory and its ancestors are durable before the successor starts',async t=>{
  const f=fixture(t),synced=new Set(),originalSync=fs.fsyncSync;
  fs.fsyncSync=fd=>{synced.add(fs.readlinkSync('/proc/self/fd/'+fd));return originalSync(fd);};
  const start=f.engine.start;f.engine.start=(...args)=>{
    for(const directory of [f.engine.checkpoints,path.join(f.engine.checkpoints,'gitlab'),path.join(f.engine.checkpoints,'gitlab/data'),path.join(f.engine.checkpoints,'configuration'),path.dirname(f.engine.checkpoints),f.state])assert(synced.has(directory),'Missing durable checkpoint directory: '+directory);
    return start(...args);
  };
  try{f.engine.lock('a'.repeat(64));await f.engine.migrate(f.plan);}finally{fs.fsyncSync=originalSync;}
});

test('restore replaces changed bytes even when file size and modification time equal the cold checkpoint',async t=>{
  const f=fixture(t);fs.utimesSync(path.join(f.serviceData,'data/original'),1700000000,1700000000);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);
  const live=path.join(f.serviceData,'data/original'),saved=path.join(f.engine.checkpoints,'gitlab/data/original'),metadata=fs.statSync(saved);
  const old=fs.readFileSync(saved);fs.writeFileSync(live,Buffer.alloc(old.length,88));fs.utimesSync(live,metadata.atime,metadata.mtime);
  assert.equal(fs.statSync(live).size,metadata.size);assert.equal(Math.floor(fs.statSync(live).mtimeMs),Math.floor(metadata.mtimeMs));
  f.crash();await f.engine.rollback(migrated.checkpointSha256);assert(fs.readFileSync(live).equals(old));
});

test('a completed worker group does not permit adoption while its journal-writing watchdog is alive',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));const migrated=await f.engine.migrate(f.plan);f.engine.adopt(migrated.checkpointSha256,'checkpointSha256');
  const owner={...f.engine.owner,pid:99999999,start:'0'};
  for(const lock of f.engine.held)atomic(path.join(lock,'upgrade-owner.json'),JSON.stringify(owner));
  const {stat}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess');
  atomic(path.join(f.state,'.gitlab-upgrade-lock/child.json'),JSON.stringify({format:'system-gitlab-upgrade-child-v1',operation:owner.operation,group:99999999,watchdogPid:process.pid,watchdogStart:stat(process.pid).start,phase:'completed'}));
  assert.throws(()=>f.engine.adopt(migrated.checkpointSha256,'checkpointSha256'),/child-still-running/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.state,'.gitlab-upgrade-lock/upgrade-owner.json'),'utf8')).pid,99999999);
});

test('GitLab and the paired controller share the same host guard and exclude each other',t=>{
  const {ControllerLeaseService}=require('../../apps/bootstrapper/dist/modules/host/controllerLease.service');
  const f=fixture(t),root=path.dirname(f.state);
  f.engine.state=path.join(root,'configuration');
  f.engine.certbot=path.join(root,'host/letsencrypt');
  for(const directory of ['configuration/.projects.env','host/letsencrypt','gitlab/data'])fs.mkdirSync(path.join(root,directory),{recursive:true});
  const host=new ControllerLeaseService(),guard=path.join(f.engine.state,'.controller-host-guard.lock');
  host.acquire({root});
  const inode=fs.statSync(guard).ino;
  try{
    assert.throws(()=>f.engine.lock('a'.repeat(64)),/operation-still-running/);
    assert.doesNotThrow(()=>host.assertOperation(host.operation));
  }finally{
    host.release();
  }
  f.engine.lock('a'.repeat(64));
  try{
    assert.equal(fs.statSync(guard).ino,inode);
    assert.throws(()=>host.acquire({root}),/unfinished-GitLab-operation/);
  }finally{
    f.engine.unlock();
  }
  assert.equal(fs.statSync(guard).ino,inode);
});
test('concurrent recovery contenders cannot both adopt the same stale GitLab owner', {timeout:15000}, async t=>{
  const {spawn}=require('node:child_process');
  const {once}=require('node:events');
  const {createInterface}=require('node:readline');
  const f=fixture(t), digest='a'.repeat(64);
  f.engine.lock(digest);
  const guard=path.join(f.state,'.controller-host-guard.lock'),inode=fs.statSync(guard).ino;
  const owner={...f.engine.owner,pid:99999999,start:'0'};
  for(const lock of f.engine.held)atomic(path.join(lock,'upgrade-owner.json'),JSON.stringify(owner));
  const program=(modulePath, state, certbot, digest)=>{
    const {Upgrade}=require(modulePath);
    const engine=new Upgrade({sourceRevision:'a'.repeat(40),stateDir:'/state',persistentDir:'/operator/platform',checkpointDir:'/state/gitlab-upgrades/operation',evidence:'/state/accepted.json',readyTimeoutSeconds:600},{certbot});
    engine.state=state;
    const fs=require('node:fs'),read=fs.readFileSync;
    fs.readFileSync=(filename,...args)=>{
      const value=read(filename,...args);
      if(typeof filename==='string'&&filename.endsWith('/.wizard.env.environments.lock/upgrade-owner.json')){
        // Keep the stale read open long enough for the other contender to race.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
      }
      return value;
    };
    const input=require('node:readline').createInterface({input:process.stdin});
    console.log('ready');
    input.once('line',()=>{
      try{engine.adopt(digest,'planSha256');console.log('adopted');}
      catch(error){console.log(error.message);input.close();process.stdin.destroy();}
    });
    input.once('close',()=>{if(engine.held.length)engine.unlock();});
  };
  const contenders=[0,1].map(()=>{
    const proc=spawn(process.execPath,['-e','('+program.toString()+')(...process.argv.slice(1))',require.resolve('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility'),f.state,f.engine.certbot,digest],{stdio:['pipe','pipe','inherit']});
    const lines=createInterface({input:proc.stdout});
    return {proc,lines,exit:once(proc,'exit')};
  });
  try{
    assert.deepEqual(await Promise.all(contenders.map(({lines})=>once(lines,'line'))),[['ready'],['ready']]);
    const results=contenders.map(({lines})=>once(lines,'line').then(([line])=>line));
    for(const {proc} of contenders)proc.stdin.write('go\n');
    const adopted=await Promise.all(results);
    assert.deepEqual(adopted.sort(),['adopted','upgrade-operation-still-running']);
    assert.equal(fs.statSync(guard).ino,inode);
    const live=JSON.parse(fs.readFileSync(path.join(f.state,'.gitlab-upgrade-lock/upgrade-owner.json')));
    assert(live.pid===contenders[0].proc.pid||live.pid===contenders[1].proc.pid);
    for(const {proc} of contenders)if(!proc.stdin.destroyed)proc.stdin.end();
    assert.deepEqual(await Promise.all(contenders.map(({exit})=>exit)),[[0,null],[0,null]]);
    assert(!fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock')));
    assert.equal(fs.statSync(guard).ino,inode);
  }finally{
    for(const {proc} of contenders)if(proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGKILL');
  }
});

test('API scheduling quiescence and final job check precede full GitLab stop and cold checkpoint',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));
  f.engine.quiesceScheduling=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility').Upgrade.prototype.quiesceScheduling.bind(f.engine);
  f.engine.docker=args=>{assert(args.includes('gitlab-ctl')||args.includes('status'));assert(!args.includes('/bin/sh'));f.events.push(['ingress-services-down']);return args.includes('status')?'down: native-service: 0s':'';};
  f.engine.preflight=async()=>{assert.equal(f.events.at(-1)[0],'ingress-services-down');f.events.push(['final-job-check']);return {};};
  await f.engine.migrate(f.plan);
  const names=f.events.map(event=>event[0]);assert(names.indexOf('ingress-services-down')<names.indexOf('final-job-check'));assert(names.indexOf('final-job-check')<names.indexOf('cold-stop'));
});

test('a job assigned before HTTP ingress drains resumes old API without stopping GitLab, backing up or cancelling jobs',async t=>{
  const f=fixture(t);f.engine.lock('a'.repeat(64));
  f.engine.quiesceScheduling=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility').Upgrade.prototype.quiesceScheduling.bind(f.engine);
  f.engine.docker=args=>{assert(args.includes('gitlab-ctl')||args.includes('status'));assert(!args.includes('/bin/sh'));f.events.push(['ingress-services-down']);return args.includes('status')?'down: native-service: 0s':'';};
  f.engine.preflight=async()=>{f.events.push(['job-assignment-discovered']);throw Error('upgrade-jobs-active');};
  f.engine.resumeScheduling=async()=>{f.events.push(['previous-ingress-resumed']);};
  await assert.rejects(()=>f.engine.migrate(f.plan),/jobs-active/);
  const names=f.events.map(event=>event[0]);assert(names.includes('previous-ingress-resumed'));assert(!names.includes('cold-stop'));assert(!names.includes('start'));
  assert(!fs.existsSync(f.engine.checkpoints));assert(!fs.existsSync(path.join(f.state,'.gitlab-upgrade-lock')));
  assert.equal(fs.readFileSync(f.engine.config,'utf8'),f.originalConfig);assert.equal(fs.readFileSync(path.join(f.serviceData,'data/original'),'utf8'),'saved-data');
});

test('public abort restores the stopped GitLab address before runner and routing recovery',async t=>{
  const {UpgradeWorkflowService}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/workflow.service');
  const files=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/checkpointFiles');
  const {root}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/types');
  const f=fixture(t),events=[];fs.mkdirSync(path.join(f.state,'.gitlab-upgrade-lock'));
  const originalAtomic=files.atomic;
  t.mock.method(files,'atomic',(filename,bytes)=>{
    if(filename===path.join(root,'config/gitlab/.docker.env')){
      assert.equal(bytes,'export GITLAB_IP=172.20.0.9\n');events.push('address');return;
    }
    return originalAtomic(filename,bytes);
  });
  const session={state:f.state,publicExecution:{},owner:{runnersStopped:true},
    adopt:()=>events.push('adopt'),quiesceFinished:async()=>events.push('quiesce'),
    inspect:()=>({Image:old,State:{Running:false}}),verifyMounts:()=>events.push('mounts'),image:()=>old,
    docker:args=>{if(args[0]==='start'){events.push('start');return '';}assert.equal(args[0],'inspect');return '172.20.0.9';},
    ready:async()=>events.push('ready'),runnerPlan:()=>({}),runnersReady:()=>events.push('runners'),
    run:()=>events.push('routing'),unlock:()=>events.push('unlock')};
  const result=await new UpgradeWorkflowService().abort(session,'a'.repeat(64));
  assert.equal(result.status,'previous-generation-resumed');
  assert.deepEqual(events,['adopt','quiesce','mounts','start','ready','address','runners','routing','unlock']);
  events.length=0;session.docker=args=>args[0]==='inspect'?'invalid IP':'';
  await assert.rejects(new UpgradeWorkflowService().abort(session,'a'.repeat(64)),/public-gitlab-service-address-required/);
  assert(!events.includes('runners')&&!events.includes('unlock'));
});
