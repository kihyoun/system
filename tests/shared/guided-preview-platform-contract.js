'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {spawnSync,spawn}=require('node:child_process');
const fixture=require('../e2e/guided-preview-platform');
const acme=require('../e2e/local-acme');
const {runnerCapacity}=require('../e2e/guided-preview-runner-capacity');
const runner='concurrent = 1\n\n[[runners]]\n  name = "runner-docker-1"\n  executor = "docker"\n  url = "http://gitlab/"\n  token = "retained-test-token"\n  clone_url = "http://gitlab/"\n  [runners.cache]\n    MaxUploadedArchiveSize = 0\n  [runners.docker]\n    image = "docker:reviewed"\n    volumes = ["/var/run/docker.sock:/var/run/docker.sock", "/cache"]\n    privileged = true\n    shm_size = 0\n';
function toml(text){
  const result=spawnSync('python3',['-c','import json,sys,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))'],{input:text,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
function platform(){
  const calls=[],stages=[];
  const settings={version:2,namespace:'root',wizard:{mode:'existing',project:'wizard',origin:''},
    review:{enabled:false,host:'',ssl:'',sslKey:''},
    beta:{enabled:true,host:fixture.HOSTS.beta,ssl:fixture.LEAF,sslKey:fixture.KEY}};
  const candidate={id:'a'.repeat(24),daemon:'b'.repeat(64),spec:{fullAcceptance:true,guidedPreviewAcceptance:true,guidedPreviewSettings:settings,
    sourceRevision:'c'.repeat(40),sourceTree:'d'.repeat(40),wizardSourceTree:'e'.repeat(40),sourceLayout:'system-monorepo-v1',
    images:{candidate:{id:'sha256:'+'1'.repeat(64)},wizard:{id:'sha256:'+'2'.repeat(64)}}},
    stage:async(name,action)=>{stages.push(name);return action();},
    wait:async action=>{assert(await action());},
    inner:async(args,options)=>{
      calls.push({inner:args,options});
      if(args.includes('-subject_hash'))return '1234abcd';
      if(args[0]==='exec'&&args[1]==='runner_docker_1'&&args[2]==='cat')return runner;
      if(args.includes('http://127.0.0.1/-/readiness'))return '{"status":"ok"}';
      if(args.includes('cat'))return 'fixture-private-bootstrap-input';
      return '';
    },
    call:async(args,options)=>{calls.push({call:args,options});return '';},
    rails:async(script)=>{calls.push({rails:script});return {id:9,tags:['docker','wizard-source-primary']};}};
  const authority={original:candidate,ready:true,issue:async(actual,options)=>{
    assert.equal(actual,candidate);calls.push({issue:options});return {serial:'AA',account:'fixture',keyHash:'retained',certificateHash:'leaf'};}};
  const dependencies={waitForRegistration:async actual=>{assert.equal(actual,candidate);calls.push({registration:true});},node:async(actual,action,input)=>{
    assert.equal(actual,candidate);calls.push({node:action.toString(),input});
    if(input.root)return {root:'-----BEGIN CERTIFICATE-----\npublic fixture root\n-----END CERTIFICATE-----\n',
      bundle:'public Mozilla bundle plus fixture root\n',rootSha256:'f'.repeat(64),publicBundleSha256:'0'.repeat(64)};
  },tlsProbe:async(actual,host,route,options,connection)=>{
    assert.equal(actual,candidate);assert.equal(connection.certificate,acme.ISSUANCE_CA);calls.push({probe:{host,route}});return {status:200};}};
  return {candidate,authority,dependencies,calls,stages};
}
test('fixture TLS uses one existing authority and extends its exact owned SANs',async()=>{
  const f=platform(),result=await fixture.prepare(f.candidate,f.authority,f.dependencies);
  assert.deepEqual(result.domains,['wizard.candidate.test','sync.candidate.test','alias.candidate.test','app.candidate.test','oldapp.candidate.test','gitlab.candidate.test','beta.candidate.test']);
  assert.equal(f.calls[0].registration,true,'registration completes before TLS file writes, issuance or GitLab recreation');
  assert.equal(f.calls.filter(call=>call.issue).length,1);
  assert.equal(f.candidate.guidedAcmeIdentity.serial,'AA');
  assert.equal(f.calls.filter(call=>call.probe).length,3);
  const configure=f.calls.find(call=>call.inner?.includes('gitlab-start')).inner;
  assert(configure.includes('gitlab-start'),'the native committed GitLab configuration entrypoint is required');
  const tls=f.calls.find(call=>call.input?.settings).input;
  assert.equal(tls.settings.GITLAB_EXTERNAL_URL,'https://gitlab.candidate.test');
  assert.equal(tls.settings.GITLAB_DOMAIN_MODE,'2');
  assert(!Object.hasOwn(tls.settings,'GITLAB_REGISTRY_URL'));
  assert(!Object.hasOwn(tls.settings,'WIZARD_IMAGE'));assert(!Object.hasOwn(tls.settings,'BOOTSTRAPPER_IMAGE'));
  const recording=f.calls.find(call=>call.inner?.includes('/system/dist/modules/lifecycle/sourceInstallationEntry.js')).inner;
  for(const value of [f.candidate.spec.sourceRevision,f.candidate.spec.sourceTree,f.candidate.spec.sourceRevision,
    f.candidate.spec.images.candidate.id,f.candidate.spec.images.wizard.id])assert(recording.includes(value));
  assert.equal(f.stages.at(-1),'guided-preview-native-source-installation-record');
});
test('GitLab HTTPS uses the public sign-in route while monitoring readiness stays on loopback',async()=>{
  const f=platform(),probes=[];
  f.dependencies.tlsProbe=async(actual,host,route,options,connection)=>{
    assert.equal(actual,f.candidate);assert.equal(connection.certificate,acme.ISSUANCE_CA);
    probes.push({host,route});
    if(host===fixture.HOSTS.gitlab)return {status:route==='/users/sign_in'?200:403};
    return {status:host===fixture.HOSTS.sync?404:200};
  };
  await fixture.prepare(f.candidate,f.authority,f.dependencies);
  assert.deepEqual(probes,[
    {host:fixture.HOSTS.gitlab,route:'/users/sign_in'},
    {host:fixture.HOSTS.sync,route:'/'},
    {host:fixture.HOSTS.wizard,route:'/'}
  ]);
  assert(f.calls.some(call=>call.inner?.includes('http://127.0.0.1/-/readiness')));
  assert(!f.calls.some(call=>call.rails?.includes('monitoring_whitelist')||call.input?.settings?.GITLAB_OMNIBUS_CONFIG));
});
test('runner trust adds only a read-only public bundle and preserves native endpoints, image, token and producer bytes',()=>{
  const result=fixture.runnerTrust(runner);
  assert.equal(fixture.runnerTrust(result),result,'runner trust setup must be idempotent');
  for(const line of runner.split('\n').filter(line=>line&&!line.includes('volumes')))assert(result.includes(line));
  assert(result.includes(fixture.TRUST+':'+fixture.JOB_TRUST+':ro'));
  for(const name of ['SSL_CERT_FILE','GIT_SSL_CAINFO','CURL_CA_BUNDLE','NODE_EXTRA_CA_CERTS','REQUESTS_CA_BUNDLE'])assert(result.includes(name+'='+fixture.JOB_TRUST));
  assert(!result.includes('/ssl:'));assert(!result.includes('privkey'));assert(!result.includes('SSL_NO_VERIFY'));
  assert(!result.includes('pre_build_script'));assert(!result.includes('.gitlab/'));
  assert.throws(()=>fixture.runnerTrust(runner+'\n[[runners]]\n'),/single-managed-runner/);
  assert.throws(()=>fixture.runnerTrust(runner.replace('  name =','  environment = ["SSL_CERT_FILE=/unrelated"]\n  name =')),/trust-conflict/);
});
test('guided runner capacity changes only global concurrency and Docker job ceilings in their actual TOML scopes',()=>{
  // End the Docker table before the end of the file: appended settings must
  // not accidentally configure cache or session-server resource keys.
  const input=runner+'  [runners.cache.s3]\n    ServerAddress = "retained.test"\n\n[session_server]\n  session_timeout = 1800\n';
  const result=runnerCapacity(input),before=toml(input),after=toml(result);
  assert.equal(after.concurrent,2);assert.equal(after.runners.length,1);
  assert.equal(after.runners[0].docker.memory,'2g');assert.equal(after.runners[0].docker.cpus,'1');
  delete after.runners[0].docker.memory;delete after.runners[0].docker.cpus;after.concurrent=1;
  assert.deepEqual(after,before,'all other native runner values remain identical');
  assert.equal(runnerCapacity(result),result);
  assert.equal(runnerCapacity(fixture.runnerTrust(result)),fixture.runnerTrust(result));
  for(const line of input.split('\n').filter(line=>line&&!line.startsWith('concurrent')))assert(result.includes(line));
  const comment=runner.replace('concurrent = 1','concurrent = 1 # retained comment');
  assert(runnerCapacity(comment).startsWith('concurrent = 2 # retained comment\n'));
  const native=runner.replace('  [runners.cache]', '  limit = 0\n  request_concurrency = 1\n  [runners.cache]');
  assert.equal(toml(runnerCapacity(native)).runners[0].limit,0);
});
test('runner capacity refuses conflicting, duplicated, misplaced and nonnative TOML resource controls',()=>{
  const changed=[
    runner.replace('concurrent = 1','concurrent = 0'),
    runner.replace('concurrent = 1','concurrent = 3'),
    runner.replace('concurrent = 1','concurrent = 2'),
    runner.replace('concurrent = 1\n',''),
    runner.replace('concurrent = 1','concurrent = 1\nconcurrent = 1'),
    runner+'\n[[runners]]\n  name = "second-manager"\n',
    runner.replace('runner-docker-1','foreign-runner'),
    runner.replace('executor = "docker"','executor = "shell"'),
    runner.replace('  [runners.docker]','  [runners.docker]\n    memory = "4g"'),
    runner.replace('  [runners.docker]','  [runners.docker]\n    cpus = "2"'),
    runner.replace('  [runners.docker]','  [runners.docker]\n    memory = "2g"\n    memory = "2g"'),
    runner.replace('  [runners.cache]','  memory = "2g"\n  [runners.cache]'),
    runner.replace('  [runners.cache]','  limit = 1\n  [runners.cache]'),
    runner.replace('  [runners.cache]','  request_concurrency = 3\n  [runners.cache]'),
    runner.replace('  [runners.docker]','  [runners.cache.s3]\n    cpus = "1"\n  [runners.docker]'),
    runner+'[session_server]\n  concurrent = 1\n',
    runner.replace('  [runners.docker]','  [runners."docker"]'),
    runner.replace('concurrent = 1','"concurrent" = 1'),
    runner.replace('  [runners.cache]','  docker.memory = "2g"\n  [runners.cache]'),
    runner+'  [runners.custom]\n    config_exec = "unbounded"\n',
    runner.replace('  name = "runner-docker-1"','  name = """runner-docker-1"""'),
  ];
  for(const key of ['memory_swap','memory_reservation','cpu_period','cpu_quota','cpu_shares','cpuset_cpus','service_memory','service_cpus']){
    changed.push(runner.replace('  [runners.docker]','  [runners.docker]\n    '+key+' = "unreviewed"'));
  }
  for(const input of changed)assert.throws(()=>runnerCapacity(input),/runner-capacity-conflict/,input);
});
test('capacity ceiling arithmetic retains room beneath the existing hard candidate memory boundary',()=>{
  const config=toml(runnerCapacity(runner));
  const jobsGiB=config.concurrent*Number(config.runners[0].docker.memory.slice(0,-1));
  // The DAG has one delivery builder at a time; its retained builder may
  // coexist with the 1-GiB verifier browser and 128-MiB app. This leaves platform
  // headroom, not a reservation or proof that the full native gate will pass.
  assert.equal(jobsGiB+4+1+0.125,9.125);assert(jobsGiB+4+1+0.125<12);
  const boundary=fs.readFileSync(path.join(__dirname,'disposable-candidate.js'),'utf8');
  assert(boundary.includes("'--privileged','--memory','12g','--cpus','4'"));
  for(const file of ['build.sh','verify.sh']){
    const producer=fs.readFileSync(path.join(__dirname,'../../templates/project-bootstrap/wizard-build/modern',file),'utf8');
    assert(producer.includes('--driver-opt memory=4g --driver-opt cpu-period=100000 --driver-opt cpu-quota=200000'));
    if(file==='verify.sh')assert(producer.includes('docker run --memory 1g --cpus 1'));
  }
});
test('capacity configuration uses only the owned inner manager and refuses foreign fixture settings before IO',async()=>{
  const f=platform();await fixture.configureRunner(f.candidate);
  assert(f.calls.filter(call=>call.inner).every(call=>call.inner[0]==='exec'&&call.inner.includes('runner_docker_1')));
  assert(!f.calls.some(call=>call.call));
  const write=f.calls.find(call=>call.options?.input)?.options.input,config=toml(write);
  assert.equal(config.concurrent,2);assert.equal(config.runners[0].docker.memory,'2g');assert.equal(config.runners[0].docker.cpus,'1');
  assert.equal(config.runners[0].token,'retained-test-token');assert.equal(config.runners[0].url,'http://gitlab/');
  assert(config.runners[0].docker.volumes.includes(fixture.TRUST+':'+fixture.JOB_TRUST+':ro'));
  const foreign=platform();foreign.candidate.spec.guidedPreviewAcceptance=false;
  await assert.rejects(()=>fixture.configureRunner(foreign.candidate),/owned-platform/);assert.equal(foreign.calls.length,0);
  const conflict=platform();conflict.candidate.inner=async()=>runner.replace('concurrent = 1','concurrent = 3');
  await assert.rejects(()=>fixture.configureRunner(conflict.candidate),/runner-capacity-conflict/);
  assert(!conflict.calls.some(call=>call.rails||call.options?.input));
});
test('trust setup remains inside the owned daemon and installs public union trust without disabling validation',async()=>{
  const f=platform();await fixture.prepare(f.candidate,f.authority,f.dependencies);
  for(const call of f.calls.filter(call=>call.call)){
    assert.equal(call.call[0],'exec');assert.equal(call.call[2],f.candidate.daemon);
    assert(!call.call.includes('--privileged'));assert(!call.call.includes('docker.sock'));
    assert(!call.options.input.includes('fixture-private-bootstrap-input'));
  }
  const trust=f.calls.find(call=>call.input?.root);
  assert(!trust.node.includes('appendFileSync'));
  assert(trust.node.includes('publicBundle.trimEnd()'));assert(trust.node.includes('certificate.verify(certificate.publicKey)'));
  assert(!trust.node.includes('rejectUnauthorized:false'));
  assert(!f.calls.some(call=>JSON.stringify(call).includes('NODE_TLS_REJECT_UNAUTHORIZED')));
});
test('restored daemon recreates the same public trust path before jobs resume',async()=>{
  const f=platform();await fixture.restoreTrust(f.candidate,f.dependencies);
  assert.deepEqual(f.stages,['guided-preview-restored-public-trust']);
  assert(f.calls.some(call=>call.call?.at(-1)===fixture.TRUST));
  assert(!f.calls.some(call=>call.issue||call.rails||call.inner?.includes('record-source-installation.js')));
});
test('supplementary hashed trust preserves the exact public CA gate and supports verified native Node TLS',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'guided-trust-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const certificate=path.join(directory,'ca.pem'),key=path.join(directory,'ca.key');
  const result=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=Owned fixture root',
    '-addext','basicConstraints=critical,CA:TRUE','-addext','subjectAltName=DNS:fixture.local','-keyout',key,'-out',certificate],{stdio:'ignore'});
  assert.equal(result.status,0);
  const root=fs.readFileSync(certificate,'utf8'),bundle=fs.readFileSync(path.join(__dirname,'../../infrastructure/ca/cacert-2026-10-20.crt'),'utf8');
  const hash=spawnSync('openssl',['x509','-subject_hash','-noout'],{input:root,encoding:'utf8'});
  assert.equal(hash.status,0);const subjectHash=hash.stdout.trim();
  const publicBundleSha256=require('../../infrastructure/gitlab/security-release.json').jobCaBundleSha256;
  const anchors=path.join(directory,'anchors'),empty=path.join(directory,'empty');fs.mkdirSync(anchors);fs.mkdirSync(empty);
  const canonical=path.join(anchors,'ca-certificates.crt');fs.writeFileSync(canonical,bundle);
  fs.symlinkSync('existing-unrelated-anchor.pem',path.join(anchors,subjectHash+'.0'));
  fixture.installAnchor({root,subjectHash,publicBundleSha256,directory:anchors});
  assert.equal(fs.readFileSync(canonical,'utf8'),bundle);
  const link=fs.readlinkSync(path.join(anchors,subjectHash+'.1'));assert(link.startsWith('guided-preview-'));
  fixture.installAnchor({root,subjectHash,publicBundleSha256,directory:anchors});
  assert(!fs.existsSync(path.join(anchors,subjectHash+'.2')),'repeat installation retains the exact anchor');
  const server=require('node:https').createServer({cert:root,key:fs.readFileSync(key)},(_request,response)=>response.end('verified'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const check=path.resolve(__dirname,'../../apps/bootstrapper/dist/modules/host-bootstrap/caVerification.service.js');
  const program="const proof=new (require(process.argv[1]).CaVerificationService)().system(process.cwd());require('https').get({hostname:'fixture.local',port:Number(process.argv[2]),lookup:(_host,options,done)=>options.all?done(null,[{address:'127.0.0.1',family:4}]):done(null,'127.0.0.1',4)},response=>{response.resume();response.on('end',()=>process.stdout.write(JSON.stringify({...proof,status:response.statusCode})));}).on('error',error=>{process.stderr.write(error.code||'tls-failed');process.exitCode=1;});";
  const run=certDirectory=>new Promise(resolve=>{
    const env={...process.env,NODE_OPTIONS:'--use-openssl-ca',SSL_CERT_FILE:canonical,SSL_CERT_DIR:certDirectory};delete env.NODE_EXTRA_CA_CERTS;
    const child=spawn(process.execPath,['-e',program,check,String(server.address().port)],{env,cwd:path.resolve(__dirname,'../..'),stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
    child.stdout.on('data',part=>stdout+=part);child.stderr.on('data',part=>stderr+=part);child.on('close',code=>resolve({code,stdout,stderr}));
  });
  const trusted=await run(anchors);assert.equal(trusted.code,0,trusted.stderr);
  const proof=JSON.parse(trusted.stdout);assert.equal(proof.status,200);assert.equal(proof.bundleSha256,publicBundleSha256);
  assert(proof.systemCertificates>50&&proof.nodeCertificates>50);
  const untrusted=await run(empty);assert.equal(untrusted.code,1,'removing supplementary trust must reject the fixture TLS issuer');
  fs.appendFileSync(canonical,'altered');assert.throws(()=>fixture.installAnchor({root,subjectHash,publicBundleSha256,directory:anchors}));
});
test('invalid fixture ownership/settings fail before mutations and bootstrap private temporaries are removed on failure',async()=>{
  for(const change of [
    f=>{f.candidate.spec.fullAcceptance=false;},
    f=>{f.candidate.spec.sourceTree='invalid';},
    f=>{f.candidate.spec.guidedPreviewSettings.beta.host='live.example.com';},
    f=>{f.authority.original={};},
    f=>{f.authority.ready=false;},
  ]){
    const f=platform();change(f);await assert.rejects(()=>fixture.prepare(f.candidate,f.authority,f.dependencies));assert.equal(f.calls.length,0);
  }
  const registration=platform();
  registration.dependencies.waitForRegistration=async()=>{throw Error('registration-incomplete');};
  await assert.rejects(()=>fixture.prepare(registration.candidate,registration.authority,registration.dependencies),/registration-incomplete/);
  assert.equal(registration.calls.length,0,'registration failure must precede certificate writes and GitLab recreation');
  const f=platform(),original=f.candidate.inner;
  f.candidate.inner=async(args,options)=>{
    if(args.some(value=>value.endsWith('/openssl')))throw Error('issuance-bootstrap-failed');return original(args,options);
  };
  await assert.rejects(()=>fixture.prepare(f.candidate,f.authority,f.dependencies),/issuance-bootstrap-failed/);
  assert(f.calls.some(call=>call.inner?.includes('rm')&&call.inner.includes('/tmp/.guided-bootstrap-key')));
  assert(!f.calls.some(call=>call.issue));
});
test('additional ACME SANs stay within the disposable DNS namespace',()=>{
  assert(acme.issuanceDomains(['gitlab.candidate.test','wizard.candidate.test']).includes('gitlab.candidate.test'));
  for(const domains of [['live.example.com'],['*.candidate.test'],['127.0.0.1'],['https://gitlab.candidate.test']])assert.throws(()=>acme.issuanceDomains(domains),/owned-certificate-domains/);
});
for(const sourceLayout of ['system-monorepo-v1','system-monorepo-v2']) test('binding proof validates '+sourceLayout+' and stopped Beta identity without configuration disclosure',async t=>{
  const state=require('../../apps/bootstrapper/dist/modules/project-lifecycle/state'),binding=require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
  const operation='a'.repeat(48),source='b'.repeat(40),image='sha256:'+'c'.repeat(64),hash=value=>require('crypto').createHash('sha256').update(value).digest('hex');
  const settings={review:{enabled:false},beta:{enabled:true,host:'beta.candidate.test'}};
  const stopped={...state.record({action:'deploy',kind:'beta',delivery:'system',projectId:7,pipelineId:20,jobId:40,sourceCommit:source,mrIid:0,operation},settings.beta.host,'registry.candidate.test/root/wizard@'+image),state:'stopped'};
  const environment={phase:'ready',managementMode:'system-monorepo',operation,controller:'system_bootstrapper_1',settings,systemSource:{id:7,path:'root/wizard',namespaceId:4,defaultBranch:'main'},deployments:{beta:{tombstone:stopped,lastPipelineId:20,stoppedThroughPipelineId:20}}};
  const receipt={repository:{id:7,namespaceId:4,path:'root/wizard',defaultBranch:'main'},wizardWorkflow:{environments:environment}};
  const spec={sourceLayout,sourceRevision:source,sourceTree:'e'.repeat(40),wizardSourceTree:'d'.repeat(40)};
  if(sourceLayout==='system-monorepo-v2'){
    environment.sourceLayout=sourceLayout;
    Object.assign(environment.systemSource,spec);
  }
  const selected={version:2,sourceLayout,mrIid:0,operation,projectId:7,projectPath:'root/wizard',namespaceId:4,defaultBranch:'main',pipelineId:20,candidateJobId:30,sourceCommit:source,wizardSourceTree:'d'.repeat(40),helperImage:image,wizardImageId:image,wizardImageRef:'registry.candidate.test/root/wizard@'+image,wizardProjectId:7,wizardProjectPath:'root/wizard',wizardDefaultBranch:'main',environmentHash:binding.environmentHash(environment)};
  let current=receipt;
  const execute=async(_candidate,action,input)=>vm.runInNewContext('('+action.toString()+')',{require(name){
    if(name==='/system/dist/modules/project-workflow/projectWorkflow')return {readReceipt:()=>current};
    if(name==='/system/dist/modules/project-lifecycle/systemBetaBinding')return binding;
    if(name==='/system/dist/modules/project-lifecycle/state')return state;
    if(name==='fs')return {readFileSync:file=>file.endsWith('.system-beta.json')?JSON.stringify(selected):'retained configuration'};return require(name);
  }})(input);
  const result=await fixture.bindingProof({spec}, {node:execute});assert.equal(result.projectId,7);assert.equal(result.receiptSha256,hash(JSON.stringify(receipt)));
  for(const mutate of [r=>r.wizardWorkflow.environments.deployments.beta.pending={},r=>r.wizardWorkflow.environments.deployments.beta.tombstone.operation='f'.repeat(48),r=>r.wizardWorkflow.environments.settings.review.enabled=true,r=>r.wizardWorkflow.environments.deployments.beta.lastPipelineId=0]){
    current=JSON.parse(JSON.stringify(receipt));mutate(current);await assert.rejects(()=>fixture.bindingProof({spec}, {node:execute}));
  }
  if(sourceLayout==='system-monorepo-v2'){
    current=receipt;
    selected.wizardSourceTree='f'.repeat(40);
    await assert.rejects(()=>fixture.bindingProof({spec}, {node:execute}));
  }
});

test('v2 installation verifies its packaged Wizard tree before recording the source',async()=>{
  const f=platform();
  const spec=f.candidate.spec;
  spec.sourceLayout='system-monorepo-v2';
  const expected={sourceLayout:spec.sourceLayout,sourceRevision:spec.sourceRevision,sourceTree:spec.sourceTree,wizardSourceTree:spec.wizardSourceTree};
  const snapshot={...expected,cliArtifact:{sourceTree:spec.sourceTree}};
  const fixtureNode=f.dependencies.node;
  let verified=false;
  f.dependencies.node=async(candidate,action,input)=>{
    if(!action.toString().includes('snapshot.json'))return fixtureNode(candidate,action,input);
    assert.deepEqual(input,expected);
    vm.runInNewContext('('+action.toString()+')',{
      require(name){
        if(name==='fs')return {readFileSync:()=>JSON.stringify(snapshot)};
        if(name.endsWith('/wizardSource.service'))return {validate:value=>value};
        throw Error('unexpected fixture dependency');
      },
    })(JSON.parse(JSON.stringify(input)));
    verified=true;
  };
  const inner=f.candidate.inner;
  f.candidate.inner=(args,options)=>{
    if(args.includes('/system/dist/modules/lifecycle/sourceInstallationEntry.js'))assert(verified);
    return inner(args,options);
  };
  await fixture.prepare(f.candidate,f.authority,f.dependencies);
  assert(verified);

  verified=false;
  f.calls.length=0;
  snapshot.wizardSourceTree='f'.repeat(40);
  await assert.rejects(fixture.prepare(f.candidate,f.authority,f.dependencies));
  assert(!f.calls.some(call=>call.inner?.includes('/system/dist/modules/lifecycle/sourceInstallationEntry.js')));
});
