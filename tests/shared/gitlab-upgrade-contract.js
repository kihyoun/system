'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {run,prepared,sanitizeEvidence,runnerState,invoke}=require('../e2e/gitlab-upgrade');
const release=require('../../infrastructure/gitlab/security-release.json');
function fixture(){const events=[];const candidate={id:'a'.repeat(24),spec:{sourceRevision:'b'.repeat(40),gitlabUpgradeAcceptance:true,restore:{base:'/recovered-data/platform'},images:{gitlab:{id:'sha256:'+'c'.repeat(64)},runner:{id:'sha256:'+'8'.repeat(64)}},supportImages:{previousGitlab:{id:'sha256:'+'d'.repeat(64)},previousRunner:{id:'sha256:'+'7'.repeat(64)},helper:{id:'sha256:'+'6'.repeat(64)},previousHelper:{id:'sha256:'+'5'.repeat(64)}}},evidence:{},stage:async(name,action)=>{events.push(name);return action();},inner:async()=>{},events};const dependencies={recordIdentity:async()=>({private:'fixture-secret'}),invoke:async(_c,action,sha)=>{events.push(action);return action==='migrate'?{status:'promoted',toImage:release.toImage,checkpointSha256:'e'.repeat(64)}:{status:'restored-checkpoint',checkpointSha256:sha};},runnerState:async(_c,promoted)=>({imageId:'sha256:'+(promoted?'8':'7').repeat(64),version:promoted?release.runner.toVersion:release.runner.fromVersion,helperImageId:'sha256:'+(promoted?'6':'5').repeat(64),identity:{1:'fixture'}}),verifyTrust:async()=>events.push('CA-trust'),verifyServiceIdentity:async()=>events.push('identity'),verifyRegistryBlob:async(_c,input)=>{events.push('registry-ci');events.push('registry-runner-image:'+input.runnerImageId);events.push('registry-phase:'+input.phase);}};return {candidate,dependencies};}
test('real migration adapter preserves old-data oracle, runs registry CI and restores the cold checkpoint',async()=>{const {candidate,dependencies}=fixture();await run(candidate,dependencies);assert(candidate.events.indexOf('migrate')<candidate.events.indexOf('registry-ci'));assert(candidate.events.indexOf('registry-ci')<candidate.events.indexOf('rollback'));assert.equal(candidate.events.filter(e=>e==='identity').length,2);assert.deepEqual(candidate.evidence.gitlabUpgrade,sanitizeEvidence(candidate.evidence.gitlabUpgrade));assert(candidate.evidence.gitlabUpgrade.rollbackVerified);assert.deepEqual(candidate.events.filter(e=>e.startsWith('registry-phase:')),['registry-phase:upgraded','registry-phase:rollback']);assert(!JSON.stringify(candidate.evidence).includes('fixture-secret'));assert.deepEqual(candidate.events.filter(e=>e.startsWith('registry-runner-image:')),['registry-runner-image:'+candidate.spec.images.runner.id,'registry-runner-image:'+candidate.spec.supportImages.previousRunner.id]);
 const publicFixture=fixture(),platform=publicFixture.candidate,ports=publicFixture.dependencies;platform.spec.publicUpgrade={edge:{databaseMigration:true}};
 const originalFiles={'.docker.env':'original-private-fixture'};
 let migrations=0,rollbacks=0;
 ports.invoke=async()=>{throw Error('legacy migration must not run for the public path');};
 ports.preparePublicMigration=async()=>{platform.events.push('public-prepare');return {originalFiles,migrate:async()=>{migrations++;platform.events.push('public-promote');return {status:'promoted',toImage:release.toImage,checkpointSha256:'e'.repeat(64)};},rollback:async checkpoint=>{rollbacks++;platform.events.push('public-cold-rollback');return {status:'restored-checkpoint',checkpointSha256:checkpoint};},restoreAfterRollback:async()=>platform.events.push('restore-original-candidate'),revokeCredential:async()=>platform.events.push('revoke')};};
 ports.publicUpgrade=async()=>{assert.equal(platform.evidence.gitlabUpgrade.registryVerified,true);platform.events.push('paired-public-checkpoint-reuse');};ports.configuration=async()=>originalFiles;
 await run(platform,ports);assert.equal(migrations,1);assert.equal(rollbacks,1);
 for(const [first,second] of [['public-promote','CA-trust'],['registry-ci','paired-public-checkpoint-reuse'],['paired-public-checkpoint-reuse','public-cold-rollback'],['public-cold-rollback','restore-original-candidate']])assert(platform.events.indexOf(first)<platform.events.indexOf(second));
 assert.deepEqual(platform.events.filter(e=>e.startsWith('registry-phase:')),['registry-phase:upgraded','registry-phase:rollback']);assert.equal(platform.events.at(-1),'revoke');assert.equal(platform.evidence.gitlabUpgrade.rollbackVerified,true);assert.deepEqual(platform.events.filter(e=>e.startsWith('registry-runner-image:')),['registry-runner-image:'+platform.spec.images.runner.id,'registry-runner-image:'+platform.spec.supportImages.previousRunner.id]);
});
test('paired-only public upgrades retain the independent GitLab migration and cold rollback gate',async()=>{
 const {candidate,dependencies}=fixture();
 candidate.spec.publicUpgrade={edge:{databaseMigration:false}};
 dependencies.preparePublicMigration=async()=>assert.fail('unexpected public GitLab prerequisite');
 dependencies.publicUpgrade=async()=>candidate.events.push('paired-only-upgrade');
 await run(candidate,dependencies);
 for(const stage of ['migrate','registry-ci','paired-only-upgrade','rollback'])assert(candidate.events.includes(stage),stage);
 assert(candidate.events.indexOf('migrate')<candidate.events.indexOf('paired-only-upgrade'));
 assert(candidate.events.indexOf('paired-only-upgrade')<candidate.events.indexOf('rollback'));
 assert.equal(candidate.evidence.gitlabUpgrade.rollbackVerified,true);
});
test('failed migration never advertises successful successor or proceeds to registry CI',async()=>{const {candidate,dependencies}=fixture();dependencies.invoke=async()=>{throw Error('migration-failed');};await assert.rejects(()=>run(candidate,dependencies),/migration-failed/);assert.equal(candidate.evidence.gitlabUpgrade,undefined);assert(!candidate.events.includes('registry-ci'));});
test('failed rollback fails acceptance and leaves rollback flag false',async()=>{const {candidate,dependencies}=fixture();const real=dependencies.invoke;dependencies.invoke=(c,a,s)=>a==='rollback'?Promise.reject(Error('restore-failed')):real(c,a,s);await assert.rejects(()=>run(candidate,dependencies),/restore-failed/);assert.equal(candidate.evidence.gitlabUpgrade.rollbackVerified,false);});
test('requires distinct declared baseline/target IDs and restored owned data',()=>{const {candidate}=fixture();assert.equal(prepared(candidate).options.persistentDir,'/recovered-data/platform');candidate.spec.supportImages.previousGitlab=candidate.spec.images.gitlab;assert.throws(()=>prepared(candidate),/distinct/);candidate.spec.restore=undefined;assert.throws(()=>prepared(candidate),/restored/);});
test('recovered reports retain only bounded source-owned migration evidence',()=>{assert.equal(sanitizeEvidence({}),undefined);const proof={fromImage:release.fromImage,toImage:release.toImage,fromImageId:'sha256:'+'a'.repeat(64),toImageId:'sha256:'+'b'.repeat(64),checkpointVerified:true,migrationVerified:true,registryVerified:true,rollbackVerified:true,securityTrustVerified:true,private:'never-publish'};assert(!JSON.stringify(sanitizeEvidence(proof)).includes('never-publish'));});

test('runner transition reads actual binary/helper/image/manager identities and rejects mismatches',async()=>{
 const {candidate}=fixture();let badVersion=false,badHelper=false,badIdentity=false,publicHelper=false;
 candidate.inner=async args=>{
  if(args[0]==='inspect')return JSON.stringify([{Image:candidate.spec.images.runner.id,State:{Running:true}}]);
  if(args[0]==='image')return JSON.stringify([{Id:badHelper?candidate.spec.supportImages.previousHelper.id:candidate.spec.supportImages.helper.id}]);
  if(args.at(-1)==='--version')return 'Version:      '+(badVersion?'19.4.0':release.runner.toVersion);
  if(args.at(-1)==='/etc/gitlab-runner/config.toml')return '[runners.docker]\n helper_image = "'+(publicHelper?release.runner.helperImage:'candidate-helper:target')+'"\n';
  return JSON.stringify({1:(badIdentity?'b':'a').repeat(64)});
 };
 const proof=await runnerState(candidate,true);assert.equal(proof.version,release.runner.toVersion);publicHelper=true;assert.deepEqual(await runnerState(candidate,true),proof);
 badVersion=true;await assert.rejects(()=>runnerState(candidate,true),/transition/);badVersion=false;
 badHelper=true;await assert.rejects(()=>runnerState(candidate,true),/transition/);badHelper=false;
 badIdentity=true;await assert.rejects(()=>runnerState(candidate,true,proof),/identity/);
});

test('native migration and rollback calls receive their complete readiness and invocation budgets',async()=>{
  const {candidate}=fixture(),calls=[];
  candidate.spec.images.runner={id:'sha256:'+'8'.repeat(64)};
  candidate.spec.supportImages.previousRunner={id:'sha256:'+'7'.repeat(64)};
  candidate.spec.supportImages.helper={id:'sha256:'+'6'.repeat(64)};
  candidate.spec.supportImages.previousHelper={id:'sha256:'+'5'.repeat(64)};
  candidate.inner=async(args,options)=>{
    const input=JSON.parse(options.input);
    assert.deepEqual(args.slice(0,5),['exec','-i','system_bootstrapper_1','node','-e']);
    assert.equal(input.options.readyTimeoutSeconds,900);
    assert.equal(input.options.sourceRevision,candidate.spec.sourceRevision);
    assert.equal(input.options.persistentDir,candidate.spec.restore.base);
    assert.equal(options.timeout,1200000);
    assert(options.timeout>input.options.readyTimeoutSeconds*1000,
      'the native readiness window needs transport/checkpoint/startup headroom');
    calls.push(input);
    return JSON.stringify({status:input.action==='migrate'?'promoted':'restored-checkpoint'});
  };
  assert.equal((await invoke(candidate,'migrate')).status,'promoted');
  const checkpoint='e'.repeat(64);
  assert.equal((await invoke(candidate,'rollback',checkpoint)).status,'restored-checkpoint');
  assert.deepEqual(calls.map(input=>input.action),['migrate','rollback']);
  assert.equal(calls[1].checkpointSha256,checkpoint);
});

test('platform job retains preparation, independent cleanup and artifact reserve around the candidate deadline',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const ci=fs.readFileSync(path.join(__dirname,'../../.gitlab-ci.yml'),'utf8');
  const job=ci.match(/^test:platform-candidate:\n(?:[ \t]+.*\n|[ \t]*\n)*/m)?.[0];
  assert(job,'the actual platform job must exist');
  const duration=key=>{
    const match=job.match(new RegExp('\\b'+key+': ([1-9][0-9]*)([ms])\\s*$','m'));
    assert(match,'missing finite platform '+key);
    return Number(match[1])*(match[2]==='m'?60000:1000);
  };
  const {Candidate}=require('./disposable-candidate');
  const example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  const id='sha256:'+'a'.repeat(64),archive=path.resolve('fixture.tar');
  const candidate=new Candidate({example,gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:true,publicUpgrade:{},
    daemonImage:'docker:29-dind@'+id,
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id,archive}]))},
    {now:()=>0});
  const script=duration('RUNNER_SCRIPT_TIMEOUT'),cleanup=duration('RUNNER_AFTER_SCRIPT_TIMEOUT'),total=duration('timeout');
  assert.equal(candidate.deadline,360*60000);
  assert.equal(script,390*60000);assert.equal(cleanup,10*60000);assert.equal(total,405*60000);
  assert.equal((ci.match(/RUNNER_SCRIPT_TIMEOUT: 390m/g)||[]).length,1,'the larger script reserve belongs only to the full platform gate');
  assert.equal((ci.match(/timeout: 405m/g)||[]).length,1,'other CI jobs keep their own deadlines');
  assert(script>=candidate.deadline+30*60000,'preparation/publication must fit outside the shared lifecycle');
  assert(total>=script+cleanup+3*60000,'independent cleanup and artifact collection need job time');
  assert.match(job,/before_script: \*managed-runtime/);
  assert.match(job,/after_script:\n\s+- export PATH="\$CI_PROJECT_DIR\/\.ci-cli\/node_modules\/\.bin:\$PATH"\n\s+- system-bootstrapper ci finish-job "\$CI_PROJECT_DIR" platform/);
  assert.match(job,/allow_failure: false/);
});

const {representativeFixture}=require('./migration-evidence-fixture');
const {Candidate,recover}=require('./disposable-candidate');

function transportCandidate() {
  const fs=require('node:fs'),path=require('node:path');
  const spec=fixture().candidate.spec;
  const archive=path.resolve('fixture.tar');
  const id='sha256:'+'a'.repeat(64);
  for(const role of ['candidate','wizard','nginx'])spec.images[role]={id};
  for(const image of [...Object.values(spec.images),...Object.values(spec.supportImages)])image.archive=archive;
  const example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
  const candidate=new Candidate({...spec,example,daemonImage:'docker:29-dind@'+id,
    fullAcceptance:true,representativeMigration:true},{now:()=>0});
  candidate.daemon='9'.repeat(64);
  return candidate;
}

function ownedTransport(candidate,args) {
  assert.deepEqual(args.slice(0,4),['exec','-i',candidate.daemon,'docker']);
  if(args[4]!=='inspect')return undefined;
  assert.equal(args.at(-1),'system_gitlab_1');
  return 'b'.repeat(64)+' /system_gitlab_1 '+candidate.spec.supportImages.previousGitlab.id+' true';
}

test('candidate retains the native package download exit when token revocation also fails',async t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'migration-transport-'));
  const previousPath=process.env.PATH;
  t.after(()=>{process.env.PATH=previousPath;fs.rmSync(root,{recursive:true,force:true});});
  fs.writeFileSync(path.join(root,'docker'),'#!'+process.execPath+'\n'+
    'process.stderr.write("private-native-diagnostic\\n"); process.exit(137);\n',{mode:0o700});
  process.env.PATH=root;

  const candidate=transportCandidate(),{workload,dataset}=representativeFixture();
  const localDocker=candidate.exec;
  const token='private-package-token', repeated=[];
  candidate.exec=(args,options)=>{
    const identity=ownedTransport(candidate,args);
    if(identity)return identity;
    assert.equal(args[4],'run');
    assert(options.boundedTransport);
    const input=JSON.parse(options.input);
    assert.equal(input.token,token);
    assert.equal(input.bytes,workload.objectBytes);
    repeated.push(input.method);
    return input.method==='PUT'?JSON.stringify(dataset[repeated.length-1]):localDocker(args,options);
  };
  let revoked=0;
  const ports={node:async()=>'{"admitted":true}',rootToken:async()=>({token}),revoke:async(_candidate,value)=>{
    assert.equal(value,token);
    if(++revoked===2)throw Error('private-revocation-diagnostic');
  }};
  const stage='gitlab-upgrade-representative-data',expected={projectId:1};
  await assert.rejects(candidate.stage(stage,async()=>{
    const uploaded=await workload.prepare(candidate,expected,ports);
    await workload.verify(candidate,expected,uploaded,ports);
  }),error=>error.message==='representative-migration-package-download-failed'&&
    error.exitCode===137&&error.fixtureCleanup==='unverified');
  assert.deepEqual(repeated,[...dataset.map(()=>'PUT'),'GET']);
  assert.equal(revoked,2);
  const directory=path.join(root,'report');
  candidate.report(directory);
  const report=fs.readFileSync(path.join(directory,'results.json'),'utf8');
  assert(!/private-(?:native-diagnostic|revocation-diagnostic|package-token)|oom/i.test(report));
  const receipt=JSON.parse(report);
  assert.deepEqual(receipt.results,[{name:stage,status:'failed',milliseconds:0,
    reason:'representative-migration-package-download-failed',exitCode:137,fixtureCleanup:'unverified'}]);
  assert.deepEqual(recover(receipt).results,receipt.results);
  assert.deepEqual(recover({...receipt,results:[
    {...receipt.results[0],name:'authenticated-fetch'},
    {...receipt.results[0],fixtureCleanup:'private-cleanup-diagnostic'}
  ]}).results.map(row=>row.fixtureCleanup),[undefined,undefined]);
});

test('representative upload distinguishes a confirmed exit, launch refusal and unconfirmed transfer',async()=>{
  const {workload}=representativeFixture(),name='gitlab-upgrade-representative-data';
  for(const [native,outcome,details] of [
    [{exitCode:23},'failed',{exitCode:23}],
    [{systemCode:'ENOENT'},'launch-failed',{systemCode:'ENOENT'}],
    [{systemCode:'EACCES'},'launch-failed',{systemCode:'EACCES'}],
    [{systemCode:'ETIMEDOUT',exitCode:7},'outcome-unconfirmed',{systemCode:'ETIMEDOUT'}],
    [{systemCode:'ENOBUFS'},'outcome-unconfirmed',{systemCode:'ENOBUFS'}],
    [{uncertain:true,exitCode:7},'outcome-unconfirmed',{}],
    [{exitCode:null},'outcome-unconfirmed',{}],
    [{exitCode:256,systemCode:'private-system-code'},'outcome-unconfirmed',{}]
  ]){
    const candidate=transportCandidate();
    candidate.exec=(args,options)=>{
      const identity=ownedTransport(candidate,args);
      if(identity)return identity;
      assert.equal(JSON.parse(options.input).method,'PUT');
      throw Object.assign(Error('private-transport-output'),native);
    };
    let revoked=0;
    const ports={node:async()=>'{"admitted":true}',rootToken:async()=>({token:'private-token'}),
      revoke:async()=>{revoked++;}};
    const reason='representative-migration-package-upload-'+outcome;
    await assert.rejects(candidate.stage(name,()=>workload.prepare(candidate,{projectId:1},ports)),error=>{
      assert.deepEqual([error.message,error.exitCode,error.systemCode,error.uncertain],
        [reason,details.exitCode,details.systemCode,outcome==='outcome-unconfirmed'?true:undefined]);
      return true;
    });
    assert.equal(revoked,1);
    assert.deepEqual(candidate.results,[{name,status:'failed',milliseconds:0,reason,...details}]);
  }
});

test('representative preflight keeps status and cancellation survives failed revocation',async()=>{
  const {workload}=representativeFixture(),name='gitlab-upgrade-representative-data';
  const candidate=transportCandidate(),expected={projectId:1};
  await assert.rejects(candidate.stage(name,()=>workload.prepare(candidate,expected,{
    node:async()=>{
      throw Object.assign(Error('private-native-output'),{exitCode:126});
    },
    rootToken:async()=>assert.fail('preflight must precede token creation'),
    revoke:async()=>assert.fail('preflight did not obtain a token')
  })),{message:'representative-migration-capacity-unverified',exitCode:126});
  assert.equal(candidate.results[0].exitCode,126);
  let revoked=0;
  candidate.deadline=50;
  candidate.exec=args=>{
    const identity=ownedTransport(candidate,args);
    if(identity)return identity;
    throw Object.assign(Error('private-native-timeout'),{systemCode:'ETIMEDOUT'});
  };
  await assert.rejects(candidate.stage(name,()=>workload.prepare(candidate,expected,{
    node:async()=>'{"admitted":true}',rootToken:async()=>({token:'private-token'}),
    revoke:async()=>{revoked++;throw Error('private-revocation-output');}
  })),error=>{
    assert.equal(error.cause.message,'candidate-overall-timeout');
    assert.deepEqual([error.message,error.systemCode,error.noRetry,error.exitCode],
      ['candidate-overall-timeout','ETIMEDOUT',true,undefined]);
    return true;
  });
  assert.equal(revoked,1);
  assert.deepEqual(candidate.results[1],{name,status:'failed',milliseconds:0,
    reason:'candidate-overall-timeout',systemCode:'ETIMEDOUT',fixtureCleanup:'unverified'});
});

test('representative adapter rejects malformed private output before exposing it to callers or receipts',async()=>{
  const {workload,dataset}=representativeFixture(),name='gitlab-upgrade-representative-data';
  const marker='private-adapter-reply',expected={projectId:1};
  const failure=(candidate,action,reason,details={})=>assert.rejects(candidate.stage(name,action),error=>{
    assert.equal(error.message,reason);
    assert(![error.stack,error.cause?.stack,JSON.stringify(error)].some(text=>text?.includes(marker.slice(0,10))));
    assert.deepEqual(candidate.results,[{name,status:'failed',milliseconds:0,reason,...details}]);
    return true;
  });
  for(const raw of [marker,'{"admitted":"false"}','null',JSON.stringify({admitted:true,pad:marker.repeat(100)})]){
    const candidate=transportCandidate();
    await failure(candidate,()=>workload.prepare(candidate,expected,{
      node:async()=>raw,rootToken:async()=>assert.fail('unverified capacity must block credentials'),
      revoke:async()=>assert.fail('no token was acquired')
    }),'representative-migration-capacity-unverified');
  }
  for(const raw of [marker,JSON.stringify({...dataset[0],sha256:[dataset[0].sha256]}),
    JSON.stringify({...dataset[0],pad:marker.repeat(100)})]){
    const candidate=transportCandidate();
    let transfers=0,revoked=0;
    candidate.exec=args=>{
      const identity=ownedTransport(candidate,args);
      if(identity)return identity;
      transfers++;
      return raw;
    };
    await failure(candidate,()=>workload.verify(candidate,expected,dataset,{
      rootToken:async()=>({token:'fixture-token'}),revoke:async()=>{revoked++;throw Error(marker);}
    }),'representative-migration-package-identity-invalid',{fixtureCleanup:'unverified'});
    assert.equal(transfers,1);
    assert.equal(revoked,1);
  }
});

test('representative bytes are checked around native interruption, migration and cold rollback',async()=>{
  const {candidate,dependencies}=fixture(), {dataset,transfer,interruption}=representativeFixture();
  candidate.spec.representativeMigration=true;
  candidate.spec.fullAcceptance=true;
  const original=dependencies.invoke;
  dependencies.representative={
    prepare:async()=>{candidate.events.push('upload');return dataset;},
    verify:async(_candidate,_expected,actual)=>{assert.equal(actual,dataset);candidate.events.push('download');}
  };
  dependencies.invoke=async(c,action,sha)=>{
    if(action==='interrupt'||action==='abort'){
      candidate.events.push(action);
      return action==='interrupt'?{status:'interrupted-checkpoint-copy',interruption}:{status:'previous-generation-resumed'};
    }
    return {...await original(c,action,sha),transfer};
  };
  await run(candidate,dependencies);
  assert.deepEqual(candidate.events.filter(event=>['upload','download','interrupt','abort','migrate','rollback'].includes(event)),
    ['upload','download','interrupt','abort','download','migrate','download','rollback','download']);
  const proof=candidate.evidence.gitlabUpgrade.representative;
  assert.equal(proof.bytes,2415919104);
  assert.equal(proof.interruption.previousGenerationResumed,true);
  assert.deepEqual(sanitizeEvidence(candidate.evidence.gitlabUpgrade).representative,proof);
  const policy=require('../../apps/bootstrapper/dist/modules/release/storageMigrationEvidence');
  const receipt={evidence:{gitlabUpgrade:candidate.evidence.gitlabUpgrade,
    selectedRestore:{ready:true,revisionVerified:true,manifestSha256:'a'.repeat(64),
      configurationSha256:'b'.repeat(64),gitlabImageId:candidate.evidence.gitlabUpgrade.fromImageId}},
    results:policy.storageMigrationStages.map(name=>({name,status:'passed'}))};
  policy.validateStorageMigration(receipt);
  for(const corrupt of [
    r=>r.results.pop(),
    r=>r.results.push(r.results[0]),
    r=>r.evidence.selectedRestore.gitlabImageId=r.evidence.gitlabUpgrade.toImageId,
    r=>r.evidence.selectedRestore.configurationSha256='invalid',
    r=>r.evidence.selectedRestore.revisionVerified=false,
    r=>r.evidence.gitlabUpgrade.representative=undefined,
    r=>r.evidence.gitlabUpgrade.representative.rollbackVerified=false,
    r=>r.evidence.gitlabUpgrade.representative.interruption.leasesRetained=false,
    r=>r.evidence.gitlabUpgrade.representative.transfer.milliseconds=1
  ]){
    const changed=structuredClone(receipt);corrupt(changed);
    assert.throws(()=>policy.validateStorageMigration(changed),/Verified isolated restore/);
  }
  assert.equal(candidate.futurePublicationWorkload.rollbackVerified,false);
  assert.equal(policy.representativeEvidence(candidate.futurePublicationWorkload),undefined);
  assert.deepEqual(policy.selectedRestoreEvidence({...receipt.evidence.selectedRestore,privatePath:'sensitive'}),receipt.evidence.selectedRestore);

});

test('a declared public database migration must recover its interrupted native copy when pressure evidence is missing',async()=>{
  const {candidate,dependencies}=fixture(),{dataset,interruption}=representativeFixture();
  candidate.spec.representativeMigration=true;
  candidate.spec.fullAcceptance=true;
  candidate.spec.publicUpgrade={edge:{databaseMigration:true}};
  dependencies.representative={
    prepare:async()=>dataset,
    verify:async()=>candidate.events.push('download')
  };
  dependencies.invoke=async(_candidate,action)=>{
    candidate.events.push(action);
    return action==='interrupt'?{status:'interrupted-checkpoint-copy',interruption}:{status:'previous-generation-resumed'};
  };
  await assert.rejects(()=>run(candidate,dependencies),/representative-migration-checkpoint-evidence-invalid/);
  assert.deepEqual(candidate.events.filter(event=>['download','interrupt','abort'].includes(event)),
    ['download','interrupt','abort','download']);
  assert.equal(candidate.evidence.gitlabUpgrade,undefined);
});

test('package streaming writes and verifies bounded distinct data through real loopback HTTP',async t=>{
  const http=require('node:http'),crypto=require('node:crypto');
  const {packageTransfer}=representativeFixture().workload;
  const stored=new Map(),token=crypto.randomBytes(16).toString('hex');
  const server=http.createServer(async(req,res)=>{
    if(req.headers['private-token']!==token){res.writeHead(401).end();return;}
    if(req.method==='PUT'){
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      stored.set(req.url,Buffer.concat(chunks));
      res.writeHead(201).end('{}');
    }else if(stored.has(req.url)){
      res.writeHead(200).end(stored.get(req.url));
    }else{
      res.writeHead(302,{location:'http://127.0.0.1/redirected'}).end();
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const request={address:'127.0.0.1',port:server.address().port,route:'/api/fixture-0',token,bytes:2*1024**2+11,milliseconds:5000};
  const send=(method,patch={})=>packageTransfer({...request,method,...patch},()=>{});
  const first=await send('PUT');
  assert.deepEqual(await send('GET'),first);
  assert.equal(first.sha256,crypto.createHash('sha256').update(stored.get(request.route)).digest('hex'));
  assert.notEqual((await send('PUT',{route:'/api/fixture-1'})).sha256,first.sha256);
  stored.get(request.route)[47]^=1;
  assert.notEqual((await send('GET')).sha256,first.sha256);
  await assert.rejects(()=>send('GET',{bytes:request.bytes+1}));
  await assert.rejects(()=>send('GET',{route:'/redirect'}));
});

test('only the exact native data copy is throttled and measured through the real rsync watchdog',()=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {Upgrade}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/compatibility');
  const {activeGroup}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/childProcess');
  const {workload}=representativeFixture();
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'migration-throughput-'));
  try{
    const source=path.join(temp,'live'),checkpoint=path.join(temp,'cold'),state=path.join(temp,'state');
    const certbot=path.join(temp,'certbot');
    for(const dir of [source+'/data',checkpoint+'/gitlab',state+'/.projects.env',certbot])fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(source+'/data/fixture',Buffer.alloc(768*1024,1));
    const engine=new Upgrade({sourceRevision:'b'.repeat(40),stateDir:'/state',persistentDir:'/operator/platform',
      checkpointDir:'/state/gitlab-upgrades/test',evidence:'/state/input.json',readyTimeoutSeconds:600});
    Object.assign(engine,{serviceData:source,checkpoints:checkpoint,state,certbot});
    const calls=[],real=engine.ownedRun.bind(engine);
    engine.ownedRun=(binary,args,options)=>{
      calls.push({binary,args,options});
      return real(binary,args,options);
    };
    engine.lock('9'.repeat(64));
    const limits={maxKiBps:512,interruptedKiBps:64,interruptionMilliseconds:250,boundedTransferMilliseconds:5000};
    const completed=workload.instrumentCheckpoint(engine,limits,false);
    engine.run('du',['-sb',source],{timeout:null});
    engine.run('rsync',['-a','--fsync',source+'/data/',checkpoint+'/gitlab/data/'],{timeout:null});
    assert.match(calls[1].args[0],/^--bwlimit=512$/);
    assert(calls[1].args.includes('--stats'));
    assert.equal(calls[1].options.timeout,5000);
    assert.equal(completed.transfer().bytes,768*1024);
    assert(completed.transfer().milliseconds>=1200);
    assert.deepEqual(fs.readFileSync(checkpoint+'/gitlab/data/fixture'),fs.readFileSync(source+'/data/fixture'));
    fs.rmSync(checkpoint+'/gitlab/data',{recursive:true});
    const partial=workload.instrumentCheckpoint(engine,limits,true);
    assert.throws(()=>engine.run('rsync',['-a','--fsync',source+'/data/',checkpoint+'/gitlab/data/'],{timeout:null}),
      {message:'upgrade-command-checkpoint-timeout',failureKind:'timeout'});
    assert(calls[2].args.includes('--partial'));
    assert.equal(calls[2].options.timeout,250);
    assert.equal(partial.transfer(),undefined);
    assert(partial.elapsed()>=250);
    assert(fs.readdirSync(checkpoint+'/gitlab/data/').length>0);
    const journal=JSON.parse(fs.readFileSync(path.join(engine.held[0],'child.json'),'utf8'));
    assert.equal(journal.phase,'completed');
    assert(!activeGroup(journal.group));
    assert.equal(engine.held.length,4);
    engine.unlock();
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
});

test('admission measures capacity before reading service credentials and reports safe refusal',async()=>{
  const {candidate}=fixture(),{workload}=representativeFixture();
  const {failureReason}=require('./stage-diagnostics');
  candidate.spec.representativeMigration=true;
  candidate.spec.fullAcceptance=true;
  const ports={node:async(_candidate,_action,input)=>{
    assert.equal(input.required,16*1024**3);
    return '{"admitted":false}';
  },rootToken:async()=>assert.fail('admission must precede any credential or upload')};
  await assert.rejects(()=>workload.prepare(candidate,{projectId:1},ports),/representative-migration-capacity-below-floor/);
  assert.equal(failureReason('representative-migration-capacity-below-floor'),'representative-migration-capacity-below-floor');
});
