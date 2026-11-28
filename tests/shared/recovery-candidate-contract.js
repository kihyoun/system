'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {test}=require('node:test');
const recovery=require('../e2e/recovery');
const storageFixture={prepareLocal:async()=>{},attach:async()=>{},refuseInvalidRestore:async()=>{},detach:async()=>{}};

function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'recovery-adapter-contract-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const configArchive=path.join(directory,'bootstrapper.zip'),seedArchive=path.join(directory,'seed.tgz');
  fs.writeFileSync(configArchive,Buffer.from([0,255,17,128,10]),{mode:0o600});
  fs.writeFileSync(seedArchive,Buffer.from([17,0,128,33]),{mode:0o600});
  return {directory,configArchive,seedArchive,configHash:recovery.hashFile(configArchive),seedHash:recovery.hashFile(seedArchive),base:recovery.BASE,seed:recovery.SEED,expected:{}};
}
function selectedPairFixture(t){
  const {Candidate}=require('./disposable-candidate');
  const input=fixture(t),calls=[];
  const seed={manifestSha256:'b'.repeat(64),gitlabImageId:'sha256:'+'c'.repeat(64)};
  input.pairDescriptor={operation:'d'.repeat(32),seed};
  input.expected={path:'root/project',head:'e'.repeat(40)};
  const result={operation:input.pairDescriptor.operation,configurationSha256:input.configHash,
    manifestSha256:seed.manifestSha256,gitlabImageId:seed.gitlabImageId,ready:true,
    data:{revisionVerified:true,mergeRequests:1,runners:1}};
  const digest='sha256:'+'a'.repeat(64);
  const candidate=new Candidate({daemonImage:'docker:dind@'+digest,restore:input,
    example:fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8'),
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id:digest,archive:path.join(input.directory,role)}]))},
  {now:()=>0,docker(args,options){
    calls.push({args,options});
    if(args[3]==='docker'&&args[4]==='run')return JSON.stringify(result);
    return '';
  }});
  candidate.daemon='a'.repeat(64);
  const run=()=>candidate.stage('selected-pair-isolated-restore',()=>recovery.selectedRestore(candidate,input));
  return {input,candidate,calls,result,run};
}

test('selected restore preserves a confirmed primary rejection when exact input cleanup also fails',async t=>{
  const {candidate,calls,run}=selectedPairFixture(t);
  const reason='restore-rehearsal-failed-at-verify-pair',secret='private-selected-restore-cleanup';
  const original=candidate.call.bind(candidate);
  candidate.call=async(args,options)=>{
    await original(args,options);
    if(args[2]==='rm')throw Object.assign(Error(secret),{systemCode:'EACCES'});
  };
  candidate.inner=async()=>{throw Object.assign(Error(reason),{exitCode:1});};
  await assert.rejects(run(),error=>{
    assert.deepEqual([error.message,error.exitCode,error.fixtureCleanup],[reason,1,'unverified']);
    assert.equal(error.cause.message,reason);
    assert.equal(error.errors[1].systemCode,'EACCES');
    return true;
  });
  const target='/candidate-restore-check-'+candidate.id+'/inputs';
  assert.deepEqual(calls.at(-1).args,['exec',candidate.daemon,'rm','-f',target+'/backup.zip',target+'/pair.json']);
  assert.deepEqual(candidate.results,[{name:'selected-pair-isolated-restore',status:'failed',milliseconds:0,
    reason,exitCode:1,fixtureCleanup:'unverified'}]);
  const {recover}=require('./disposable-candidate');
  assert.deepEqual(recover({runId:candidate.id,resources:[],results:candidate.results}).results,candidate.results);
  assert(!JSON.stringify(candidate.results).includes(secret));
});

test('selected restore records only exact compiled CLI marks on a confirmed exit 1',async t=>{
  const {Candidate,recover}=require('./disposable-candidate');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'selected-restore-transport-'));
  const prior=process.env.PATH;
  t.after(()=>{process.env.PATH=prior;fs.rmSync(directory,{recursive:true,force:true});});
  process.env.PATH=directory;
  const digest='sha256:'+'e'.repeat(64),secret='private-restore-output';
  const execute=new Candidate({daemonImage:'docker:dind@'+digest,
    example:fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8'),
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id:digest,archive:path.join(directory,role)}]))}).exec;
  const phaseReasons=['verify-pair','restore-files','start-isolated-gitlab','wait-gitlab-readiness','verify-restored-gitlab-data']
    .map(phase=>'restore-rehearsal-failed-at-'+phase);
  phaseReasons.push('restore-rehearsal-cleanup-unconfirmed');
  for(const [line,mode,reason,details]of [
    ...phaseReasons.map(reason=>['System Bootstrapper: '+reason,'1',reason,{exitCode:1}]),
    ['System Bootstrapper: '+phaseReasons[0],'7','selected-restore-rehearsal-verify-unrecognized-exit',{exitCode:7}],
    ['System Bootstrapper: '+phaseReasons[0]+' '+secret,'1','selected-restore-rehearsal-verify-unrecognized-exit',{exitCode:1}],
    ['System Bootstrapper: '+phaseReasons[0],'timeout','selected-restore-rehearsal-verify-transport-failed',{systemCode:'ETIMEDOUT'}],
    [secret,'0','selected-recovery-data-unverified',{}]
  ]){
    const {candidate,run,calls}=selectedPairFixture(t);
    const instruction=mode==='timeout'?'setInterval(()=>{},1000)':'process.exitCode='+mode;
    fs.writeFileSync(path.join(directory,'docker'),'#!'+process.execPath+'\n'+
      'process.stdout.write('+JSON.stringify(secret)+');process.stderr.write('+
      JSON.stringify(line+'\n'+secret+'\n')+');'+instruction+';\n',{mode:0o700});
    candidate.inner=(args,options)=>{
      assert.deepEqual(args.slice(-7),['--work-dir','/candidate-restore-check-'+candidate.id+'/scratch',
        '--project','root/project','--commit','e'.repeat(40),'--json']);
      assert.equal(options.timeout,candidate.deadline);
      return execute(['exec','-i',candidate.daemon,'docker',...args],{...options,timeout:mode==='timeout'?250:5000});
    };
    await assert.rejects(run(),error=>{
      assert.equal(error.message,reason);
      assert(!String(error.stack).includes(secret));
      return true;
    });
    assert.equal(calls.at(-1).args[2],'rm');
    const receipt=recover({runId:candidate.id,resources:[],results:candidate.results});
    assert.deepEqual(receipt.results,[{name:'selected-pair-isolated-restore',status:'failed',milliseconds:0,reason,...details}]);
    assert(!JSON.stringify(receipt.results).includes(secret));
  }
});

test('selected restore keeps existing private mounts, evidence and exact input permissions',async t=>{
  const {candidate,run,calls,result}=selectedPairFixture(t);
  const prior=Object.freeze({backupObserverDisconnectVerified:true});
  candidate.evidence=prior;
  await run();
  const target='/candidate-restore-check-'+candidate.id;
  const [{args:verify}]=calls.filter(({args})=>args[3]==='docker');
  assert.deepEqual(verify.slice(0,5),['exec','-i',candidate.daemon,'docker','run']);
  assert(verify.includes('--read-only')&&verify.includes('type=bind,src='+target+'/inputs,dst=/chosen-inputs,readonly'));
  assert.deepEqual(calls.find(({args})=>args[2]==='chmod').args,
    ['exec',candidate.daemon,'chmod','600',target+'/inputs/pair.json',target+'/inputs/backup.zip']);
  assert.deepEqual(candidate.evidence.selectedRestore,{configurationSha256:result.configurationSha256,
    manifestSha256:result.manifestSha256,gitlabImageId:result.gitlabImageId,ready:true,revisionVerified:true});
  assert.equal(candidate.evidence.backupObserverDisconnectVerified,true);
  assert.notEqual(candidate.evidence,prior);
});

test('selected restore records its first evidence on a fresh Candidate',async t=>{
  const {candidate,run,result}=selectedPairFixture(t);
  assert.equal(candidate.evidence,undefined);
  await run();
  assert.deepEqual(candidate.evidence,{selectedRestore:{configurationSha256:result.configurationSha256,
    manifestSha256:result.manifestSha256,gitlabImageId:result.gitlabImageId,ready:true,revisionVerified:true}});
  assert.deepEqual(candidate.results,[{name:'selected-pair-isolated-restore',status:'passed',milliseconds:0}]);
});

function original() {
  const events=[];
  return {id:'a'.repeat(24),deadline:12345,spec:{images:{}},secrets:{user:'oracle-only',password:'private-oracle'},evidence:{},events,canceled:false,
    stage:async(name,action)=>{events.push(name);return action();},
    cleanup(){events.push('original-cleanup');this.removed=true;return true;}};
}
function privateFixture(){
  const images={wizard:{id:'sha256:'+'b'.repeat(64)},candidate:{id:'sha256:'+'c'.repeat(64)}};
  const expected={projectId:12,projectPath:'root/wizard',imageDigest:'sha256:'+'d'.repeat(64),imageId:'sha256:'+'e'.repeat(64),
    sourceImageId:images.wizard.id,marker:'a'.repeat(24),markerPath:'/opt/system-bootstrapper/private-recovery-proof',pipelineId:21,jobId:31};
  expected.imageRef='registry.candidate.test:5050/root/wizard/recovery-wizard@'+expected.imageDigest;
  return {images,expected};
}
function privateNativeFixture(){
  const {images}=privateFixture(),expected={kind:'source-primary-native-v1',projectId:12,projectPath:'team/native-source',registryHost:'registry.candidate.test:5050',
    imageDigest:'sha256:'+'d'.repeat(64),imageId:'sha256:'+'e'.repeat(64),sourceCommit:'f'.repeat(40),pipelineId:21,jobId:31,runnerId:41};
  expected.imageRef=expected.registryHost+'/'+expected.projectPath+'@'+expected.imageDigest;
  return {images,expected};
}
function dependencies(first,input,options={}) {
  const events=first.events;
  class FakeCandidate {
    constructor(spec){this.spec=spec;this.id='b'.repeat(24);FakeCandidate.instance=this;events.push('new-host-created');}

    report(){events.push('new-host-receipt');}

    async start(){assert(first.removed,'old daemon must be removed before fresh daemon startup');events.push('new-host-started');if(options.failStart)throw Error('new-start-failed');}

    async platform(){events.push('new-host-ci-registry');if(options.cancelDuringPlatform){first.canceled=true;assert.equal(this.canceled,true);throw Error('canceled');}}

    cleanup(){events.push('new-host-cleanup');return !options.failCleanup;}
  }
  return {Candidate:FakeCandidate,capture:async()=>{events.push('backups-captured');return input;},
    verifyRestore:async()=>events.push('identity-and-tls-verified'),verifyRegistryBlob:async()=>events.push('old-registry-blob-verified')};
}

test('recovery removes original host before starting fresh host, preserves budget and records only safe evidence',async t=>{
  const input=fixture(t),first=original(),deps=dependencies(first,input);
  await recovery.run(first,()=>'/unused',deps);
  const second=deps.Candidate.instance;
  assert.equal(second.deadline,first.deadline);
  assert.equal(second.spec.restore,input);
  assert.equal(second.secrets.password,first.secrets.password,'expected credentials are a verification oracle');
  assert(first.events.indexOf('original-cleanup')<first.events.indexOf('new-host-started'));
  assert(first.events.indexOf('identity-and-tls-verified')<first.events.indexOf('new-host-ci-registry'));
  assert(first.events.indexOf('new-host-ci-registry')<first.events.indexOf('old-registry-blob-verified'));
  assert.equal(first.evidence.recovery.backupOnly,true);
  assert.equal(first.evidence.recovery.acmeRenewalVerified,false);
  assert(!JSON.stringify(first.evidence).includes(first.secrets.password));
  assert(!fs.existsSync(input.directory),'private archives removed only after cleanup');
});

test('failed original-host removal without ACME prevents a second daemon and retains the completed archives',async t=>{
  for(const throws of [false,true]){
    const input=fixture(t),first=original(),deps=dependencies(first,input);
    const failure=Error('original-host-cleanup-failed');
    first.cleanup=()=>{if(throws)throw failure;return false;};
    await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),error=>{
      assert.equal(error.message,'original-host-cleanup-failed');
      if(throws)assert.equal(error,failure);
      return true;
    });
    assert(!first.events.includes('new-host-created'));
    assert.equal(recovery.hashFile(input.configArchive),input.configHash);
    assert.equal(recovery.hashFile(input.seedArchive),input.seedHash);
  }
});

for(const [budget,guided,publicUpgrade]of [[3600000,false],[4500000,true],[360*60000,true,{}]])test(`upgrade recovery preserves its shared ${budget/60000}-minute deadline`,async t=>{
  const {Candidate}=require('./disposable-candidate');
  const input=fixture(t),first=original(),deps=dependencies(first,input),calls=[];
  first.startedAt=1000;first.deadline=first.startedAt+budget;
  first.spec.gitlabUpgradeAcceptance=true;
  first.spec.guidedPreviewAcceptance=guided;
  first.spec.publicUpgrade=publicUpgrade;
  let now=first.deadline-25*60000;
  deps.Candidate.prototype.start=async function(){
    assert(first.removed);
    assert.equal(this.deadline,first.deadline,'fresh host must inherit the original absolute end');
    this.now=()=>now;this.exec=(args,options)=>{calls.push({args,options});return '';};
    await Candidate.prototype.call.call(this,['fixture-operation'],{timeout:30*60000});
    assert.equal(calls.at(-1).options.timeout,25*60000,
      'time spent on the removed host is unavailable to the fresh host');
    now=first.deadline+1;
    await assert.rejects(()=>Candidate.prototype.call.call(this,['fixture-after-expiry']),/canceled-or-overall-timeout/);
    assert.equal(calls.length,1,'no command may reset or outlive the shared deadline');
    throw Error('fixture-deadline-observed');
  };
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/fixture-deadline-observed/);
  assert(first.events.includes('new-host-cleanup'));
  assert(!fs.existsSync(input.directory));
});

test('restored startup failure still cleans owned daemon',async t=>{
  const input=fixture(t),first=original(),deps=dependencies(first,input,{failStart:true});
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/new-start-failed/);
  assert(first.events.includes('new-host-cleanup'));
  assert(!fs.existsSync(input.directory));
});

test('cancellation remains shared with second daemon lifecycle',async t=>{
  const input=fixture(t),first=original(),deps=dependencies(first,input,{cancelDuringPlatform:true});
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/canceled/);
  assert(first.events.includes('new-host-cleanup'));
});

test('cleanup failure fails acceptance and retains private recovery inputs',async t=>{
  const input=fixture(t),first=original(),deps=dependencies(first,input,{failCleanup:true});
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/restored-host-cleanup-failed/);
  assert(fs.existsSync(input.configArchive));
  assert.equal(fs.statSync(input.configArchive).mode&0o777,0o600);
});

for(const [mode,failures]of [
  ['cleanup refusal',[{message:'restored-host-cleanup-failed',operation:'restored-host-cleanup'}]],
  ['cleanup exception',[{message:'restored-host-cleanup-failed',operation:'restored-host-cleanup',systemCode:'EACCES'}]],
  ['report exception',[{message:'restored-host-report-failed',operation:'restored-host-report',systemCode:'EACCES'}]],
  ['cleanup and report exceptions',[
    {message:'restored-host-cleanup-failed',operation:'restored-host-cleanup',systemCode:'EACCES'},
    {message:'restored-host-report-failed',operation:'restored-host-report',systemCode:'EACCES'}
  ]]
])test('recovery preserves the second-host failure through '+mode,async t=>{
  const input=fixture(t),first=original(),deps=dependencies(first,input);
  const reportOnly=mode==='report exception';
  const primary=reportOnly?Object.assign(Error('restore-rehearsal-failed-at-verify-pair'),{exitCode:1}):
    Object.assign(Error('candidate-overall-timeout'),{systemCode:'ETIMEDOUT',noRetry:true});
  const secret='private-recovery-cleanup-path';
  let reports=0;
  deps.acme={cleanup(){first.events.push('authority-cleanup');return true;}};
  deps.Candidate.prototype.start=async()=>{throw primary;};
  deps.Candidate.prototype.cleanup=function(){
    first.events.push('new-host-cleanup');
    if(mode==='cleanup refusal')return false;
    if(reportOnly)return true;
    throw Object.assign(Error(secret),{systemCode:'EACCES'});
  };
  deps.Candidate.prototype.report=function(){
    first.events.push('new-host-receipt');
    if(++reports===2&&mode.includes('report'))throw Object.assign(Error(secret),{code:'EACCES',path:input.directory});
  };
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),error=>{
    assert(error instanceof AggregateError);
    assert.equal(error.cause,primary);
    assert.deepEqual([error.message,error.exitCode,error.systemCode,error.noRetry],
      [primary.message,primary.exitCode,primary.systemCode,primary.noRetry]);
    assert.equal(error.errors[0],primary);
    const secondary=error.errors.slice(1).map(({message,operation,systemCode})=>({message,operation,...(systemCode?{systemCode}:{})}));
    assert.deepEqual(secondary,failures);
    assert(error.errors.slice(1).every(failure=>!String(failure.stack).includes(secret)&&!failure.path));
    return true;
  });
  assert.equal(reports,2);
  assert.deepEqual(first.events.slice(-(reportOnly?3:2)),[
    'new-host-cleanup','new-host-receipt',...(reportOnly?['authority-cleanup']:[])
  ]);
  assert.equal(first.events.includes('authority-cleanup'),reportOnly);
  assert.equal(recovery.hashFile(input.configArchive),input.configHash);
  assert.equal(recovery.hashFile(input.seedArchive),input.seedHash);
});

test('bootstrap uses only declared binary streams and restores before normal controller startup',async t=>{
  const input=fixture(t),calls=[],stages=[];
  const candidate={spec:{restore:input},daemon:'owned-private-daemon',now:()=>0,deadline:200000,stage:async(name,action)=>{stages.push(name);return action();},call:async(args,options)=>{calls.push({args,options});return '';},inner:async(args,options)=>{calls.push({args,options});return args.includes('source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"')?'systembootstrapper/wizard':'';}};
  await recovery.bootstrapRestore(candidate,{storage:storageFixture});
  assert(!calls.some(call=>call.args[0]==='cp'),'no Docker cp binary transport');
  const uploads=calls.filter(call=>call.options?.inputFile);
  assert.deepEqual(uploads.map(call=>call.options.inputFile),[input.configArchive,input.seedArchive,input.configArchive,input.configArchive]);
  assert(!calls.some(call=>call.options?.input && Buffer.isBuffer(call.options.input)),'archive bytes never buffered into JSON input');
  const seed=calls.findIndex(call=>call.args.includes('/system/dist/modules/storage/entry.js')&&call.args.includes('restore'));
  const normalCreate=calls.findIndex(call=>call.args[0]==='create'&&!call.args.includes('--entrypoint'));
  assert(seed>=0&&normalCreate>seed,'restore completes before normal controller creation');
  assert(calls[seed].args.includes('SYSTEM_SEED_CONFIGURATION_BACKUP=/recovery-inputs/bootstrapper.zip'),
    'the native helper must validate and import the real Wizard ZIP');
  assert.deepEqual(stages,['recovery-seed-native-restore']);
  assert.deepEqual(calls[seed].options.failureCodes,recovery.SEED_RESTORE_FAILURE_CODES);
  const hostBackup=calls.findIndex(call=>call.args.at(-1)?.includes('cat > /recovery-inputs/bootstrapper.zip'));
  assert(hostBackup>=0&&hostBackup<seed);
  const clearFixture=calls.findIndex(call=>call.args.at(-1)?.includes("fs.unlinkSync('/state/.docker.env')"));
  assert(clearFixture>=0&&clearFixture<hostBackup,'the native import starts from fresh configuration storage');
  assert(calls.at(-1).args.at(-1)==='/system/bootstrapper.zip','the recreated controller receives the actual archive for the Push proof');
  const initialCreate=calls.find(call=>call.args[0]==='create');
  const controllers=calls.filter(call=>call.args[0]==='create');
  assert.equal(controllers.length,2);
  for(const {args}of controllers)assert(args.some((value,index)=>value==='--env'&&args[index+1]==="GITLAB_OMNIBUS_CONFIG=puma['worker_processes'] = 2"),
    'both the restore helper controller and the normal restored controller retain the disposable Puma bound');
  assert(initialCreate.args.includes('/bin/sh')&&initialCreate.args.includes('sleep infinity'));
  assert(!initialCreate.args.includes(recovery.SEED+':/seed'),'backup is attached only to the transient operation helper');
  assert(initialCreate.args.includes('PERSISTENCE_MODE=local'));
  assert(initialCreate.args.includes('--restart'));
  assert(initialCreate.args.includes(recovery.BASE+'/host/letsencrypt:/host-letsencrypt'));
  assert(!initialCreate.args.some(arg=>arg.includes('/candidate-data/platform')),'old live paths never mounted');
  const rebind=calls.find(call=>call.args.includes('rebind-renewal'));
  assert(rebind.args.includes('system-candidate:under-test')&&rebind.args.includes('--network'));
  assert.deepEqual(rebind.args.slice(-4),['--directory','/renewal-state/renewal','--webroot',recovery.BASE+'/ssl/acme-http01']);
  assert(calls.indexOf(rebind)>seed&&calls.indexOf(rebind)<normalCreate);
  assert(!calls.some(call=>call.args.includes('/opt/gitlab/embedded/bin/python3')));
});

test('native Seed restore records exact public failures through the Docker boundary and redacts other output',async t=>{
  const {Candidate,recover}=require('./disposable-candidate');
  const {spawnSync}=require('node:child_process');
  const input=fixture(t),bin=path.join(input.directory,'bin');fs.mkdirSync(bin);
  const example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  const hash='a'.repeat(64),previousPath=process.env.PATH;
  const driver=new Candidate({example,daemonImage:'docker:29-dind@sha256:'+hash,
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx']
      .map(role=>[role,{id:'sha256:'+hash,archive:path.join(input.directory,role+'.tar')}]))});
  const storage=path.join(__dirname,'../../apps/bootstrapper/dist/modules/storage');
  const snapshot=path.join(input.directory,'snapshot');
  for(const directory of ['srv','ssl','letsencrypt'])fs.mkdirSync(path.join(snapshot,directory),{recursive:true});
  const payload=path.join(snapshot,'srv','proof');
  fs.writeFileSync(payload,'original');
  require(path.join(storage,'manifest')).create(snapshot);
  fs.writeFileSync(payload,'corrupt');
  const observe=()=>spawnSync(process.execPath,['-e',`
    const [storage,snapshot]=process.argv.slice(1);
    try {require(storage+'/manifest').verify(snapshot,false);}
    catch(error){require(storage+'/entry').reportFailure(error,['launch','restore']);}
  `,storage,snapshot],{encoding:'utf8'});
  const observed=observe();
  assert.equal(observed.status,1);
  assert.equal(observed.signal,null);
  assert.equal(observed.stderr,'Seed operation failed: seed-payload-invalid.\n');

  fs.unlinkSync(path.join(snapshot,'manifest.json'));
  const incomplete=observe();
  assert.equal(incomplete.status,1);
  assert.equal(incomplete.stderr,'Seed operation failed: incomplete-seed-generation.\n');

  const wrapper='Seed operation failed: seed-helper-operation-failed.';
  const secret='private-fixture-token /private/operator-path';
  const cases=[
    {output:observed.stderr,reason:'seed-payload-invalid',status:observed.status},
    {output:wrapper+'\n'+observed.stderr,reason:'seed-payload-invalid',status:observed.status},
    {output:incomplete.stderr,reason:'incomplete-seed-generation',status:incomplete.status},
    ...['seed-target-unavailable','restore-target-not-empty'].map(reason=>
      ({output:'Seed operation failed: '+reason+'.',reason,status:1})),
    ...Object.entries(recovery.SEED_RESTORE_FAILURE_CODES).map(([output,reason])=>({output,reason,status:7})),
    {output:'Seed operation failed: private-fixture-token.',reason:'docker-exec-failed',status:1},
    {output:'seed-payload-invalid',reason:'docker-exec-failed',status:1},
    {output:'prefix '+observed.stderr,reason:'docker-exec-failed',status:1},
    {output:observed.stderr.trimEnd()+' extra',reason:'docker-exec-failed',status:1},
    {output:observed.stderr,reason:'docker-exec-failed',signal:'SIGTERM'},
  ];
  const calls=[],events=[],progress=[],expected=[];
  const candidate=new Candidate({...driver.spec,restore:input,fullAcceptance:true},
    {now:()=>0,progress:event=>progress.push(event),docker(args,options){
      if(args.includes('/system/dist/modules/storage/entry.js')&&args.includes('restore')){
        calls.push(options.timeout);
        return driver.exec(args,options);
      }
      return args.some(arg=>arg.includes('WIZARD_IMAGE:-systembootstrapper/wizard'))?'systembootstrapper/wizard':'';
    }});
  candidate.daemon='a'.repeat(64);
  candidate.deadline=234567;
  try{
    process.env.PATH=bin+path.delimiter+previousPath;
    for(const {output,reason,status,signal}of cases){
      fs.writeFileSync(path.join(bin,'docker'),'#!/usr/bin/env node\n'+
        'process.stderr.write('+JSON.stringify(output+'\n'+secret+'\n')+');\n'+
        (signal?'process.kill(process.pid,'+JSON.stringify(signal)+');':'process.exitCode='+status+';'),
        {mode:0o755});
      await assert.rejects(()=>recovery.bootstrapRestore(candidate,
        {storage:{...storageFixture,detach:async()=>events.push('detached')}}),error=>{
        assert.equal(error.message,reason);
        assert.equal(error.exitCode,status??null);
        assert(!String(error.stack).includes(secret));
        return true;
      });
      const stage={name:'recovery-seed-native-restore',status:'failed',milliseconds:0,reason,
        ...(status===undefined?{}:{exitCode:status})};
      expected.push(stage);
      assert.deepEqual(progress.slice(-2),[{name:stage.name,status:'started'},stage]);
    }
    assert.deepEqual(calls,cases.map(()=>candidate.deadline),'the outer candidate owns the command deadline');
    assert.deepEqual(candidate.results,expected);
    candidate.report(input.directory);
    const receipt=fs.readFileSync(path.join(input.directory,'results.json'),'utf8');
    assert.deepEqual(recover(JSON.parse(receipt)).results,expected);
    assert(!receipt.includes('private-fixture-token'));
    assert(!receipt.includes('/private/operator-path'));
    assert.deepEqual(events,[],'a failed native restore does not detach its backup');
  }finally{process.env.PATH=previousPath;}
});

test('tampered or wrong-path recovery input fails before any Docker action',async t=>{
  const input=fixture(t),calls=[];
  const candidate={spec:{restore:{...input,configHash:'0'.repeat(64)}},call:async args=>calls.push(args),inner:async args=>calls.push(args)};
  await assert.rejects(()=>recovery.bootstrapRestore(candidate),/input-identity-mismatch/);
  candidate.spec.restore={...input,base:'/candidate-data/platform'};
  await assert.rejects(()=>recovery.bootstrapRestore(candidate),/input-identity-mismatch/);
  assert.equal(calls.length,0);
});

test('exporter requires exact artifact hash and refuses symlink inputs',t=>{
  const input=fixture(t),spec={configurationExporter:{archive:input.configArchive,sha256:input.configHash}};
  assert.equal(recovery.exporter(spec),input.configArchive);
  assert.throws(()=>recovery.exporter({configurationExporter:{...spec.configurationExporter,sha256:'0'.repeat(64)}}),/identity-mismatch/);
  const link=path.join(input.directory,'linked-exporter');fs.symlinkSync(input.configArchive,link);
  assert.throws(()=>recovery.exporter({configurationExporter:{archive:link,sha256:input.configHash}}),/identity-mismatch/);
});


test('actual TLS probe validates its CA, SNI and host and can close before reading the backup response',async t=>{
  const https=require('node:https');
  const {execFileSync,spawn}=require('node:child_process');
  const input=fixture(t),cert=path.join(input.directory,'cert.pem'),key=path.join(input.directory,'key.pem');
  const foreignCert=path.join(input.directory,'foreign.pem'),foreignKey=path.join(input.directory,'foreign.key');
  const journal=path.join(input.directory,'coordinated-backups'),id='a'.repeat(32);
  const status={id,format:'system-coordinated-backup-v1',state:'working'};
  let submitted=0;
  const clientClosed=Promise.withResolvers();
  for(const [certificate,privateKey]of [[cert,key],[foreignCert,foreignKey]]){
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-subj','/CN=wizard.candidate.test',
      '-addext','subjectAltName=DNS:wizard.candidate.test,DNS:'+recovery.WIZARD_ALIAS,'-keyout',privateKey,'-out',certificate],{stdio:'ignore'});
  }
  const server=https.createServer({cert:fs.readFileSync(cert),key:fs.readFileSync(key)},(req,res)=>{
    const host=req.headers.host.split(':')[0];assert.equal(req.socket.servername,host);
    if(req.url==='/command/backup'){
      assert.equal(req.method,'POST');
      submitted++;
      fs.mkdirSync(path.join(journal,id),{recursive:true});
      fs.writeFileSync(path.join(journal,id,'status.json'),JSON.stringify(status));
      res.on('close',()=>clientClosed.resolve(res.writableEnded));
      res.writeHead(202);res.flushHeaders();
    }
    else if(host===recovery.WIZARD_ALIAS){assert.equal(req.url,recovery.ALIAS_ROUTE);res.writeHead(308,{Location:'https://wizard.candidate.test'+recovery.ALIAS_ROUTE});res.end();}
    else {assert.equal(host,'wizard.candidate.test');res.end('verified synthetic TLS');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const candidate={inner:async(args,options)=>{
    if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
    return new Promise((resolve,reject)=>{
      // The test process sees the fixture journal inside its own temporary directory.
      const script=args.at(-1).replace("'/state/.coordinated-backups'",JSON.stringify(journal));
      const child=spawn(process.execPath,['-e',script],{stdio:['pipe','pipe','pipe']});let output='';
      child.stdout.on('data',chunk=>output+=chunk);child.stderr.resume();child.on('error',reject);
      child.on('close',code=>code===0?resolve(output):reject(Error('verified-tls-rejected')));
      child.stdin.end(options.input);
    });
  }};
  const connection={certificate:cert,port:server.address().port};
  const response=await recovery.tlsProbe(candidate,'wizard.candidate.test','/',{},connection);
  assert.equal(response.status,200);assert.equal(response.body,'verified synthetic TLS');
  assert.equal(response.serial,new (require('crypto').X509Certificate)(fs.readFileSync(cert)).serialNumber);
  const alias=await recovery.tlsProbe(candidate,recovery.WIZARD_ALIAS,recovery.ALIAS_ROUTE,{},connection);
  assert.equal(alias.status,308);assert.equal(alias.headers.location,'https://wizard.candidate.test'+recovery.ALIAS_ROUTE);assert.equal(alias.serial,response.serial);
  await assert.rejects(()=>recovery.tlsProbe(candidate,'wrong.candidate.test','/',{},connection),/tls-rejected/);
  await assert.rejects(()=>recovery.tlsProbe(candidate,'wizard.candidate.test','/',{},{...connection,certificate:foreignCert}),/tls-rejected/);
  const disconnected=await recovery.tlsProbe(candidate,'wizard.candidate.test','/command/backup',
    {method:'POST'},{...connection,disconnectBackup:true});
  assert.deepEqual(disconnected,{status:202,disconnected:true,working:status});
  assert.equal(await clientClosed.promise,false,'the peer saw the close before it wrote the response body');
  assert.equal(submitted,1);
});

test('HTTP routing probe preserves the raw path/query and response Location without following redirects',async t=>{
  const {spawn}=require('node:child_process'),http=require('node:http');
  const server=http.createServer((req,res)=>{
    assert.equal(req.headers.host.split(':')[0],recovery.WIZARD_ALIAS);assert.equal(req.url,recovery.ALIAS_ROUTE);
    res.writeHead(308,{Location:'https://wizard.candidate.test'+recovery.ALIAS_ROUTE});res.end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const candidate={inner:async(args,options)=>{
    if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,['-e',args.at(-1)],{stdio:['pipe','pipe','pipe']});let output='';
      child.stdout.on('data',chunk=>output+=chunk);child.stderr.resume();child.on('error',reject);
      child.on('close',code=>code===0?resolve(output):reject(Error('http-routing-rejected')));child.stdin.end(options.input);
    });
  }};
  const response=await recovery.httpProbe(candidate,recovery.WIZARD_ALIAS,recovery.ALIAS_ROUTE,{},{port:server.address().port});
  assert.equal(response.status,308);assert.equal(response.headers.location,'https://wizard.candidate.test'+recovery.ALIAS_ROUTE);
  assert.equal(response.serial,undefined);
});

function aliasFixture(change){
  const requests=[],files=[];
  const candidate={spec:{},wait:async action=>assert(await action())};
  const probe=tls=>async(_candidate,host,route,_options,connection)=>{
    requests.push({tls,host,route,connection});
    const challenge=route.startsWith('/.well-known/acme-challenge/');
    const response=challenge?{status:route.endsWith('-missing')?404:200,headers:{},body:route.endsWith('-missing')?'':'system-bootstrapper-canonical-alias-http01'}:
      {status:308,headers:{location:'https://wizard.candidate.test'+route},body:''};
    if(tls)response.serial='BB';return change?change(response,{tls,route,challenge}):response;
  };
  return {candidate,requests,files,dependencies:{httpProbe:probe(false),tlsProbe:probe(true),node:async(_candidate,action,input)=>files.push({action:action.toString(),input})}};
}
test('alias verification checks HTTP and CA-verified HTTPS redirects, exact URI, direct challenges and the served serial',async()=>{
  const f=aliasFixture();await recovery.verifyAliasRouting(f.candidate,{certificate:'/fixture-ca',serial:'BB'},f.dependencies);
  assert.equal(f.requests.length,8);assert(f.requests.every(request=>request.host===recovery.WIZARD_ALIAS));
  for(const tls of [false,true])assert.deepEqual(f.requests.filter(request=>request.tls===tls).map(request=>request.route),
    ['/',recovery.ALIAS_ROUTE,'/.well-known/acme-challenge/canonical-alias-check','/.well-known/acme-challenge/canonical-alias-check-missing']);
  assert.equal(f.files.length,2);assert(f.files[0].action.includes('writeFileSync'));assert(f.files[1].action.includes('rmSync'));
  assert(f.requests.filter(request=>request.tls).every(request=>request.connection.certificate==='/fixture-ca'));
});
test('alias verification rejects stripped/changed targets, redirecting challenges and stale TLS before recording acceptance',async()=>{
  const cases=[
    [(response,{challenge})=>challenge?response:{...response,status:200},'redirect'],
    [(response,{challenge})=>challenge?response:{...response,headers:{location:'https://wizard.candidate.test/'}},'redirect'],
    [(response,{challenge})=>challenge?response:{...response,headers:{location:'https://other.candidate.test'+recovery.ALIAS_ROUTE}},'redirect'],
    [(response,{challenge})=>challenge?{...response,status:308,headers:{location:'https://wizard.candidate.test/'}}:response,'challenge'],
    [(response,{challenge})=>challenge?{...response,body:'private-upstream-body'}:response,'challenge'],
    [(response,{tls})=>tls?{...response,serial:'AA'}:response,'redirect']
  ];
  for(const [change,reason]of cases){
    const f=aliasFixture(change);
    await assert.rejects(()=>recovery.verifyAliasRouting(f.candidate,{serial:'BB'},f.dependencies),{message:'canonical-alias-'+reason+'-failed'});
    assert.equal(f.files.length,2,'failed verification still removes its owned challenge');
  }
});
test('original and restored alias checks rerender/reload and restart only the private entry proxy',async()=>{
  for(const phase of ['original','restored']){
    const events=[],connection={certificate:'/fixture-ca'};
    const candidate={stage:async(name,action)=>{events.push(name);return action();},inner:async args=>events.push(args)};
    await recovery.verifyAliasLifecycle(candidate,connection,phase,{verifyAliasRouting:async(actual,actualConnection)=>{
      assert.equal(actual,candidate);assert.equal(actualConnection,connection);events.push('verified');
    }});
    assert.deepEqual(events,[
      'recovery-'+phase+'-alias-routing','verified','recovery-'+phase+'-alias-reload',
      ['exec','-w','/system','system_bootstrapper_1','node','/system/dist/modules/projects-routing/entry.js','routing','reload','/system','/templates'],'verified',
      'recovery-'+phase+'-alias-restart',['restart','system_web_1'],'verified'
    ]);
  }
});
test('alias lifecycle failures retain bounded diagnostic codes and the shared cancellation reason',async()=>{
  const {Candidate}=require('./disposable-candidate');
  for(const phase of ['original','restored'])for(const failed of ['routing','reload','restart']){
    const stages=[],events=[];
    const candidate={results:stages,now:()=>0,checkpoint:()=>{},stage:Candidate.prototype.stage,
      inner:async args=>{
        const name=args[0]==='restart'?'restart':'reload';events.push(name);
        if(name===failed)throw Object.assign(Error('private-upstream-error'),{exitCode:23});
      }};
    const dependencies={verifyAliasRouting:async()=>{if(failed==='routing')throw Error('canonical-alias-redirect-failed');}};
    const reason=failed==='routing'?'canonical-alias-redirect-failed':'recovery-'+phase+'-alias-'+failed+'-failed';
    await assert.rejects(()=>recovery.verifyAliasLifecycle(candidate,{},phase,dependencies),{message:reason});
    assert.equal(stages.at(-1).reason,reason);assert.equal(stages.at(-1).name,'recovery-'+phase+'-alias-'+failed);
    assert(!JSON.stringify(stages).includes('private-'));
    if(failed!=='routing')assert.equal(stages.at(-1).exitCode,23);
    if(failed==='reload')assert(!events.includes('restart'));
  }
  const canceled={stage:async(_name,action)=>action()};
  await assert.rejects(()=>recovery.verifyAliasLifecycle(canceled,{},'original',{verifyAliasRouting:async()=>{throw Error('canceled-or-overall-timeout');}}),
    {message:'canceled-or-overall-timeout'});
});


test('recording backup fixture settings never replaces an existing image/version/binding choice',()=>{
  const actual='export WIZARD_IMAGE="registry.private.test/wizard@sha256:'+'a'.repeat(64)+'"\nGITLAB_IMAGE="gitlab/gitlab-ce:19.4.2-ce.0"\nGITLAB_SSH_BIND="127.0.0.1:2222"\nSYNC_DOMAIN_MODE="0"\n';
  const updated=recovery.updateConfiguration(actual,{WIZARD_IMAGE:'systembootstrapper/wizard',GITLAB_IMAGE:'incompatible-default',GITLAB_SSH_BIND:'22',SYNC_DOMAIN_MODE:'2'});
  assert(updated.includes('registry.private.test/wizard@sha256:'));
  assert(updated.includes('gitlab/gitlab-ce:19.4.2-ce.0'));
  assert(updated.includes('127.0.0.1:2222'));
  assert(updated.includes("SYNC_DOMAIN_MODE='2'"));
  assert(!updated.includes('incompatible-default'));
});

test('a private Wizard pin fails explicitly without silently selecting the fixture image',async t=>{
  const input=fixture(t),calls=[];
  const candidate={spec:{restore:input},daemon:'owned-private-daemon',call:async(args,options)=>{calls.push({args,options});return '';},inner:async(args,options)=>{calls.push({args,options});return args.includes('source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"')?'registry.private.test/wizard@sha256:'+'a'.repeat(64):'';}};
  await assert.rejects(()=>recovery.bootstrapRestore(candidate,{storage:storageFixture}),/wizard-pin-recovery-artifact-not-declared/);
  assert(!calls.some(call=>call.args[0]==='create'&&!call.args.includes('--entrypoint')),'normal provisioning must not conceal a substituted image');
});

test('the private image oracle requires an exact owned-registry artifact absent from declared build archives',()=>{
  const f=privateFixture();assert.equal(recovery.privateWizardDescriptor(f.expected,f),f.expected);
  for(const change of [{imageId:f.images.wizard.id},{sourceImageId:'sha256:'+'0'.repeat(64)},{imageRef:f.expected.imageRef.replace('root/wizard','root/other')},{markerPath:'/etc/passwd'},{projectId:0}]){
    assert.throws(()=>recovery.privateWizardDescriptor({...f.expected,...change},f),/descriptor-invalid/);
  }
});
test('declared private pin remains exact and both its new image ID and reference must be absent before startup',async t=>{
  const input=fixture(t),f=privateFixture(),calls=[];input.expected.privateWizard=f.expected;
  const candidate={spec:{restore:input,privateWizardRecovery:true,images:f.images},daemon:'owned-private-daemon',now:()=>0,deadline:200000,stage:async(_name,action)=>action(),call:async(args,options)=>{calls.push({args,options});return '';},inner:async(args,options)=>{
    calls.push({args,options});if(args[0]==='image')throw Error('absent image');
    return args.includes('source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"')?f.expected.imageRef:'';
  }};
  await recovery.bootstrapRestore(candidate,{storage:storageFixture});
  assert.deepEqual(calls.filter(call=>call.args[0]==='image').map(call=>call.args.at(-1)),[f.expected.imageRef,f.expected.imageId]);
  assert(calls.some(call=>call.args[0]==='create'&&!call.args.includes('--entrypoint')));
  assert(!calls.some(call=>call.args.some(arg=>arg===f.expected.imageRef)&&call.args[0]==='tag'),'the test must not manufacture a cached pin');
});
test('an already cached private layer fails acceptance before normal platform startup',async t=>{
  const input=fixture(t),f=privateFixture(),calls=[];input.expected.privateWizard=f.expected;
  const candidate={spec:{restore:input,privateWizardRecovery:true,images:f.images},daemon:'owned-private-daemon',call:async()=>'',inner:async args=>{
    calls.push(args);return args.includes('source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"')?f.expected.imageRef:'cached image';
  }};
  await assert.rejects(()=>recovery.bootstrapRestore(candidate,{storage:storageFixture}),/image-already-cached/);
  assert(!calls.some(args=>args[0]==='create'&&!args.includes('--entrypoint')));
});
test('private-image proof requires the restored container identity, marker and zero live recovery credentials',async()=>{
  const expected=privateFixture().expected;
  const candidate={stage:async(_name,action)=>action(),inner:async args=>args[0]==='inspect'?expected.imageId:expected.marker,rails:async()=>({active:0})};
  await recovery.verifyPrivateWizard(candidate,expected);assert.equal(candidate.privateWizardPinVerified,true);
  for(const fault of ['image','marker','credential']){
    const bad={...candidate,privateWizardPinVerified:false,inner:async args=>args[0]==='inspect'?(fault==='image'?'sha256:'+'f'.repeat(64):expected.imageId):(fault==='marker'?'different-marker':expected.marker),rails:async()=>({active:fault==='credential'?1:0})};
    await assert.rejects(()=>recovery.verifyPrivateWizard(bad,expected),/restoration-or-credential-cleanup-failed/);assert.equal(bad.privateWizardPinVerified,false);
  }
});
test('native private image descriptors retain exact project, build, source, registry and uncached image identity',()=>{
  const f=privateNativeFixture();assert.equal(recovery.privateWizardDescriptor(f.expected,f),f.expected);
  for(const change of [{kind:'unknown'},{projectId:0},{pipelineId:0},{jobId:0},{runnerId:0},{sourceCommit:'latest'},
    {registryHost:'foreign.invalid'},{projectPath:'team/../native-source'},{imageId:f.images.wizard.id},
    {imageRef:f.expected.imageRef.replace('team/native-source','team/other')},{marker:'a'.repeat(24)},{sourceImageId:f.images.wizard.id}])
    assert.throws(()=>recovery.privateWizardDescriptor({...f.expected,...change},f),/descriptor-invalid/);
  assert.throws(()=>recovery.privateWizardDescriptor(f.expected,{...f,supportImages:{helper:{id:f.expected.imageId}}}),/descriptor-invalid/);
});
test('native private recovery starts with neither immutable reference nor image ID cached',async t=>{
  for(const cached of [false,true]) {
    const input=fixture(t),f=privateNativeFixture(),calls=[];input.expected.privateWizard=f.expected;
    const candidate={spec:{restore:input,privateWizardRecovery:true,images:f.images},daemon:'owned-private-daemon',now:()=>0,deadline:200000,stage:async(_name,action)=>action(),
      call:async(args,options)=>{calls.push({args,options});return '';},inner:async(args,options)=>{
        calls.push({args,options});if(args[0]==='image'){if(cached)return 'cached image';throw Error('absent image');}
        return args.includes('source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"')?f.expected.imageRef:'';
      }};
    if(cached)await assert.rejects(recovery.bootstrapRestore(candidate,{storage:storageFixture}),/image-already-cached/);
    else {
      await recovery.bootstrapRestore(candidate,{storage:storageFixture});
      assert.deepEqual(calls.filter(call=>call.args[0]==='image').map(call=>call.args.at(-1)),[f.expected.imageRef,f.expected.imageId]);
    }
    assert(!calls.some(call=>call.args[0]==='tag'||call.args[0]==='build'),'Native recovery manufactured its image');
  }
});
test('native private restoration verifies exact running ID, OCI source revision and revoked deploy tokens without a marker',async()=>{
  const {expected}=privateNativeFixture(),calls=[];
  const candidate={stage:async(_name,action)=>action(),inner:async args=>{
    calls.push(args);assert.equal(args[0],'inspect','Native recovery must not require a synthetic marker');
    return args[2]==='{{.Image}}'?expected.imageId:expected.sourceCommit;
  },rails:async()=>({active:0})};
  await recovery.verifyPrivateWizard(candidate,expected);assert.equal(candidate.privateWizardPinVerified,true);
  assert.equal(calls.length,2);
  for(const fault of ['image','source','credential']) {
    const bad={...candidate,privateWizardPinVerified:false,inner:async args=>args[2]==='{{.Image}}'?
      (fault==='image'?'sha256:'+'0'.repeat(64):expected.imageId):(fault==='source'?'0'.repeat(40):expected.sourceCommit),
      rails:async()=>({active:fault==='credential'?1:0})};
    await assert.rejects(recovery.verifyPrivateWizard(bad,expected),/restoration-or-credential-cleanup-failed/);
    assert.equal(bad.privateWizardPinVerified,false);
  }
});
test('an independent ACME authority survives the host switch and is removed after both heavy hosts',async t=>{
  const input=fixture(t),first=original();first.spec.acmeRenewalAcceptance=true;input.expected.acme={account:'oracle'};
  const deps=dependencies(first,input);
  deps.LocalAcme=class{
    constructor(owner){assert.equal(owner,first);}

    async start(){first.events.push('authority-start');}

    async renew(second,expected){assert.equal(expected,input.expected.acme);first.events.push('actual-renewal-proof');second.acmeRenewalVerified=true;}

    cleanup(){first.events.push('authority-cleanup');return true;}
  };
  await recovery.run(first,()=>'/unused',deps);
  assert(first.events.indexOf('authority-start')<first.events.indexOf('backups-captured'));
  assert(first.events.indexOf('new-host-started')<first.events.indexOf('actual-renewal-proof'));
  assert(first.events.indexOf('new-host-cleanup')<first.events.indexOf('authority-cleanup'));
  assert.equal(first.evidence.recovery.acmeRenewalVerified,true);assert.equal(first.evidence.recovery.syntheticTlsVerified,false);
});
test('authority startup failure cleans the original owned host before removing tiny fixture dependencies',async t=>{
  const input=fixture(t),first=original();first.spec.acmeRenewalAcceptance=true;
  const deps=dependencies(first,input);
  deps.LocalAcme=class{
    async start(){throw Error('authority-start-failed');}

    cleanup(){first.events.push('authority-cleanup');return true;}
  };
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/authority-start-failed/);
  assert(first.events.indexOf('original-cleanup')<first.events.indexOf('authority-cleanup'));
  assert(!first.events.includes('new-host-created'));
});
test('failed restored-host cleanup retains authority dependencies and private archives',async t=>{
  const input=fixture(t),first=original();first.spec.acmeRenewalAcceptance=true;
  const deps=dependencies(first,input,{failCleanup:true});
  deps.LocalAcme=class{async start(){}async renew(){}cleanup(){first.events.push('authority-cleanup');return true;}};
  await assert.rejects(()=>recovery.run(first,()=>'/unused',deps),/restored-host-cleanup-failed/);
  assert(!first.events.includes('authority-cleanup'));assert(fs.existsSync(input.configArchive));
});
test('Fetch after ACME activation uses authenticated CA-verified HTTPS for all configuration requests',async()=>{
  const requests=[],logo=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8').slice(0,1184);
  const candidate={secrets:{user:'synthetic-user',password:'synthetic-password'},request:async()=>{throw Error('unsafe HTTP request');},inner:async(args,options)=>{
    if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
    const input=JSON.parse(options.input);requests.push(input);assert.equal(input.host,'sync.candidate.test');assert.equal(input.certificate,'/ssl/fixture-ca.pem');
    if(input.route==='/login')return JSON.stringify({status:200,body:JSON.stringify({accessToken:'synthetic-token'})});
    assert.equal(input.options.headers.Authorization,'Bearer synthetic-token');
    return JSON.stringify({status:200,body:JSON.stringify(input.route==='/config/main'?{data:logo}:[{filename:'.wizard.env'}])});
  }};
  const result=await recovery.syncFetch(candidate,{certificate:'/ssl/fixture-ca.pem'});
  assert.equal(result.main.data,logo);assert.deepEqual(requests.map(input=>input.route),['/login','/config/main','/config/projects']);
});
function identityFixture(failRoute,store={variables:new Map(),owners:[]},owner='c'.repeat(24)){
  const requests=[],stages=[],sha='a'.repeat(40),digest='sha256:'+'b'.repeat(64);
  const index=store.owners.length,reviewSha=(13+index).toString(16).repeat(40),reviewBranch='recovery-review-'+owner.slice(0,8),createdAt='2026-01-01T00:00:00.000Z';
  const state={review:null,discussion:null,nonce:null,username:null,issueIid:7+index,userId:9+index,reviewIid:3+index,reviewBranch,reviewSha};
  store.owners.push(state);
  const candidate={id:owner,evidence:{projectId:12,pipelineId:21},rails:async()=>({token:'private-fixture-token',root_id:1}),
    wait:async action=>assert.equal(await action(),true),
    stage:async(name,action)=>{try{const value=await action();stages.push({name,status:'passed'});return value;}catch(error){stages.push({name,status:'failed',reason:error.message});throw error;}},
    api:async(route,token,method='GET',body)=>{
      assert.equal(token,'private-fixture-token');requests.push({route,method});
      if(route===failRoute)throw Error('private-upstream-body-token-must-not-escape');
      if(route==='/projects/12')return {default_branch:'main',path_with_namespace:'root/recovery'};
      if(route==='/projects/12/repository/branches/main')return {commit:{id:sha}};
      const branchOwner=store.owners.find(item=>route==='/projects/12/repository/branches/'+item.reviewBranch);
      if(branchOwner)return {commit:{id:branchOwner.reviewSha}};
      if(route==='/projects/12/pipelines/21')return {status:'success',sha};
      if(route==='/projects/12/issues'){assert.equal(method,'POST');state.nonce=body.description;return {iid:state.issueIid};}
      const issueOwner=store.owners.find(item=>route==='/projects/12/issues/'+item.issueIid);
      if(issueOwner)return {iid:issueOwner.issueIid,description:issueOwner.nonce};
      if(route==='/projects/12/repository/commits'){
        assert.equal(method,'POST');assert.equal(body.branch,reviewBranch);assert.equal(body.start_sha,sha);
        assert.match(body.commit_message,/\[skip ci\]/);assert.deepEqual(body.actions,[{action:'create',file_path:'recovery-proof.txt',content:state.nonce+'\n'}]);
        return {id:reviewSha};
      }
      if(route==='/projects/12/merge_requests'){
        assert.equal(method,'POST');assert.equal(body.source_branch,reviewBranch);assert.equal(body.target_branch,'main');
        assert(body.description.includes('Recovery proof for #'+state.issueIid));assert.match(body.title,/^Draft:/);
        state.review={id:31+index,iid:state.reviewIid,project_id:12,title:body.title,description:body.description,state:'opened',
          source_branch:body.source_branch,target_branch:body.target_branch,source_project_id:12,target_project_id:12,
          author:{id:1},created_at:createdAt,sha:reviewSha,merge_commit_sha:null,merged_at:null};
        return state.review;
      }
      const reviewOwner=store.owners.find(item=>route==='/projects/12/merge_requests/'+item.reviewIid);
      if(reviewOwner)return reviewOwner.review;
      const discussionRoute='/projects/12/merge_requests/'+state.reviewIid+'/discussions';
      if(route===discussionRoute){
        assert.equal(method,'POST');state.discussion={id:'e'.repeat(40),individual_note:false,
          notes:[{id:41,body:body.body,author:{id:1},created_at:createdAt,updated_at:createdAt,resolvable:true,resolved:false}]};
        return state.discussion;
      }
      if(route===discussionRoute+'/'+'e'.repeat(40)+'/notes'){
        assert.equal(method,'POST');const note={id:42,body:body.body,author:{id:1},created_at:createdAt,updated_at:createdAt,resolvable:true,resolved:false};
        state.discussion.notes.push(note);return note;
      }
      const discussionOwner=store.owners.find(item=>route==='/projects/12/merge_requests/'+item.reviewIid+'/discussions/'+'e'.repeat(40));
      if(discussionOwner)return discussionOwner.discussion;
      if(route==='/projects/12/variables'){
        assert.equal(method,'POST');assert.equal(body.masked,true);assert.match(body.value,/^[a-f0-9]{48}$/);
        if(store.variables.has(body.key))throw Error('private-duplicate-variable-conflict');
        store.variables.set(body.key,{...body});return {...body};
      }
      if(route.startsWith('/projects/12/variables/')){
        assert.equal(method,'GET');const variable=store.variables.get(decodeURIComponent(route.slice('/projects/12/variables/'.length)));
        assert(variable,'Only an existing retained variable can be read.');return {...variable};
      }
      if(route==='/users'){assert.equal(method,'POST');state.username=body.username;return {id:state.userId,username:body.username};}
      const userOwner=store.owners.find(item=>route==='/users/'+item.userId);
      if(userOwner)return {id:userOwner.userId,username:userOwner.username};
      if(route==='/projects/12/registry/repositories')return [{id:14,path:'root/recovery/probe'}];
      if(route==='/projects/12/registry/repositories/14/tags/'+sha)return {digest};
      if(route==='/personal_access_tokens/self'){assert.equal(method,'DELETE');return null;}
      throw Error('unexpected API route');
    }};
  return {candidate,requests,stages,sha,digest,reviewSha,state,store};
}
test('identity capture uses the documented project-scoped tag endpoint and journals every data boundary',async()=>{
  const f=identityFixture();const result=await recovery.recordIdentity(f.candidate);
  assert.equal(result.registryDigest,f.digest);assert.equal(result.imageCommit,f.sha);assert.equal(result.registryId,14);
  assert(f.requests.some(item=>item.route==='/projects/12/registry/repositories/14/tags/'+f.sha));
  assert(!f.requests.some(item=>item.route.startsWith('/registry/repositories/')));
  assert.deepEqual(f.stages.map(item=>item.name),['credential','project','repository-head','pipeline','issue','review-branch','merge-request','review-discussion','review-reply','review-metadata','encrypted-variable','user','registry-repositories','registry-tag','credential-revoked'].map(name=>'recovery-identity-'+name));
  assert.equal(result.head,f.sha,'review fixture must not move the default branch');
  assert.equal(result.mergeRequest.review.sha,f.reviewSha);assert.equal(result.mergeRequest.review.state,'opened');
  assert.equal(result.mergeRequest.discussion.notes.length,2);assert.equal(result.mergeRequest.discussion.notes[1].body,'Recovery reply '+result.nonce);
  assert.equal(result.variableKey,'RECOVERY_ENCRYPTED_PROOF_'+f.candidate.id.toUpperCase());
  assert.deepEqual(f.store.variables.get(result.variableKey),{key:result.variableKey,value:result.nonce,masked:true});
  assert(f.stages.every(item=>item.status==='passed'));
});
test('original and restored owners retain independent masked proof variables and complete identity datasets in the same project',async()=>{
  const first=identityFixture(),original=await recovery.recordIdentity(first.candidate);
  const originalVariable=structuredClone(first.store.variables.get(original.variableKey)),originalState=structuredClone(first.state);
  const second=identityFixture(undefined,first.store,'d'.repeat(24)),migration=await recovery.recordIdentity(second.candidate);
  assert.notEqual(original.variableKey,migration.variableKey);assert.notEqual(original.nonce,migration.nonce);
  assert.deepEqual(first.store.variables.get(original.variableKey),originalVariable);assert.deepEqual(first.state,originalState);
  assert.equal(first.store.variables.size,2);
  assert.deepEqual(first.store.variables.get(migration.variableKey),{key:migration.variableKey,value:migration.nonce,masked:true});
  second.requests.length=0;
  await recovery.verifyServiceIdentity(second.candidate,original);
  await recovery.verifyServiceIdentity(second.candidate,migration);
  assert(second.requests.some(item=>item.route==='/projects/12/variables/'+original.variableKey));
  assert(second.requests.some(item=>item.route==='/projects/12/variables/'+migration.variableKey));
  assert(![...first.requests,...second.requests].some(item=>item.route.includes('/variables')&&['PUT','DELETE'].includes(item.method)));
  assert.deepEqual(first.store.variables.get(original.variableKey),originalVariable);assert.deepEqual(first.state,originalState);
  assert(!JSON.stringify(second.candidate.evidence).includes(migration.nonce));
});
test('retained variable keys are validated before lookup and changed encrypted proof values fail identity checks',async()=>{
  const f=identityFixture(),expected=await recovery.recordIdentity(f.candidate),auth={token:'private-fixture-token',root_id:1};
  for(const variableKey of [undefined,'','RECOVERY_ENCRYPTED_PROOF',expected.variableKey.toLowerCase(),expected.variableKey+'\n',expected.variableKey+'/other','../private','RECOVERY_ENCRYPTED_PROOF_%2F']){
    f.requests.length=0;
    await assert.rejects(()=>recovery.verifyServiceIdentity(f.candidate,{...expected,variableKey},auth),{message:'restored-service-identity-mismatch'});
    assert.deepEqual(f.requests,[],'Malformed retained keys must never enter an API route.');
  }
  f.store.variables.get(expected.variableKey).value='changed-proof';
  await assert.rejects(()=>recovery.verifyServiceIdentity(f.candidate,expected,auth),{message:'restored-service-identity-mismatch'});
  assert.equal(f.candidate.mergeRequestRecoveryVerified,false);
});
test('capture failures identify the precise operation, revoke credentials and suppress upstream private errors',async()=>{
  const {failureReason}=require('./stage-diagnostics');
  for(const [route,label]of [['/projects/12','project'],['/projects/12/issues','issue'],['/projects/12/repository/commits','review-branch'],
    ['/projects/12/merge_requests','merge-request'],['/projects/12/merge_requests/3/discussions','review-discussion'],
    ['/projects/12/merge_requests/3/discussions/'+'e'.repeat(40)+'/notes','review-reply'],
    ['/projects/12/registry/repositories/14/tags/'+'a'.repeat(40),'registry-tag']]){
    const f=identityFixture(route);
    await assert.rejects(()=>recovery.recordIdentity(f.candidate),new RegExp('recovery-identity-'+label+'-failed'));
    assert.equal(failureReason('recovery-identity-'+label+'-failed'),'recovery-identity-'+label+'-failed');
    assert(f.requests.some(item=>item.route==='/personal_access_tokens/self'&&item.method==='DELETE'));
    assert(f.stages.some(item=>item.name==='recovery-identity-'+label&&item.status==='failed'));
    assert(!JSON.stringify(f.stages).includes('private-'));
  }
});
test('restored service identity includes review branch, MR metadata and both attributed discussion notes',async()=>{
  const f=identityFixture(),expected=await recovery.recordIdentity(f.candidate);
  f.requests.length=0;f.stages.length=0;
  await recovery.verifyServiceIdentity(f.candidate,expected);
  assert.equal(f.candidate.mergeRequestRecoveryVerified,true);
  assert(f.requests.some(item=>item.route==='/projects/12/repository/branches/'+expected.mergeRequest.review.sourceBranch));
  assert(f.stages.some(item=>item.name==='recovery-restored-merge-request'&&item.status==='passed'));
  assert.equal(f.requests.at(-1).route,'/personal_access_tokens/self');
  assert(!JSON.stringify(f.stages).includes(expected.nonce));
});
test('a caller-owned identity credential preserves all checks without minting or revoking it',async()=>{
  const f=identityFixture(),expected=await recovery.recordIdentity(f.candidate);
  f.requests.length=0;f.stages.length=0;
  f.candidate.rails=async()=>{throw Error('unexpected Rails startup');};
  const auth={token:'private-fixture-token',root_id:expected.rootId};
  await recovery.verifyServiceIdentity(f.candidate,expected,auth);
  assert.equal(f.candidate.mergeRequestRecoveryVerified,true);
  assert(f.requests.some(item=>item.route==='/projects/12/variables/'+expected.variableKey));
  assert(f.requests.some(item=>item.route==='/projects/12/registry/repositories/14/tags/'+f.sha));
  assert(f.stages.some(item=>item.name==='recovery-restored-merge-request'&&item.status==='passed'));
  assert(!f.requests.some(item=>item.route==='/personal_access_tokens/self'));
  f.state.discussion.notes[0].body='changed';
  await assert.rejects(()=>recovery.verifyServiceIdentity(f.candidate,expected,auth),/recovery-restored-merge-request-failed/);
  assert.equal(f.candidate.mergeRequestRecoveryVerified,false);
  assert(!f.requests.some(item=>item.route==='/personal_access_tokens/self'));
});
test('missing or changed MR state, source commit, author, timestamp and discussion fail recovery and revoke the credential',async()=>{
  const {failureReason}=require('./stage-diagnostics');
  assert.equal(failureReason('recovery-restored-merge-request-failed'),'recovery-restored-merge-request-failed');
  const changes=[
    f=>{f.state.review.state='closed';},
    f=>{f.state.review.source_branch='other-review';},
    f=>{f.state.review.target_branch='other-target';},
    f=>{f.state.review.sha='f'.repeat(40);},
    f=>{f.state.review.merge_commit_sha='f'.repeat(40);},
    f=>{f.state.review.author.id=2;},
    f=>{f.state.review.created_at='2026-01-02T00:00:00.000Z';},
    f=>{f.state.discussion.notes[0].body='changed review';},
    f=>{f.state.discussion.notes[1].author.id=2;},
    f=>{f.state.discussion.notes[1].created_at='2026-01-02T00:00:00.000Z';},
    f=>{f.state.discussion.notes[0].resolved=true;},
    f=>{f.state.discussion.notes.pop();}
  ];
  for(const change of changes){
    const f=identityFixture(),expected=await recovery.recordIdentity(f.candidate);
    change(f);f.requests.length=0;f.stages.length=0;
    await assert.rejects(()=>recovery.verifyServiceIdentity(f.candidate,expected),/recovery-restored-merge-request-failed/);
    assert.notEqual(f.candidate.mergeRequestRecoveryVerified,true);
    assert.equal(f.requests.at(-1).route,'/personal_access_tokens/self');
    assert(!JSON.stringify(f.stages).includes(expected.nonce));
  }
  const missing=identityFixture(),expected=await recovery.recordIdentity(missing.candidate);delete expected.mergeRequest;
  await assert.rejects(()=>recovery.verifyServiceIdentity(missing.candidate,expected),/recovery-restored-merge-request-failed/);
  assert.equal(missing.requests.at(-1).route,'/personal_access_tokens/self');
  const wrongBranch=identityFixture(),branchExpected=await recovery.recordIdentity(wrongBranch.candidate),api=wrongBranch.candidate.api;
  wrongBranch.candidate.api=(route,...args)=>route.endsWith('/repository/branches/'+branchExpected.mergeRequest.review.sourceBranch)?Promise.resolve({commit:{id:'f'.repeat(40)}}):api(route,...args);
  await assert.rejects(()=>recovery.verifyServiceIdentity(wrongBranch.candidate,branchExpected),/recovery-restored-merge-request-failed/);
  assert.notEqual(wrongBranch.candidate.mergeRequestRecoveryVerified,true);
  assert.equal(wrongBranch.requests.at(-1).route,'/personal_access_tokens/self');
});
test('tag-detail lookup refuses malformed project/repository/source identities without an API call',async()=>{
  const candidate={api:async()=>{throw Error('must not call API');}};
  for(const [project,repository,tag]of [[0,14,'a'.repeat(40)],[12,-1,'a'.repeat(40)],[12,14,'../other']]){
    await assert.rejects(()=>recovery.registryTag(candidate,project,repository,tag,'private-token'),/tag-identity-invalid/);
  }
});

function restoredConfigurationFixture(changes={}) {
  const {Candidate}=require('./disposable-candidate');
  let time=0;
  const stages=[],requests=[];
  const config=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8').slice(0,1184)+
    "export SEED_DIR='"+recovery.SEED+"'\nexport RECOVERY_RUNTIME_PROOF=\"literal=one=two \\$HOME\"\n";
  const input={expected:{certificateHash:'a'.repeat(64),accountIdentity:'test-account'}};
  const candidate={spec:{readinessMilliseconds:5000},secrets:{user:'restored-user',password:'restored-password'},
    results:stages,now:()=>time,deadline:10000,sleep:async value=>{time+=value;},checkpoint:()=>{},
    stage:Candidate.prototype.stage,wait:Candidate.prototype.wait};
  const dependencies={tlsProbe:async(_candidate,host,route,options)=>{
    requests.push({host,route,options});
    if(route==='/')return {status:200,body:'<html>Wizard ready</html>'};
    if(route==='/login'){
      assert.deepEqual(JSON.parse(options.body),{username:candidate.secrets.user,password:candidate.secrets.password});
      return {status:200,body:JSON.stringify({accessToken:'private-fixture-token'})};
    }
    assert.equal(options.headers.Authorization,'Bearer private-fixture-token');
    return {status:200,body:JSON.stringify({data:changes.config??config})};
  },node:async()=>JSON.stringify({certificate:input.expected.certificateHash,account:input.expected.accountIdentity,
    renewal:'webroot_path = '+recovery.BASE+'/ssl/acme-http01,\n',oldLivePresent:false,...changes.proof})};
  return {candidate,input,dependencies,requests,stages,config};
}
test('restored Wizard availability may precede Sync; authenticated readiness retries only startup failures',async()=>{
  const f=restoredConfigurationFixture(),probe=f.dependencies.tlsProbe;
  let login=0,fetch=0;
  f.dependencies.tlsProbe=async(...args)=>{
    if(args[2]==='/login'){
      login++;
      if(login===1)throw Error('private-upstream-transport-details');
      if(login===2)return {status:502,body:'private-proxy-response'};
      if(login===3)return {status:503,body:'private-proxy-response'};
    }
    if(args[2]==='/config/main'&&++fetch===1)return {status:504,body:'private-proxy-response'};
    return probe(...args);
  };
  await recovery.verifyConfiguration(f.candidate,f.input,f.dependencies);
  assert.equal(login,4);assert.equal(fetch,2);
  assert.deepEqual(f.stages.map(stage=>stage.name),['wizard-tls','sync-login','configuration-fetch','config-signature','seed-directory','runtime-extension','certificate-state','renewal-path'].map(name=>'recovery-restored-'+name));
  assert(f.stages.every(stage=>stage.status==='passed'));
  assert(!JSON.stringify(f.stages).includes('private-'));
});
test('reachable Sync rejects wrong credentials immediately instead of hiding them behind readiness retries',async()=>{
  for(const status of [400,401,403,404,500]){
    const f=restoredConfigurationFixture(),probe=f.dependencies.tlsProbe;let login=0;
    f.dependencies.tlsProbe=(...args)=>args[2]==='/login'?(login++,Promise.resolve({status,body:'private-response-with-secrets'})):probe(...args);
    await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),/recovery-restored-sync-login-failed/);
    assert.equal(login,1);assert.equal(f.stages.at(-1).reason,'recovery-restored-sync-login-failed');
    assert(!JSON.stringify(f.stages).includes('private-'));
  }
});
test('restored configuration failures have distinct safe checkpoints without leaking upstream data',async()=>{
  for(const [changes,checkpoint]of [
    [{config:'not-a-signed-configuration'},'config-signature'],
    [{config:restoredConfigurationFixture().config.replace(recovery.SEED,'/wrong-seed')},'seed-directory'],
    [{config:restoredConfigurationFixture().config.replace('RECOVERY_RUNTIME_PROOF','WRONG_RUNTIME_PROOF')},'runtime-extension'],
    [{config:restoredConfigurationFixture().config.replace('literal=one=two','wrong=one=two')},'runtime-extension'],
    [{proof:{certificate:'b'.repeat(64)}},'certificate-state'],
    [{proof:{renewal:'private-old-path /candidate-data/platform'}},'renewal-path']
  ]){
    const f=restoredConfigurationFixture(changes);
    await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),new RegExp('recovery-restored-'+checkpoint+'-failed'));
    assert.equal(f.stages.at(-1).name,'recovery-restored-'+checkpoint);
    assert(!JSON.stringify(f.stages).includes('private-old-path'));
  }
});
test('restored TLS readiness retains explicit global budget and stage timeout reasons',async()=>{
  for(const reason of ['canceled-or-overall-timeout','candidate-overall-timeout','candidate-cleanup-timeout','readiness-timeout']){
    const f=restoredConfigurationFixture();f.candidate.wait=async()=>{throw Error(reason);};
    await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),{message:reason});
    assert.equal(f.stages.at(-1).reason,reason);assert.equal(f.stages.at(-1).name,'recovery-restored-wizard-tls');
  }
});

test('restored path and runtime proofs compare shell values rather than the export quoting style',async()=>{
  const initial=restoredConfigurationFixture();
  const config=initial.config.replace("SEED_DIR='"+recovery.SEED+"'",'SEED_DIR="'+recovery.SEED+'"');
  const f=restoredConfigurationFixture({config});
  await recovery.verifyConfiguration(f.candidate,f.input,f.dependencies);
  assert(f.stages.every(stage=>stage.status==='passed'));
});
test('restored configuration must retain the exact exported alias before routing acceptance',async()=>{
  for(const value of [recovery.WIZARD_ALIAS,undefined,'other.candidate.test']){
    const initial=restoredConfigurationFixture();
    const f=restoredConfigurationFixture({config:initial.config+(value===undefined?'':"export WIZARD_ALIASES='"+value+"'\n")});
    f.input.expected.wizardAliases=recovery.WIZARD_ALIAS;
    if(value===recovery.WIZARD_ALIAS){
      await recovery.verifyConfiguration(f.candidate,f.input,f.dependencies);
      assert(f.stages.some(stage=>stage.name==='recovery-restored-alias-configuration'&&stage.status==='passed'));
    }else{
      await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),/recovery-restored-alias-configuration-failed/);
      assert.equal(f.stages.at(-1).reason,'recovery-restored-alias-configuration-failed');
    }
  }
});
test('persistent Sync startup failure remains bounded by readiness and shared cancellation',async()=>{
  const f=restoredConfigurationFixture(),probe=f.dependencies.tlsProbe;let count=0;
  f.dependencies.tlsProbe=(...args)=>args[2]==='/login'?(count++,Promise.resolve({status:502})):probe(...args);
  await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),{message:'readiness-timeout'});
  assert.equal(count,5);assert.equal(f.stages.at(-1).name,'recovery-restored-sync-login');
  const canceled=restoredConfigurationFixture();canceled.candidate.canceled=true;
  await assert.rejects(()=>recovery.verifyConfiguration(canceled.candidate,canceled.input,canceled.dependencies),{message:'canceled-or-overall-timeout'});
  assert.equal(canceled.requests.length,0);
});
test('restored configuration Fetch rejects missing or invalid application data at its own checkpoint',async()=>{
  for(const response of [{status:404,body:'private-missing-config-response'},{status:200,body:'private-malformed-json'},{status:200,body:JSON.stringify({data:null})}]){
    const f=restoredConfigurationFixture(),probe=f.dependencies.tlsProbe;let fetch=0;
    f.dependencies.tlsProbe=(...args)=>args[2]==='/config/main'?(fetch++,Promise.resolve(response)):probe(...args);
    await assert.rejects(()=>recovery.verifyConfiguration(f.candidate,f.input,f.dependencies),{message:'recovery-restored-configuration-fetch-failed'});
    assert.equal(fetch,1);assert.equal(f.stages.at(-1).name,'recovery-restored-configuration-fetch');
    assert(!JSON.stringify(f.stages).includes('private-'));
  }
});

function coldSeedFixture(t,failure){
  const input=fixture(t),events=[],stages=[];
  const id='a'.repeat(32),generation='completed-fixture',route='/backup/'+id;
  const manifest='snapshots/'+generation+'/manifest.json',manifestSha256='b'.repeat(64);
  const status={id,format:'system-coordinated-backup-v1',state:'ready',phase:'awaiting-download',
    startedAt:'2026-09-30T23:58:00Z',
    completedAt:'2026-10-01T00:00:00Z',helperCompletedAt:'2026-10-01T00:01:00Z',
    configuration:{status:'ready',sha256:input.configHash},
    seed:{status:'completed',generation,manifest,manifestSha256,location:recovery.SEED+'/snapshots/'+generation,
      completedAt:'2026-09-30T23:59:00Z',gitlabImage:'candidate-gitlab:under-test',gitlabImageId:'sha256:'+'e'.repeat(64)}};
  const working={id,format:status.format,state:'working'};
  const record=step=>{
    events.push(step);
    if(step===failure?.step)throw Object.assign(Error(failure.message||'private-upstream-error'),failure.metadata);
  };
  const candidate={daemon:'owned-daemon',deadline:200000,results:stages,evidence:{},now:()=>0,checkpoint:()=>{},
    secrets:{user:'oracle-user',password:'private-oracle-password'},stage:require('./disposable-candidate').Candidate.prototype.stage,
    wait:async(check,budget)=>{
      assert.equal(budget,200000);
      assert.equal(await check(),false);
      assert.equal(await check(),true);
    },
    inner:async(args,options)=>{
      if(args.includes('runner-stop')){record('runner-stop');return '';}
      if(args.includes('--format=pax')){record('archive');assert(args.includes('--xattrs'));assert.equal(options.outputFile,input.seedArchive);return '';}
      if(args[0]==='run'){record('manifest-current');return '/seed/snapshots/'+generation;}
      assert.deepEqual(args,['exec','system_bootstrapper_1','cat','/tmp/recovery-coordinated.zip']);
      assert.equal(options.outputFile,input.configArchive);
      record('zip-transfer');
    },
    call:async(args,options)=>{
      assert.deepEqual(args.slice(0,2),['exec','owned-daemon']);
      if(args[2]==='ls'){record('snapshot-count');return generation;}
      if(args[2]==='sha256sum'){record('manifest-checksum');return manifestSha256+'  '+recovery.SEED+'/'+manifest;}
      record('archive');assert.equal(options.outputFile,input.seedArchive);
    }};
  let reads=0;
  const dependencies={tlsProbe:async(_candidate,host,request,options,connection)=>{
    assert.equal(host,'sync.candidate.test');
    if(request==='/login'){
      record('login');
      return {status:200,body:JSON.stringify({accessToken:'private-fixture-token'})};
    }
    assert.equal(options.headers.Authorization,'Bearer private-fixture-token');
    if(request==='/command/backup'){
      assert.equal(options.method,'POST');assert.equal(connection.disconnectBackup,true);
      record('observer-disconnect');
      return {status:202,disconnected:true,working};
    }
    assert.equal(options.method,undefined);
    if(request===route){
      record('harvest');
      return {status:200,body:JSON.stringify(reads++===0?working:status)};
    }
    assert.equal(request,route+'/download');assert.equal(connection.backupOutput,'/tmp/recovery-coordinated.zip');
    record('download');
    return {status:200,sha256:input.configHash};
  },node:async(_candidate,_action,details)=>{
    record('durable-status-and-pair');
    assert.deepEqual(details,{status,filename:'/tmp/recovery-coordinated.zip'});
    const {parseBackupPair,seedIdentity}=require('../../apps/bootstrapper/dist/modules/storage/backupPair');
    return JSON.stringify(parseBackupPair({format:'system-backup-pair-export-v1',operation:id,
      startedAt:status.startedAt,completedAt:status.completedAt,seed:seedIdentity(status.seed),
      configuration:{filename:'bootstrapper.zip',sha256:status.configuration.sha256}}));
  }};
  return {input,candidate,events,stages,dependencies,status,working};
}
test('cold Seed capture submits one authenticated backup, reconnects by journal ID and verifies the pair before archiving',async t=>{
  const f=coldSeedFixture(t);await recovery.captureSeed(f.candidate,f.input,{},f.dependencies);
  assert.deepEqual(f.events,['runner-stop','login','observer-disconnect','harvest','harvest','manifest-current',
    'snapshot-count','manifest-checksum','download','durable-status-and-pair','zip-transfer','archive']);
  assert.deepEqual(f.stages.map(stage=>stage.name),['runner-stop','observer-disconnect','harvest','manifest-current','pair','archive'].map(name=>'recovery-seed-'+name));
  assert(f.stages.every(stage=>stage.status==='passed'));
  assert.equal(f.input.configHash,recovery.hashFile(f.input.configArchive));assert.equal(f.input.seedHash,recovery.hashFile(f.input.seedArchive));
  assert.deepEqual(f.candidate.evidence,{backupObserverDisconnectVerified:true});
  assert(!JSON.stringify([f.stages,f.candidate.evidence]).includes('private-'));
});

test('the serialized Seed pair proof compares the durable record through the real HTTP projection',async t=>{
  const {Candidate,recover}=require('./disposable-candidate');
  const dist=path.resolve(__dirname,'../../apps/bootstrapper/dist');
  const records=require(path.join(dist,'modules/storage/backupRecord'));
  const {seedIdentity}=require(path.join(dist,'modules/storage/backupPair'));
  const {backupWorkflowStatus}=require(path.join(dist,'api/operations/coordinatedBackupWorkflow'));
  const {readyFixture,pairedZip}=require('./coordinated-backup-fixture');
  const bin=fs.mkdtempSync(path.join(os.tmpdir(),'seed-pair-exec-'));
  const previous={...process.env};
  const secret='private-seed-pair-diagnostic';
  t.after(()=>{process.env=previous;fs.rmSync(bin,{recursive:true,force:true});});
  fs.writeFileSync(path.join(bin,'docker'),'#!'+process.execPath+'\n'+`
const {spawnSync}=require('node:child_process'), fs=require('node:fs');
if(process.env.SEED_PAIR_FAULT==='other-exit'){
  process.stderr.write('Seed pair fixture failure zip-validation\\n'+${JSON.stringify(secret)});
  process.exit(7);
}
const child=spawnSync(process.execPath,['-e',process.argv.at(-1)],{input:fs.readFileSync(0),encoding:'utf8'});
process.stdout.write(child.stdout||'');process.stderr.write(child.stderr||'');
process.exitCode=child.status;
`,{mode:0o700});
  process.env.PATH=bin+path.delimiter+previous.PATH;
  const digest='sha256:'+'e'.repeat(64);
  const execute=new Candidate({daemonImage:'docker:dind@'+digest,
    example:fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8'),
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id:digest,archive:path.join(bin,role)}]))}).exec;
  for(const [fault,reason,exitCode]of [
    ['success',undefined],
    ['status','status-projection-failed',1],
    ['zip','zip-validation-failed',1],
    ['association','zip-association-failed',1],
    ['descriptor','descriptor-read-failed',1],
    ['other-exit','descriptor-unrecognized-exit',7]
  ]){
    const f=coldSeedFixture(t);
    const state=path.join(f.input.directory,'state');
    fs.mkdirSync(state,{mode:0o700});
    const ready=readyFixture(f.status.id,{generation:f.status.seed.generation,manifestSha256:f.status.seed.manifestSha256});
    const persisted={...ready.status,helperCompletedAt:'2026-01-01T00:01:00.000Z',
      seed:{...ready.status.seed,location:f.status.seed.location}};
    const journal=records.operationDirectory(state,f.status.id,true);
    records.writeStatus(journal,persisted);
    fs.writeFileSync(path.join(journal,'bootstrapper.zip'),ready.bytes,{mode:0o600});
    fs.writeFileSync(f.input.configArchive,ready.bytes);
    f.input.configHash=recovery.hashFile(f.input.configArchive);
    const old=process.env.SYSTEM_CONFIG_DIR;
    process.env.SYSTEM_CONFIG_DIR=state;
    try{
      Object.assign(f.status,JSON.parse(JSON.stringify(backupWorkflowStatus(f.status.id))));
    }finally{
      if(old===undefined)delete process.env.SYSTEM_CONFIG_DIR;else process.env.SYSTEM_CONFIG_DIR=old;
    }
    assert(!Object.hasOwn(persisted,'elapsedMs'));
    assert.equal(f.status.elapsedMs,60000);
    assert.equal(f.status.state,'ready');
    if(fault==='status')records.writeStatus(journal,{...persisted,seed:{...persisted.seed,gitlabImageId:'sha256:'+'f'.repeat(64)}});
    if(fault==='zip')fs.writeFileSync(f.input.configArchive,secret);
    if(fault==='association')fs.writeFileSync(f.input.configArchive,pairedZip({...ready.association,operation:'f'.repeat(32)},ready.environment));
    if(fault==='descriptor')fs.writeFileSync(path.join(journal,'bootstrapper.zip'),secret);
    process.env.SEED_PAIR_FAULT=fault;
    delete f.dependencies.node;
    const original=f.candidate.inner;
    f.candidate.inner=async(args,options)=>{
      if(!args.includes('-e'))return original(args,options);
      const program=args.at(-1).replaceAll("'/state'",JSON.stringify(state)).replaceAll('/system/dist',dist);
      const input={...JSON.parse(options.input),filename:f.input.configArchive};
      return execute([...args.slice(0,-1),program],{...options,input:JSON.stringify(input),timeout:5000});
    };
    const capture=()=>recovery.captureSeed(f.candidate,f.input,{},f.dependencies);
    if(reason){
      const message='recovery-seed-pair-'+reason;
      await assert.rejects(capture(),error=>{
        assert.deepEqual([error.message,error.exitCode],[message,exitCode]);
        assert(!String(error.stack).includes(secret));
        return true;
      });
      assert(!f.events.includes('zip-transfer')&&!f.events.includes('archive'));
      const receipt=recover({runId:'a'.repeat(24),resources:[],results:f.stages});
      assert.deepEqual(receipt.results.at(-1),{name:'recovery-seed-pair',status:'failed',milliseconds:0,reason:message,exitCode});
      assert(!JSON.stringify(receipt.results).includes(secret));
    }else{
      await capture();
      assert.equal(f.input.pairDescriptor.operation,f.status.id);
      assert.equal(f.input.pairDescriptor.configuration.sha256,f.input.configHash);
      assert.deepEqual(f.input.pairDescriptor.seed,seedIdentity(persisted.seed));
    }
  }
});

test('the fresh readonly manifest helper preserves the harvested image check without inheriting controller environment',async t=>{
  const f=coldSeedFixture(t),seed=path.join(f.input.directory,'seed'),snapshot=path.join(seed,'snapshots',f.status.seed.generation);
  for(const directory of ['srv','ssl','letsencrypt'])fs.mkdirSync(path.join(snapshot,directory),{recursive:true});
  const manifest=require('../../apps/bootstrapper/dist/modules/storage/manifest').create(snapshot);
  manifest.gitlabImage='candidate-gitlab:under-test';
  fs.writeFileSync(path.join(snapshot,'manifest.json'),JSON.stringify(manifest));
  fs.symlinkSync('snapshots/'+f.status.seed.generation,path.join(seed,'current'));
  const env={...process.env};delete env.GITLAB_IMAGE;
  const execute=environment=>require('child_process').spawnSync(process.execPath,
    [path.join(__dirname,'../../apps/bootstrapper/dist/modules/storage/manifestEntry.js'),'current',seed],{env:environment,encoding:'utf8'});
  assert.notEqual(execute(env).status,0,'a fresh helper really refuses an undeclared harvested image');
  const inner=f.candidate.inner;
  f.candidate.inner=async(args,options)=>{
    if(!args.includes('/system/dist/modules/storage/manifestEntry.js'))return inner(args,options);
    for(let index=0;index<args.length-1;index++)if(args[index]==='--env'){
      const match=/^([A-Z_]+)=(.*)$/.exec(args[++index]);if(match)env[match[1]]=match[2];
    }
    const actual=execute(env);
    assert.equal(actual.status,0,'the command must pass its expected image to the unchanged real verifier');
    assert.equal(env.GITLAB_IMAGE,manifest.gitlabImage);
    return actual.stdout.trim().replace(seed,'/seed');
  };
  await recovery.captureSeed(f.candidate,f.input,{},f.dependencies);
});
test('cold Seed failures identify each command and do not attempt later operations',async t=>{
  const order=['runner-stop','login','observer-disconnect','harvest','harvest','manifest-current',
    'snapshot-count','manifest-checksum','download','durable-status-and-pair','zip-transfer','archive'];
  const pairOperations={'snapshot-count':'snapshot-inventory','manifest-checksum':'manifest-identity',
    download:'download','durable-status-and-pair':'descriptor','zip-transfer':'archive-transfer'};
  for(const [step,stage]of [['runner-stop','runner-stop'],['observer-disconnect','observer-disconnect'],['harvest','harvest'],
    ['manifest-current','manifest-current'],...Object.keys(pairOperations).map(step=>[step,'pair']),['archive','archive']]){
    const f=coldSeedFixture(t,{step,metadata:{exitCode:23,systemCode:'ETIMEDOUT'}});
    const reason=stage==='pair'?'recovery-seed-pair-'+pairOperations[step]+'-transport-failed':'recovery-seed-'+stage+'-failed';
    const exitCode=stage==='pair'?undefined:23;
    await assert.rejects(()=>recovery.captureSeed(f.candidate,f.input,{},f.dependencies),error=>{
      assert.equal(error.message,reason);assert.equal(error.exitCode,exitCode);assert.equal(error.systemCode,'ETIMEDOUT');return true;
    });
    assert.deepEqual(f.events,order.slice(0,order.indexOf(step)+1));
    assert.equal(f.stages.at(-1).exitCode,exitCode);assert.equal(f.stages.at(-1).systemCode,'ETIMEDOUT');
    assert(!JSON.stringify(f.stages).includes('private-upstream-error'));
    assert.deepEqual(f.candidate.evidence,{});
  }
});
test('cold Seed evidence requires an in-progress disconnect, the same completed operation, one snapshot and a matching ZIP',async t=>{
  const changeDescriptor=(f,change)=>{
    const node=f.dependencies.node;
    f.dependencies.node=async(...args)=>{
      const pair=JSON.parse(await node(...args));
      change(pair);
      return JSON.stringify(pair);
    };
  };
  for(const [stage,inject]of [
    ['observer-disconnect',f=>{f.working.state='ready';}],
    ['harvest',f=>{f.status.id='f'.repeat(32);}],
    ['harvest',f=>{delete f.status.helperCompletedAt;}],
    ['pair-snapshot-inventory-proof-invalid',f=>{const call=f.candidate.call;f.candidate.call=(args,options)=>args[2]==='ls'?'completed-fixture\nother-generation':call(args,options);}],
    ['pair-manifest-identity-proof-invalid',f=>{f.status.seed.manifestSha256='c'.repeat(64);}],
    ['pair-download-proof-invalid',f=>{f.status.configuration.sha256='d'.repeat(64);}],
    ['pair-descriptor-proof-invalid',f=>changeDescriptor(f,pair=>{pair.configuration.sha256='d'.repeat(64);})],
    ['pair-descriptor-proof-invalid',f=>changeDescriptor(f,pair=>{pair.seed.gitlabImageId='sha256:'+'f'.repeat(64);})],
    ['pair-archive-digest-proof-invalid',f=>{const inner=f.candidate.inner;f.candidate.inner=async(args,options)=>{
      const output=await inner(args,options);
      if(options?.outputFile===f.input.configArchive)fs.appendFileSync(f.input.configArchive,'fixture-drift');
      return output;
    };}],
  ]){
    const f=coldSeedFixture(t);inject(f);
    const reason='recovery-seed-'+stage+(stage.startsWith('pair-')?'':'-failed');
    await assert.rejects(()=>recovery.captureSeed(f.candidate,f.input,{},f.dependencies),{message:reason});
    assert.equal(f.events.filter(event=>event==='observer-disconnect').length,1);
    assert(!f.events.includes('archive'));
    assert.deepEqual(f.candidate.evidence,{});
  }
});
test('fixed Harvest failure codes identify internal phases without exposing arbitrary output',async t=>{
  const {failureReason}=require('./stage-diagnostics');
  const script=['copy.ts','retention.ts'].map(file=>fs.readFileSync(path.join(__dirname,'../../apps/bootstrapper/src/modules/storage',file),'utf8')).join('\n');
  for(const [line,code]of Object.entries(recovery.HARVEST_FAILURE_CODES)){
    assert.equal(failureReason(code),code);
    if(line.startsWith('Harvest phase failed: '))assert(script.includes("phase = '"+line.slice('Harvest phase failed: '.length,-1)+"'"));
    // Historical shell messages remain accepted for older saved diagnostics.
    else if(!line.includes(' ')&&line!=='storage-operation-busy')assert(script.includes(line));
    const f=coldSeedFixture(t);
    f.status.state='failed';f.status.error=line;
    await assert.rejects(()=>recovery.captureSeed(f.candidate,f.input,{},f.dependencies),{message:code});
    assert.equal(f.stages.at(-1).reason,code);
    assert.deepEqual(f.events,['runner-stop','login','observer-disconnect','harvest','harvest']);
  }
});

test('shared candidate registry recovery accepts exact candidate and forbids cached aliases or invented jobs',()=>{
  const {images}=privateFixture(),sourceRevision='f'.repeat(40);
  const spec={images,sourceRevision};
  const value={kind:'shared-candidate-registry-v2',projectId:12,projectPath:'root/wizard',registryHost:'registry.candidate.test:5050',sourceCommit:sourceRevision,imageId:images.wizard.id,imageDigest:'sha256:'+'d'.repeat(64)};
  value.imageRef=value.registryHost+'/'+value.projectPath+'/successor-wizard@'+value.imageDigest;
  assert.equal(recovery.privateWizardDescriptor(value,spec),value);
  for(const change of [{jobId:31},{pipelineId:21},{sourceCommit:'a'.repeat(40)},{imageId:images.candidate.id},{projectPath:'root/../wizard'}])assert.throws(()=>recovery.privateWizardDescriptor({...value,...change},spec),/descriptor-invalid/);
  assert.throws(()=>recovery.privateWizardDescriptor(value,{...spec,supportImages:{helper:{id:value.imageId}}}),/descriptor-invalid/);
});
function runnerFixture(t){
  const platform=fs.mkdtempSync(path.join(os.tmpdir(),'runner-identity-'));t.after(()=>fs.rmSync(platform,{recursive:true,force:true}));
  const root=path.join(platform,'runners/runner/1/config');fs.mkdirSync(root,{recursive:true});
  const token='glrt-private-fixture',manager='s_native',calls=[],stages=[];
  const config=(id=56,credential=token)=>fs.writeFileSync(path.join(root,'config.toml'),
    'concurrent = 1\n[[runners]]\n name = "runner-docker-1"\n executor = "docker"\n id = '+id+'\n token = "'+credential+'"\n'+
    ' url = "https://gitlab.candidate.test"\n clone_url = "https://gitlab.candidate.test"\n [runners.docker]\n'+
    '    image = "alpine:3.23"\n    helper_image = "candidate-helper:under-test"\n    volumes = ["/var/run/docker.sock:/var/run/docker.sock"]\n');
  const system=value=>fs.writeFileSync(path.join(root,'.runner_system_id'),value);
  config();system(manager+'\n');
  const container={Image:'sha256:'+'b'.repeat(64),State:{Running:true}};
  const candidate={spec:{recoveryAcceptance:true,supportImages:{helper:{}},restore:{base:platform,expected:{projectId:12,registryPipelineId:34}}},evidence:{},url:'https://candidate.test',
    prepareRunnerTransport:require('./disposable-candidate').Candidate.prototype.prepareRunnerTransport,sleep:async milliseconds=>assert.equal(milliseconds,4000),
    stage:async(name,action)=>{stages.push(name);return action();},wait:async action=>assert.equal(await action(),true),request:async()=>({status:200}),
    inner:async(args,options)=>{calls.push(args);if(args[0]==='inspect')return JSON.stringify([container]);
      if(args.includes('-e'))return require('node:child_process').execFileSync(process.execPath,['-e',args[4],...args.slice(5)],{encoding:'utf8',stdio:'pipe'});
      if(args.includes('cat')&&args.includes('/etc/gitlab-runner/config.toml'))return fs.readFileSync(path.join(root,'config.toml'),'utf8');
      if(args.some(arg=>arg.includes('config.toml.guided-tmp')))fs.writeFileSync(path.join(root,'config.toml'),options.input);
      return '';},
    rails:async()=>{throw Error('Fresh registration must not run on restored path');},api:async()=>{throw Error('Generic new project pipelines must not run on restored path');}};
  return {root,token,manager,candidate,container,calls,stages,config,system};
}
test('fresh restored platform accepts changed or matching manager IDs while retaining runner registration and current-host identity',async t=>{
  const {Candidate}=require('./disposable-candidate');
  for(const changed of [false,true])await t.test(String(changed),async t=>{
    const f=runnerFixture(t),current=await recovery.runnerIdentity(f.candidate);
    f.candidate.restoredRunnerIdentity=current;
    f.candidate.spec.restore.expected.runnerIdentity={...current,manager:changed?'c'.repeat(64):current.manager};
    await Candidate.prototype.platform.call(f.candidate);
    assert.deepEqual(f.stages,['gitlab-and-runner-ready','recovery-retained-runner-identity']);
    assert(f.calls.some(args=>args.includes('http://127.0.0.1/-/readiness')));
    assert(f.calls.some(args=>args.includes('gitlab-runner')&&args.includes('verify')));
    assert.deepEqual(f.candidate.evidence,{projectId:12,pipelineId:34});
    const transport=fs.readFileSync(path.join(f.root,'config.toml'),'utf8');
    assert(transport.includes('allowed_pull_policies = ["never", "if-not-present"]'));
    assert(transport.includes('helper_image = "candidate-helper:under-test"'));
    assert(transport.includes('clone_url = "https://gitlab.candidate.test"'));
    await f.candidate.prepareRunnerTransport();assert.equal(fs.readFileSync(path.join(f.root,'config.toml'),'utf8'),transport);
    assert.deepEqual(await recovery.runnerIdentity(f.candidate),current);
    assert(!JSON.stringify(current).includes(f.token));assert(!JSON.stringify(current).includes(f.manager));
    f.system(f.manager);assert.deepEqual(await recovery.runnerIdentity(f.candidate),current,'file newline does not change canonical manager fingerprint');
  });
});
test('restored runner probe rejects changed registration, credential, image and same-host manager with fixed diagnostics',async t=>{
  const {Candidate}=require('./disposable-candidate'),{failureReason}=require('./stage-diagnostics');
  const cases=[
    [f=>f.config(57),'recovery-runner-id-changed'],
    [f=>f.config(56,'glrt-other-private-fixture'),'recovery-runner-credential-changed'],
    [f=>{f.container.Image='sha256:'+'d'.repeat(64);},'recovery-runner-image-changed'],
    [f=>f.system('r_restarted'),'recovery-runner-manager-changed'],
    [f=>f.system('private malformed manager'),'recovery-runner-manager-invalid'],
    [f=>f.config('not-numeric'),'recovery-runner-id-invalid'],
    [f=>f.config(56,'private invalid credential'),'recovery-runner-credential-invalid'],
    [f=>fs.rmSync(path.join(f.root,'config.toml')),'recovery-runner-config-unavailable'],
    [f=>{f.container.State.Running=false;},'recovery-runner-container-invalid'],
    [f=>{delete f.candidate.spec.restore.expected.runnerIdentity;},'recovery-runner-identity-required'],
    [f=>{delete f.candidate.restoredRunnerIdentity;},'recovery-runner-identity-required'],
  ];
  for(const [index,[change,code]]of cases.entries())await t.test(String(index),async t=>{
    const f=runnerFixture(t),current=await recovery.runnerIdentity(f.candidate);
    f.candidate.restoredRunnerIdentity=current;f.candidate.spec.restore.expected.runnerIdentity={...current,manager:'e'.repeat(64)};
    change(f);await assert.rejects(()=>Candidate.prototype.platform.call(f.candidate),{message:code});
    assert.equal(failureReason(code),code);assert.deepEqual(f.candidate.evidence,{});
  });
});
test('existing recovery phase jobs prove the current manager and commit changed CI after cold rollback',async t=>{
  const cases=[
    [{},undefined,'renewed'],
    [{},undefined,'unrenewed'],
    [{},undefined,'synthetic'],
    [{runner_manager:{system_id:'s_oldmanager'}},'recovery-runner-job-manager-mismatch'],
    [{runner_manager:{system_id:'private invalid manager'}},'recovery-runner-job-manager-mismatch'],
    [{runner_manager:null},'recovery-runner-job-manager-mismatch'],
    [{runner:{id:57}},'restored-registry-job-not-successful'],
  ];
  for(const [index,[change,code,tls]]of cases.entries())await t.test(tls||String(index),async t=>{
    const f=runnerFixture(t),current=await recovery.runnerIdentity(f.candidate),requests=[];
    f.candidate.restoredRunnerIdentity=current;f.candidate.evidence={projectId:12,pipelineId:34};
    const expected={...f.candidate.spec.restore.expected,runnerIdentity:{...current,manager:'c'.repeat(64)},branch:'main',imageCommit:'e'.repeat(40)};
    let minted=0,content='original build CI',commit='f'.repeat(40);const writes=[];
    f.candidate.rails=async()=>{minted++;return {token:'private-api-fixture',root_id:1};};
    f.candidate.api=async(route,_token,method='GET',body)=>{
      requests.push({route,method});
      if(method==='DELETE')return {};
      if(method==='PUT'){
        assert.notEqual(body.content,content,'GitLab rejects unchanged file commits');
        content=body.content;writes.push(content);commit=String(writes.length).padStart(40,'0');return {};
      }
      if(route.includes('/repository/files/'))return {last_commit_id:commit};
      if(route.endsWith('/pipelines'))return [{id:34+writes.length,status:'success',sha:commit}];
      if(route.endsWith('/pipelines/'+(34+writes.length)+'/jobs'))return [{id:44+writes.length,name:'restored-registry-blob',status:'success',runner:{id:56},runner_manager:{system_id:f.manager},...change}];
      throw Error('unexpected API request');
    };
    const run=()=>recovery.verifyRegistryBlob(f.candidate,{expected});
    if(code){await assert.rejects(run,{message:code});assert.equal(f.candidate.evidence.recovery,undefined);assert.equal(require('./stage-diagnostics').failureReason(code),code);}
    else {
      const synthetic=tls==='synthetic',renewed=tls==='renewed';
      await recovery.verifyRegistryBlob(f.candidate,{expected:synthetic?expected:{...expected,acme:{verified:true}}});
      assert.equal(f.candidate.evidence.recovery.jobId,45);assert.equal(f.candidate.evidence.recovery.pipelineId,35);
      assert.equal(f.candidate.evidence.recovery.syntheticTlsVerified,synthetic);
      assert.equal(f.candidate.evidence.recovery.acmeRenewalVerified,false);
      // Renewal records these facts before the migration and rollback jobs.
      if(renewed){
        f.candidate.acmeRenewalVerified=true;
        f.candidate.evidence.recovery.acmeRenewalVerified=true;
      }
      await recovery.verifyRegistryBlob(f.candidate,{expected,phase:'upgraded'});
      assert.equal(f.candidate.evidence.recovery.jobId,46);assert.equal(f.candidate.evidence.recovery.pipelineId,36);
      assert.equal(f.candidate.evidence.recovery.syntheticTlsVerified,synthetic);
      assert.equal(f.candidate.evidence.recovery.acmeRenewalVerified,renewed);
      content=writes[0]; // The database checkpoint restores the earlier CI file.
      await recovery.verifyRegistryBlob(f.candidate,{expected,phase:'rollback'});
      assert.equal(f.candidate.evidence.recovery.syntheticTlsVerified,synthetic);
      assert.equal(f.candidate.evidence.recovery.acmeRenewalVerified,renewed);
      assert.deepEqual(writes.map(value=>value.split('\n')[0]),['# Recovery Registry proof: restored','# Recovery Registry proof: upgraded','# Recovery Registry proof: rollback']);
      for(const value of writes)assert(value.includes('$CI_REGISTRY_IMAGE/probe:'+expected.imageCommit));
      assert.equal(f.candidate.evidence.recovery.jobId,47);assert.equal(f.candidate.evidence.recovery.pipelineId,37);
      assert.equal(f.candidate.evidence.pipelineId,34);assert.equal(f.candidate.evidence.projectId,12);
    }
    const probes=code?1:3;
    assert.equal(minted,probes);assert.equal(requests.filter(row=>row.method==='PUT').length,probes);assert.equal(requests.filter(row=>row.method==='DELETE').length,probes);
    assert(!requests.some(row=>row.method==='POST'));assert.equal(requests.filter(row=>row.route.endsWith('/jobs')).length,probes);
    assert(!JSON.stringify(f.candidate.evidence).includes('private-'));
  });
});

test('fresh restored guided manager reapplies test CA transport without changing native identity',async t=>{
  const f=runnerFixture(t),current=await recovery.runnerIdentity(f.candidate);
  f.candidate.id='a'.repeat(24);
  Object.assign(f.candidate.spec,{fullAcceptance:true,guidedPreviewAcceptance:true,sourceLayout:'system-monorepo-v1',
    sourceRevision:'e'.repeat(40),sourceTree:'d'.repeat(40),wizardSourceTree:'c'.repeat(40),
    images:{candidate:{id:'sha256:'+'1'.repeat(64)},wizard:{id:'sha256:'+'2'.repeat(64)}},
    guidedPreviewSettings:{version:2,namespace:'root',wizard:{mode:'existing',project:'wizard',origin:''},
      review:{enabled:false,host:'',ssl:'',sslKey:''},beta:{enabled:true,host:'beta.candidate.test',ssl:'/ssl/live/recovery-fixture/fullchain.pem',sslKey:'/ssl/live/recovery-fixture/privkey.pem'}}});
  f.candidate.restoredRunnerIdentity=current;f.candidate.spec.restore.expected.runnerIdentity=current;
  await require('./disposable-candidate').Candidate.prototype.platform.call(f.candidate);
  const content=fs.readFileSync(path.join(f.root,'config.toml'),'utf8');
  assert(content.includes('/run/system-bootstrapper/guided-preview-ca.pem:/etc/system-bootstrapper/guided-preview-ca.pem:ro'));
  for(const name of ['SSL_CERT_FILE','GIT_SSL_CAINFO','CURL_CA_BUNDLE','NODE_EXTRA_CA_CERTS','REQUESTS_CA_BUNDLE'])assert(content.includes(name+'=/etc/system-bootstrapper/guided-preview-ca.pem'));
  assert(content.includes('allowed_pull_policies = ["never", "if-not-present"]'));
  assert(!content.includes('SSL_NO_VERIFY'));assert.deepEqual(await recovery.runnerIdentity(f.candidate),current);
});

test('restored registry failures retain bounded child diagnostics through report and recovery serialization',async t=>{
  for(const unavailable of [false,true])await t.test(String(unavailable),async t=>{
    const f=runnerFixture(t),requests=[],{Candidate,recover}=require('./disposable-candidate');
    f.candidate.id='a'.repeat(24);f.candidate.resources=[];f.candidate.results=[];f.candidate.evidence={projectId:12,pipelineId:34};
    f.candidate.restoredRunnerIdentity=await recovery.runnerIdentity(f.candidate);
    const expected={...f.candidate.spec.restore.expected,runnerIdentity:f.candidate.restoredRunnerIdentity,branch:'main',imageCommit:'e'.repeat(40)};
    f.candidate.rails=async()=>({token:'private-api-fixture',root_id:1});
    f.candidate.api=async(route,_token,method='GET')=>{
      requests.push({route,method});
      if(method==='DELETE'||method==='PUT')return {};
      if(route.includes('/repository/files/'))return {last_commit_id:'f'.repeat(40)};
      if(route.endsWith('/pipelines'))return [{id:35,status:'failed',sha:'f'.repeat(40)}];
      if(route.endsWith('/pipelines/35/jobs'))return [
        {id:45,name:'restored-registry-blob',status:'failed',runner:{id:56},failure_reason:'runner_configuration_error',duration:3,queued_duration:1},
        {id:46,name:'restored-registry-blob',status:'skipped',failure_reason:'private-secret-reason'},
        {id:47,name:'private-secret-job',status:'failed'}];
      if(route.endsWith('/jobs/45/trace')){
        if(unavailable)throw Error('private-secret-transport');
        return 'private-secret-token\nERROR: Job failed (system failure): the configured PullPolicies ([never]) are not allowed by AllowedPullPolicies ([always])';
      }
      throw Error('unexpected API request');
    };
    await assert.rejects(()=>recovery.verifyRegistryBlob(f.candidate,{expected}),{message:'restored-registry-ci-failed'});
    assert.equal(requests.filter(row=>row.route.endsWith('/jobs')).length,1);
    assert.deepEqual(requests.filter(row=>row.route.endsWith('/trace')).map(row=>row.route),['/projects/12/jobs/45/trace']);
    const reportDirectory=path.join(f.root,'report');Candidate.prototype.report.call(f.candidate,reportDirectory);
    const receipt=JSON.parse(fs.readFileSync(path.join(reportDirectory,'results.json'),'utf8'));
    const resumed=recover(receipt);resumed.report(path.join(f.root,'resumed'));
    const durable=JSON.parse(fs.readFileSync(path.join(f.root,'resumed/results.json'),'utf8'));
    assert.equal(durable.evidence.pipelineId,34);assert.equal(durable.evidence.projectId,12);assert.equal(durable.evidence.failurePipelineId,35);assert.equal(durable.evidence.pipelineStatus,'failed');
    assert.equal(durable.evidence.jobs.length,2);assert.equal(durable.evidence.jobs[0].failureReason,'runner_configuration_error');
    assert.deepEqual(durable.evidence.jobs[0].diagnostics,unavailable?{codes:['trace-unavailable']}:{commands:[],codes:['runner-pull-policy']});
    assert.equal(durable.evidence.jobs[1].diagnostics,undefined);assert.equal(durable.evidence.jobs[1].failureReason,undefined);
    assert(!JSON.stringify(receipt).includes('private-'));assert(!JSON.stringify(durable).includes('private-'));
    assert.equal(requests.filter(row=>row.method==='PUT').length,1);assert.equal(requests.filter(row=>row.method==='DELETE').length,1);
    assert(!requests.some(row=>row.method==='POST'));
  });
});

test('restored registry proof permits only declared phase image transitions and retains registration and manager',async t=>{
  const old='sha256:'+'b'.repeat(64),target='sha256:'+'c'.repeat(64),foreign='sha256:'+'d'.repeat(64);
  const cases=[
    [target,target,undefined,undefined],[old,old,undefined,undefined],
    [target,undefined,undefined,'recovery-runner-image-changed'],
    [foreign,foreign,undefined,'recovery-runner-image-changed'],
    [target,'invalid',undefined,'recovery-runner-image-changed'],
    [old,target,undefined,'recovery-runner-image-changed'],
    [target,target,f=>f.config(57),'recovery-runner-id-changed'],
    [target,target,f=>f.config(56,'glrt-other-fixture'),'recovery-runner-credential-changed'],
    [target,target,f=>f.system('s_other'),'recovery-runner-manager-changed'],
  ];
  for(const [index,[image,runnerImageId,change,code]]of cases.entries())await t.test(String(index),async t=>{
    const f=runnerFixture(t),baseline=await recovery.runnerIdentity(f.candidate);
    f.candidate.restoredRunnerIdentity=baseline;f.candidate.spec.images={runner:{id:target}};
    f.candidate.spec.supportImages.previousRunner={id:old};f.container.Image=image;if(change)change(f);
    f.candidate.rails=async()=>({token:'private-api-fixture',root_id:1});
    f.candidate.api=async(route,_token,method='GET')=>{
      if(method==='DELETE'||method==='PUT')return {};
      if(route.includes('/repository/files/'))return {last_commit_id:'f'.repeat(40)};
      if(route.endsWith('/pipelines'))return [{id:35,status:'success',sha:'f'.repeat(40)}];
      if(route.endsWith('/jobs'))return [{id:45,name:'restored-registry-blob',status:'success',runner:{id:56},runner_manager:{system_id:f.manager}}];
      throw Error('unexpected API request');
    };
    const input={expected:{...f.candidate.spec.restore.expected,runnerIdentity:baseline,branch:'main',imageCommit:'e'.repeat(40)},...(runnerImageId===undefined?{}:{runnerImageId})};
    if(code)await assert.rejects(()=>recovery.verifyRegistryBlob(f.candidate,input),{message:code});else await recovery.verifyRegistryBlob(f.candidate,input);
    assert.equal(f.candidate.restoredRunnerIdentity,baseline,'Phase image selection must not rewrite the retained native identity.');
  });
  for(const phase of ['unknown','upgraded\nprivate',{},1]){
    const f=runnerFixture(t);let called=false;
    f.candidate.rails=async()=>{called=true;throw Error('must not mint credential');};
    f.candidate.api=async()=>{called=true;throw Error('must not mutate GitLab');};
    await assert.rejects(()=>recovery.verifyRegistryBlob(f.candidate,{phase}),{message:'restored-registry-job-not-successful'});
    assert.equal(called,false);
  }
});

test('after-script cleanup keeps typed recovery evidence identically to the frozen receipt',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-recovery-receipt-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const {recover}=require('./disposable-candidate');
  const {cleanupAll}=require('../e2e/candidate');
  const frozenRecovery={
    originalProjectId:12,originalRegistryPreserved:true,pipelineId:35,jobId:45,
    syntheticTlsVerified:false,acmeRenewalVerified:true,privateWizardPinVerified:false,
    mergeRequestRecoveryVerified:true,guidedBindingRestored:true,
  };
  const summaryRecovery={
    runId:'a'.repeat(24),backupOnly:true,originalHostRemoved:true,localLiveVerified:true,
    externalSeedRestored:true,backupDetached:false,applicationAliasesVerified:true,
  };
  for(const [runId,recovery] of [['a'.repeat(24),frozenRecovery],['b'.repeat(24),summaryRecovery]]){
    const report=path.join(directory,runId);
    fs.mkdirSync(report);
    fs.writeFileSync(path.join(report,'results.json'),JSON.stringify({runId,resources:[],results:[],
      evidence:{recovery:{...recovery,private:'private-fixture-value'}}}));
  }
  assert(cleanupAll(directory,{recover:receipt=>recover(receipt,()=>assert.fail('unexpected owned transport'))}));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,'a'.repeat(24),'results.json'))).evidence.recovery,frozenRecovery);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory,'b'.repeat(24),'results.json'))).evidence.recovery,summaryRecovery);

  const read=recovery=>recover({runId:'a'.repeat(24),resources:[],evidence:{recovery}}).evidence?.recovery;
  assert.deepEqual(read({acmeRenewalVerified:false}),{acmeRenewalVerified:false});
  assert.equal(read(undefined),undefined);
  for(const value of [0,-1,1.4,Number.MAX_SAFE_INTEGER+1,'1','private',{},null]){
    assert.deepEqual(read({originalProjectId:value,pipelineId:value,jobId:value,originalRegistryPreserved:'true',
      externalSeedRestored:1,localLiveVerified:'private',backupDetached:{},applicationAliasesVerified:null,
      acmeRenewalVerified:true}),{acmeRenewalVerified:true});
  }
});
