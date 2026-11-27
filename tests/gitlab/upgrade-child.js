'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {Upgrade,atomic}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility');
const {stat,activeGroup,worker}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess');
const options={sourceRevision:'a'.repeat(40),stateDir:'/state',persistentDir:'/operator/platform',checkpointDir:'/state/gitlab-upgrades/test',evidence:'/state/input.json',readyTimeoutSeconds:600};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function fixture(t){const state=fs.mkdtempSync(path.join(os.tmpdir(),'upgrade-child-'));t.after(()=>fs.rmSync(state,{recursive:true,force:true}));const lease=path.join(state,'.gitlab-upgrade-lock');fs.mkdirSync(lease);const owner={format:'system-gitlab-upgrade-lock-v1',operation:'a'.repeat(32)};atomic(path.join(lease,'upgrade-owner.json'),JSON.stringify(owner));const engine=new Upgrade(options);engine.state=state;engine.owner=owner;return {state,lease,engine};}
test('worker refuses a spawn failure even when the child reports status zero',async t=>{
  const previous=process.exitCode;t.after(()=>{process.exitCode=previous;});
  let output='';t.mock.method(process.stdout,'write',bytes=>{output+=bytes;return true;});t.mock.method(process.stderr,'write',bytes=>{output+=bytes;return true;});
  for(const [result,expected]of [[{status:0},0],[{status:23},23],[{status:null,signal:'SIGTERM'},1],
    ...['ENOBUFS','ENOENT','EACCES','ETIMEDOUT','PRIVATE_SECRET_CODE'].map(code=>[{status:0,error:Object.assign(Error('private-command-data'),{code}),stdout:'private-command-data',stderr:'private-command-data'},1])]){
    output='';
    await worker(async()=>({binary:'fixture',args:[]}),()=>result);
    assert.equal(process.exitCode,expected);
    assert(!output.includes('private-command-data')&&!output.includes('PRIVATE_SECRET_CODE'));
    if(expected!==0){const {workerFailureFacts}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/commandFailurePolicy');const facts=workerFailureFacts('',output);assert(facts);
      assert.equal(facts.kind,result.error?({ENOBUFS:'output-limit',ENOENT:'spawn-not-found',EACCES:'spawn-permission',ETIMEDOUT:'timeout'}[result.error.code]||'native-error'):result.signal?'signal':'nonzero-exit');}
  }
});
test('process identity uses one stat snapshot even when the process exits before another read',t=>{
  const row='901 (copy ) worker) S 1 456 '+Array(16).fill('0').join(' ')+' 1234 0';let reads=0;
  t.mock.method(fs,'readFileSync',(filename,encoding)=>{assert.equal(filename,'/proc/901/stat');assert.equal(encoding,'utf8');if(++reads>1)throw Object.assign(Error('process exited'),{code:'ESRCH',syscall:'read'});return row;});
  assert.deepEqual(stat(901),{state:'S',group:456,start:'1234'});assert.equal(reads,1);
});
test('process group scan tolerates a process exiting between directory listing and stat read',t=>{
  t.mock.method(fs,'readdirSync',filename=>{assert.equal(filename,'/proc');return ['uptime','901','902'];});
  let missing='ESRCH',state='S';
  t.mock.method(fs,'readFileSync',filename=>{
    if(filename==='/proc/901/stat')throw Object.assign(Error('process exited'),{code:missing,syscall:'read'});
    assert.equal(filename,'/proc/902/stat');return '902 (worker) '+state+' 1 456 '+Array(16).fill('0').join(' ')+' 5678 0';
  });
  for(const code of ['ESRCH','ENOENT']){missing=code;state='S';assert.equal(stat(901),null);assert.equal(activeGroup(456),true);state='Z';assert.equal(activeGroup(456),false);}
});
test('process identity and group scans preserve unexpected stat errors',t=>{
  t.mock.method(fs,'readdirSync',filename=>{assert.equal(filename,'/proc');return ['901'];});
  let failure;t.mock.method(fs,'readFileSync',filename=>{assert.equal(filename,'/proc/901/stat');throw failure;});
  for(const code of ['EACCES','EPERM','EIO','ENOTDIR',undefined]){
    failure=Object.assign(Error('stat unavailable'),{code,syscall:'read'});
    assert.throws(()=>stat(901),error=>error===failure);assert.throws(()=>activeGroup(456),error=>error===failure);
  }
});
test('owned local subprocess timeout kills its complete group and suppresses private command output',t=>{
  const f=fixture(t);assert.throws(()=>f.engine.ownedRun(process.execPath,['-e','process.exit(7)'],{timeout:1000}),error=>error.exitCode===7&&error.message==='upgrade-command-native-nonzero-exit');assert.throws(()=>f.engine.ownedRun(process.execPath,['-e','console.log("never-publish-token");setInterval(()=>{},1000)'],{timeout:100}),error=>error.message==='upgrade-command-native-timeout'&&error.exitCode===124);
  const witness=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));assert.equal(witness.phase,'completed');assert.equal(witness.exitCode,124);assert(!activeGroup(witness.group));assert(!JSON.stringify(witness).includes('never-publish-token'));
  for(const [binary,args,kind]of [[path.join(f.state,'private-missing-binary'),['private-argument'],'spawn-not-found'],[process.execPath,['-e','process.stdout.write("never-publish-token".repeat(600000))'],'output-limit']]){
    assert.throws(()=>f.engine.ownedRun(binary,args,{timeout:3000}),error=>{
      assert.equal(error.message,'upgrade-command-native-'+kind);assert.equal(error.failureKind,kind);
      for(const key of ['stdout','stderr','args','argv','env','output','input'])assert(!Object.hasOwn(error,key));
      assert(!JSON.stringify(error).includes('never-publish-token'));assert(!JSON.stringify(error).includes('private-argument'));assert(!JSON.stringify(error).includes('private-missing-binary'));return true;
    });
    const completed=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));assert.equal(completed.phase,'completed');assert(!activeGroup(completed.group));
  }
});
test('guardian publishes a completed command only after orphaned live descendants drain',t=>{
  const f=fixture(t),ready=path.join(f.state,'owned-descendant-ready');
  const program=(ready)=>{
    const {spawn}=require('node:child_process'),fs=require('node:fs');
    const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(),15000);require('fs').writeFileSync(process.argv[1],String(process.pid))",ready],{stdio:'ignore'});
    child.unref();setInterval(()=>{if(fs.existsSync(ready))process.exit(0);},10);
  };
  assert.throws(()=>f.engine.ownedRun(process.execPath,['-e','('+program.toString()+')(process.argv[1])',ready],{timeout:3000}),error=>
    error.failureKind==='native-error'&&error.exitCode===1);
  const record=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));
  assert.equal(record.phase,'completed');
  assert.equal(record.exitCode,1);
  assert.equal(activeGroup(record.group),false);
  const child=stat(Number(fs.readFileSync(ready,'utf8')));
  assert(!child||child.state==='Z');
});
test('a native watchdog never reports success after cancellation or input transport failure', {timeout:10000}, async t=>{
  const {once}=require('node:events');
  const {workerFailureFacts}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/commandFailurePolicy');
  for(const mode of ['signal','input','cleanup']){
    const f=fixture(t),ready=path.join(f.state,'command-ready'),stopping=path.join(f.state,'stop-requested'),release=path.join(f.state,'release-command');
    const watch=(modulePath,lease,mode,stopping)=>{
      const fs=require('node:fs'),cp=require('node:child_process'),start=cp.spawn,kill=process.kill;
      process.kill=(pid,signal)=>{
        if(pid<0&&signal==='SIGTERM'){
          if(mode==='cleanup')throw Object.assign(Error('injected signal failure'),{code:'EPERM'});
          fs.writeFileSync(stopping,'');
          return true; // Native command intentionally exits zero under the raced stop.
        }
        return kill(pid,signal);
      };
      if(mode==='input'){
        cp.spawn=(...args)=>{
          const child=start(...args),end=child.stdin.end.bind(child.stdin);
          child.stdin.end=(...payload)=>{
            const result=end(...payload);
            queueMicrotask(()=>child.stdin.emit('error',Object.assign(Error('injected input failure'),{code:'EPIPE'})));
            return result;
          };
          return child;
        };
      }
      require(modulePath).watchdog(lease).catch(error=>{console.error(error.message);process.exitCode=1;});
    };
    const command=(mode,ready,release)=>{
      const fs=require('node:fs'),{spawn}=require('node:child_process');
      if(mode==='cleanup'){
        const child=spawn(process.execPath,['-e',"require('fs').writeFileSync(process.argv[1],'');setInterval(()=>{},1000)",ready],{stdio:'ignore'});
        child.unref();
        const wait=setInterval(()=>{if(fs.existsSync(ready)){clearInterval(wait);process.exit(23);}},10);
      }else{
        fs.writeFileSync(ready,'');
        const wait=setInterval(()=>{if(fs.existsSync(release)){clearInterval(wait);console.log('raced command output');}},10);
      }
    };
    const watcher=spawn(process.execPath,['-e','('+watch.toString()+')(...process.argv.slice(1))',require.resolve('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess'),f.lease,mode,stopping],{stdio:['pipe','pipe','pipe']});
    const exit=once(watcher,'close'),file=path.join(f.lease,'child.json');
    let stdout='',stderr='';
    watcher.stdout.on('data',bytes=>{stdout+=bytes;});watcher.stderr.on('data',bytes=>{stderr+=bytes;});
    watcher.stdin.end(JSON.stringify({binary:process.execPath,args:['-e','('+command.toString()+')(...process.argv.slice(1))',mode,ready,release],timeout:5000}));
    const waitFor=async(filename)=>{
      const until=performance.now()+3000;
      while(!fs.existsSync(filename)){
        assert.equal(watcher.exitCode,null,stderr);
        assert(performance.now()<until,'native process did not reach its fault injection point');
        await pause(10);
      }
    };
    try{
      await waitFor(ready);
      if(mode==='signal')assert(watcher.kill('SIGTERM'));
      if(mode!=='cleanup'){
        await waitFor(stopping);
        fs.writeFileSync(release,'');
      }
      assert.deepEqual(await exit,[mode==='cleanup'?23:1,null]);
      const record=JSON.parse(fs.readFileSync(file,'utf8'));
      assert.equal(record.phase,mode==='cleanup'?'running':'completed');
      assert.equal(record.exitCode,mode==='cleanup'?undefined:1);
      assert.equal(activeGroup(record.group),mode==='cleanup');
      const failure=workerFailureFacts(stdout,stderr);
      assert.equal(failure.kind,{signal:'signal',input:'native-error',cleanup:'nonzero-exit'}[mode]);
      assert.equal(failure.signal,mode==='signal'?'SIGTERM':null);
      assert(!stdout.includes('raced command output'));
    }finally{
      if(fs.existsSync(file)){
        const {group}=JSON.parse(fs.readFileSync(file,'utf8'));
        if(activeGroup(group))process.kill(-group,'SIGKILL');
      }
      if(watcher.exitCode===null&&watcher.signalCode===null)watcher.kill('SIGKILL');
    }
  }
});
test('registration faults close and reap the native worker before delivering a job', {timeout:8000}, async t=>{
  const {once}=require('node:events');
  for(const fault of ['stat','fsync','fsync-and-signal']){
    const f=fixture(t),spawned=path.join(f.state,'worker-pid'),ran=path.join(f.state,'unexpected-command');
    const watch=(modulePath,lease,fault,spawned)=>{
      const fs=require('node:fs'),cp=require('node:child_process'),start=cp.spawn,read=fs.readFileSync;
      let worker;
      cp.spawn=(...args)=>{
        const child=start(...args);worker=child.pid;
        if(fault==='fsync-and-signal')child.kill=()=>{throw Object.assign(Error('injected kill failure'),{code:'EPERM'});};
        fs.writeFileSync(spawned,String(worker));
        return child;
      };
      if(fault==='stat'){
        fs.readFileSync=(filename,...args)=>{
          if(filename==='/proc/'+worker+'/stat')throw Object.assign(Error('injected stat failure'),{code:'EIO'});
          return read(filename,...args);
        };
      }else{
        fs.fsyncSync=()=>{throw Object.assign(Error('injected fsync failure'),{code:'EIO'});};
      }
      require(modulePath).watchdog(lease).catch(error=>{console.error(error.message);process.exitCode=1;});
    };
    const watcher=spawn(process.execPath,['-e','('+watch.toString()+')(...process.argv.slice(1))',require.resolve('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess'),f.lease,fault,spawned],{stdio:['pipe','ignore','pipe']});
    const exit=once(watcher,'close');let stderr='';
    watcher.stderr.on('data',bytes=>{stderr+=bytes;});
    watcher.stdin.end(JSON.stringify({binary:process.execPath,args:['-e',"require('fs').writeFileSync(process.argv[1],'unexpected')",ran],timeout:5000}));
    try{
      assert.deepEqual(await exit,[1,null]);
      assert.equal(stderr.trim(),'injected '+(fault==='stat'?'stat':'fsync')+' failure');
      assert(!fs.existsSync(ran));
      assert(!fs.existsSync(path.join(f.lease,'child.json')));
      const pid=Number(fs.readFileSync(spawned,'utf8'));
      assert(!stat(pid),'the coordinator must reap the unstarted worker');
    }finally{
      if(watcher.exitCode===null&&watcher.signalCode===null)watcher.kill('SIGKILL');
    }
  }
});
test('an escaped pipe holder cannot extend watchdog observation after its owned worker exits', {timeout:9000}, async t=>{
  const {once}=require('node:events');
  const {workerFailureFacts}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/commandFailurePolicy');
  const f=fixture(t),holder=path.join(f.state,'owned-test-holder');
  const watch=(modulePath,lease,holder)=>{
    const cp=require('node:child_process'),start=cp.spawn;
    const worker=(holder)=>{
      const fs=require('node:fs'),{spawn}=require('node:child_process');
      process.stdin.resume();
      process.stdin.once('end',()=>{
        const escaped=spawn(process.execPath,['-e',"require('fs').writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>{},8000)",holder],{detached:true,stdio:['ignore','inherit','inherit']});
        escaped.unref();
        const wait=setInterval(()=>{if(fs.existsSync(holder)){clearInterval(wait);process.exit(0);}},10);
      });
    };
    cp.spawn=(binary,_args,options)=>start(binary,['-e','('+worker.toString()+')(process.argv[1])',holder],options);
    require(modulePath).watchdog(lease).catch(error=>{console.error(error.message);process.exitCode=1;});
  };
  const watcher=spawn(process.execPath,['-e','('+watch.toString()+')(...process.argv.slice(1))',require.resolve('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess'),f.lease,holder],{stdio:['pipe','pipe','pipe']});
  const exit=once(watcher,'close');let stdout='',stderr='';
  watcher.stdout.on('data',bytes=>{stdout+=bytes;});watcher.stderr.on('data',bytes=>{stderr+=bytes;});
  watcher.stdin.end(JSON.stringify({binary:'du',args:['-sb',f.state],timeout:null}));
  try{
    assert.deepEqual(await exit,[1,null]);
    const record=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));
    assert.equal(record.phase,'running','the incomplete transport must preserve the witness');
    assert.equal(activeGroup(record.group),false);
    const pid=Number(fs.readFileSync(holder,'utf8'));
    assert.notEqual(pid,record.group);
    assert.equal(stat(pid).group,pid);
    assert(activeGroup(pid),'the watcher must leave the foreign group untouched');
    assert.equal(workerFailureFacts(stdout,stderr).kind,'native-error');
  }finally{
    if(fs.existsSync(holder)){
      const pid=Number(fs.readFileSync(holder,'utf8'));
      if(stat(pid)?.group===pid)process.kill(pid,'SIGKILL');
    }
    if(watcher.exitCode===null&&watcher.signalCode===null)watcher.kill('SIGKILL');
  }
});
test('only cold GitLab native I/O can explicitly run without a wall-clock deadline',t=>{
  const f=fixture(t),{parseJob}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess');
  assert.throws(()=>parseJob({binary:'docker',args:[],timeout:null}),/owner-invalid/);
  assert.throws(()=>parseJob({binary:'rsync',args:[]}),/owner-invalid/);
  assert.equal(parseJob({binary:'rsync',args:[],timeout:null}).timeout,null);
  assert.match(f.engine.ownedRun('du',['-sb',f.state],{timeout:null}),/^\d+\s/);
  const record=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));
  assert.equal(record.deadline,null);
  assert.equal(record.phase,'completed');
  assert.equal(activeGroup(record.group),false);
});
test('journaled watchdog finishes local copy work even when the invoking helper is killed',async t=>{
  const f=fixture(t),done=path.join(f.state,'copy-completed');
  const program=function(modulePath,raw,state,done){
    const {Upgrade}=require(modulePath),engine=new Upgrade(JSON.parse(raw));engine.state=state;engine.owner={operation:'a'.repeat(32)};
    const job="setTimeout(()=>require('fs').writeFileSync(process.argv[1],'complete'),600)";
    engine.ownedRun(process.execPath,['-e',job,done],{timeout:3000});
  };
  const parent=spawn(process.execPath,['-e','('+program.toString()+')(...process.argv.slice(1))',require.resolve('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility'),JSON.stringify(options),f.state,done],{stdio:'ignore'});
  const exited=new Promise(resolve=>parent.once('exit',resolve));
  let witness;for(let i=0;i<100;i++){try{witness=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));if(witness.phase==='running')break;}catch{}await pause(20);}
  assert.equal(witness?.phase,'running');assert(activeGroup(witness.group));parent.kill('SIGKILL');await exited;
  for(let i=0;i<150;i++){try{const record=JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8'));if(record.phase==='completed')break;}catch{}await pause(20);}
  assert.equal(fs.readFileSync(done,'utf8'),'complete');assert.equal(JSON.parse(fs.readFileSync(path.join(f.lease,'child.json'),'utf8')).phase,'completed');assert(!activeGroup(witness.group));
});
