const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {containerId,containerRow}=require('./docker-cleanup-contract-fixture');
const {ContainerCheckService}=require('../../apps/bootstrapper/dist/modules/ci/containerCheck.service');
const {ManagedChildProcess}=require('../../apps/bootstrapper/dist/common/runtime/managedChild');
function fixture(t, browser=false){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'container-check-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const context=path.join(root,browser?'.wizard-browser-context':'.test-context');fs.mkdirSync(context);
 fs.writeFileSync(path.join(context,'context.tar'),'archive');
 fs.writeFileSync(path.join(context,'sha256'),createHash('sha256').update('archive').digest('hex'));
 fs.writeFileSync(path.join(context,'revision'),'a'.repeat(40));
 fs.writeFileSync(path.join(context,'manifest.json'),JSON.stringify({revision:'a'.repeat(40)}));
 return {root,env:{CI_SERVER_URL:'https://gitlab.example.test',CI_PROJECT_ID:'1',CI_JOB_ID:'2',CI_COMMIT_SHA:'a'.repeat(40)}};
}
test('isolated checks pass only component selection into a socket-free child',async t=>{
 const {root,env}=fixture(t),calls=[];
 const adapter={async run(binary,args,options){calls.push({args,options});return args[0]==='wait'?'0':'';}};
 await new ContainerCheckService(adapter).execute('isolated',root,env,'sync');
 const create=calls.find(c=>c.args.includes('create')).args;
 assert.equal(create.at(-1),'sync');assert.equal(create[create.indexOf('--network')+1],'none');
 assert.equal(create.includes('--volume'),false);assert.equal(create.includes('--privileged'),false);
 assert.ok(calls.find(c=>c.args[0]==='build').options.inputFile.endsWith('/context.tar'));
 assert.equal(calls.filter(c=>c.args[1]==='ls').length,4);
});
test('only the current bootstrapper component selects the offline SSH guest target',async t=>{
 const {root,env}=fixture(t),calls=[];
 const adapter={async run(binary,args){calls.push(args);return args[0]==='wait'?'0':'';}};
 const check=new ContainerCheckService(adapter);
 await check.execute('isolated',root,env,'bootstrapper');
 assert(!calls.find(args=>args[0]==='build').includes('--target'));
 const app=path.join(root,'apps/bootstrapper');
 fs.mkdirSync(app,{recursive:true});
 fs.writeFileSync(path.join(app,'package.json'),'{}');
 fs.writeFileSync(path.join(root,'.test-context/manifest.json'),JSON.stringify({
  revision:env.CI_COMMIT_SHA,sourceLayout:'system-monorepo-v2'
 }));
 for(const component of ['bootstrapper','sync']){
  calls.length=0;
  await check.execute('isolated',root,env,component);
  const build=calls.find(args=>args[0]==='build'), create=calls.find(args=>args.includes('create'));
  if(component==='bootstrapper'){
   assert.equal(build[build.indexOf('--target')+1],'isolated-backup-ssh');
   assert.equal(create[create.indexOf('--memory')+1],'2g');
   assert.equal(create[create.indexOf('--cpus')+1],'2');
  }else assert(!build.includes('--target'));
  assert.equal(create[create.indexOf('--network')+1],'none');
  for(const flag of ['--device','--privileged','--mount','--cap-add'])assert(!create.includes(flag));
 }
});
test('collision refuses build and does not clean existing resources',async t=>{
 const {root,env}=fixture(t),calls=[];
 await assert.rejects(new ContainerCheckService({async run(binary,args){calls.push(args);return 'system-tests-1-2';}})
  .execute('isolated',root,env,'sync'),/already-exists/);
 assert.equal(calls.length,1);
});
test('build failure retains redacted stderr and the original status while cleaning',async t=>{
 const {root,env}=fixture(t),calls=[],failure=Error('build-exit-two');
 env.CI_JOB_TOKEN='private-job-token';
 const printed=[],previous=console.error;console.error=value=>printed.push(value);t.after(()=>{console.error=previous;});
 const adapter={async run(binary,args,options){calls.push(args);
  if(args[0]==='build'){
   const bytes=Buffer.from('Compiler 한국어: missing module\nprivate-job-token https://user:password@example.invalid/\n');
   options.output(bytes.subarray(0,14));options.output(bytes.subarray(14));throw failure;
  }return '';
 }};
 await assert.rejects(new ContainerCheckService(adapter).execute('isolated',root,env,'sync'),e=>e===failure);
 const log=fs.readFileSync(path.join(root,'test-results/cleanup/build.log'),'utf8');
 assert.match(log,/Compiler 한국어: missing module/);assert.match(log,/\[REDACTED\]/);
 assert.equal(log.includes('private-job-token'),false);assert.equal(log.includes('user:password'),false);
 assert.equal(printed.join('').includes('private-job-token'),false);
 assert.equal(calls.some(args=>args.includes('create')),false);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'test-results/cleanup/on-exit.json'))).status,'passed');
 // Exercise the real process adapter stopping mid-credential at its byte bound.
 const native=new ManagedChildProcess(),limit=1024*1024;
 const bounded={async run(binary,args,options){if(args[0]==='build')return native.run(process.execPath,['-e',
  'process.stdout.write("x".repeat('+String(limit-env.CI_JOB_TOKEN.length+1)+')+process.env.CI_JOB_TOKEN.slice(0,-1));setTimeout(()=>process.stdout.write(process.env.CI_JOB_TOKEN.slice(-1)),100);'
 ],options);return '';}};
 await assert.rejects(new ContainerCheckService(bounded).execute('isolated',root,env,'sync'));
 const boundedLog=fs.readFileSync(path.join(root,'test-results/cleanup/build.log'),'utf8');
 assert.equal(boundedLog.includes(env.CI_JOB_TOKEN.slice(0,-1)),false);
 assert.ok(Buffer.byteLength(boundedLog)<=limit);
 assert.equal(printed.join('').includes(env.CI_JOB_TOKEN.slice(0,-1)),false);
});
test('failed browser wait still exports reports and retains original failure',async t=>{
 const {root,env}=fixture(t,true),calls=[],failure=Error('wait-lost');
 const adapter={async run(binary,args,options){calls.push({args,options});if(args[0]==='wait')throw failure;return '';}};
 await assert.rejects(new ContainerCheckService(adapter).execute('wizard-browser',root,env,'run'),e=>e===failure);
 assert.equal(calls.find(c=>c.args[0]==='build').options.timeout,null);
 assert.equal(calls.find(c=>c.args[0]==='wait').options.timeout,null);
 const copy=calls.find(c=>c.args[0]==='cp');assert.ok(copy);assert.equal(copy.options.signal,undefined);
 assert.match(fs.readFileSync(path.join(root,'test-results/wizard-browser/junit.xml'),'utf8'),/failures="1"/);
});
test('successful browser process without report is a failure',async t=>{
 const {root,env}=fixture(t,true);
 await assert.rejects(new ContainerCheckService({async run(binary,args){return args[0]==='wait'?'0':'';}})
  .execute('wizard-browser',root,env,'run'),/missing-junit/);
});
test('nonzero component and browser exits name the selected check',async t=>{
 for (const [kind,selection,operation] of [['isolated','sync','isolated-sync'],['wizard-browser','run','wizard-browser']]) {
  const {root,env}=fixture(t,kind==='wizard-browser');
  const adapter={async run(binary,args){return args[0]==='wait'?'6':'';}};
  await assert.rejects(new ContainerCheckService(adapter).execute(kind,root,env,selection),
   error=>error.status===6 && error.diagnostic().operation===operation);
 }
});
test('cleanup verifies all ownership labels before removal',async t=>{
 const {root,env}=fixture(t),calls=[];
 const adapter={async run(binary,args){calls.push(args);
  if(args[1]==='ls')return args[0]==='container'?containerId:'';
  if(args[1]==='inspect')return containerRow(env,'system-tests-1-2',{'org.system-bootstrapper.test-job':'2'});return '';
 }};
 await assert.rejects(new ContainerCheckService(adapter).execute('isolated',root,env,'cleanup'),/current-job-unverified/);
 assert.equal(calls.some(args=>args[1]==='rm'),false);
});
test('invalid identities and stale, damaged or missing archives fail before Docker',async t=>{
 const {root,env}=fixture(t);let calls=0;
 const service=new ContainerCheckService({async run(){calls++;return '';}});
 for(const override of [{CI_JOB_ID:'../foreign'},{CI_COMMIT_SHA:'b'.repeat(40)}])
  await assert.rejects(service.execute('isolated',root,{...env,...override},'sync'));
 fs.writeFileSync(path.join(root,'.test-context/sha256'),'0'.repeat(64));
 await assert.rejects(service.execute('isolated',root,env,'sync'),/checksum/);
 fs.rmSync(path.join(root,'.test-context/context.tar'));
 await assert.rejects(service.execute('isolated',root,env,'sync'));
 assert.equal(calls,0);
});
test('daemon errors and cleanup failures remain failures; primary error wins',async t=>{
 const {root,env}=fixture(t);
 await assert.rejects(new ContainerCheckService({async run(){throw Error('daemon-offline');}})
  .execute('isolated',root,env,'cleanup'),/daemon-offline/);
 for(const waitFails of [false,true]){
  let started=false;
  const primary=Error('original-wait-failure');
  const adapter={async run(binary,args){
   if(args[0]==='start')started=true;
   if(args[0]==='wait'){if(waitFails)throw primary;return '0';}
   if(args[1]==='ls'&&started)throw Error('cleanup-unavailable');
   return '';
  }};
  await assert.rejects(new ContainerCheckService(adapter).execute('isolated',root,env,'sync'),
   error=>waitFails ? error===primary : error.message==='cleanup-unavailable');
 }
});
test('browser image retains reviewed trust and the full native browser suite',()=>{
 const dockerfile=fs.readFileSync(path.join(__dirname,'../wizard-browser.Dockerfile'),'utf8');
 assert.ok(dockerfile.includes('playwright install-deps chromium')&&dockerfile.includes('playwright install chromium'));
 assert.ok(dockerfile.includes('ENV NODE_OPTIONS=--use-openssl-ca'));
 const bundle=dockerfile.indexOf('sha256sum -c -'),install=dockerfile.indexOf('RUN npm --prefix apps/bootstrapper ci');
 assert.ok(bundle>=0&&install>bundle,'reviewed CA validation must precede dependency installation');
 const dependencies=dockerfile.indexOf('playwright install-deps chromium');
 const refresh=dockerfile.indexOf('system-bootstrapper host-bootstrap refresh-ca --checkout /candidate',dependencies);
 const checked=dockerfile.indexOf('system-bootstrapper host-bootstrap ca-check --checkout /candidate',refresh);
 const browser=dockerfile.indexOf('playwright install chromium',dependencies);
 assert.ok(dependencies>=0&&refresh>dependencies&&checked>refresh&&browser>checked,'dependency trust changes must be replaced and verified before browser installation');
 assert.ok(dockerfile.includes('"browser-suite"')&&dockerfile.includes('--reporter=list,html,junit'));
 assert.equal(dockerfile.includes('--grep'),false);
});
test('candidate image uses the same lifecycle and invokes typed runtime validation',async t=>{
 const {root,env}=fixture(t);fs.renameSync(path.join(root,'.test-context'),path.join(root,'.candidate-context'));
 const calls=[];
 const adapter={async run(binary,args,options){calls.push({args,options});
  if(args[0]==='wait')return '0';
  if(args[0]==='image'&&args[1]==='inspect')return 'sha256:'+'c'.repeat(64);
  return '';
 }};
 await new ContainerCheckService(adapter).execute('candidate-image',root,env,'run');
 assert.equal(calls.find(c=>c.args.includes('create')).options.timeout,null);
 assert.equal(calls.find(c=>c.args[0]==='start').options.timeout,null);
 const create=calls.find(c=>c.args.includes('create')).args;
 assert.equal(create[create.indexOf('--entrypoint')+1],'node');
 assert.equal(create[create.indexOf('--memory')+1],'1g');
 assert.equal(create.at(-2),'candidate-runtime');
 assert.equal(calls.some(c=>c.args[0]==='cp'),false);
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'test-results/candidate-image/image.json'))).revision,env.CI_COMMIT_SHA);
 assert.match(fs.readFileSync(path.join(root,'test-results/candidate-image/junit.xml'),'utf8'),/failures="0"/);
});

test('candidate preparation reports its operation on stderr and preserves its failure status',()=>{
 const result=spawnSync(process.execPath,[path.join(__dirname,'../e2e/prepare-images.js')],{
  encoding:'utf8',env:{CI_PROJECT_ID:'private-project/invalid',CI_JOB_TOKEN:'private-job-token',PATH:''},
 });
 assert.ifError(result.error);
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.equal(result.stderr,
  'Candidate image preparation operation: verify-candidate-context\n'+
  'Candidate image preparation failed: candidate-preparation-failed; see public build log. Operation: verify-candidate-context.\n');
});

test('candidate preparation retains only the fixed public-upgrade source failure codes',()=>{
 const {preparationFailure}=require('../e2e/prepare-images');
 for(const code of ['public-upgrade-source-archive-failed','public-upgrade-source-cleanup-failed']){
  const error=Object.assign(Error(code),{stderr:'private path and credentials'});
  assert.equal(preparationFailure(error),'Candidate image preparation failed: '+code+'; see public build log.');
  assert.equal(preparationFailure(Error(code+' private details')),
   'Candidate image preparation failed: candidate-preparation-failed; see public build log.');
 }
});

test('managed candidate preparation retains a private bounded failure receipt',t=>{
 const {root,env}=fixture(t);
 const report=path.join(root,'test-results/successor');
 const receipt=path.join(report,'image-preparation-2-failure.json');
 const script=path.join(root,'tests/e2e/prepare-images.js');
 fs.mkdirSync(path.dirname(script),{recursive:true});
 fs.copyFileSync(path.join(__dirname,'../e2e/prepare-images.js'),script);
 fs.mkdirSync(path.join(root,'apps/bootstrapper'),{recursive:true});
 fs.symlinkSync(path.resolve(__dirname,'../../apps/bootstrapper/dist'),path.join(root,'apps/bootstrapper/dist'));
 const securityRelease='infrastructure/gitlab/security-release.json';
 fs.mkdirSync(path.join(root,path.dirname(securityRelease)),{recursive:true});
 fs.copyFileSync(path.resolve(__dirname,'../..',securityRelease),path.join(root,securityRelease));
 fs.mkdirSync(report,{recursive:true});
 const execute=override=>{
  // The absent candidate context fails before any native tools are called.
  const result=spawnSync(process.execPath,[script],{encoding:'utf8',env:{
   ...env,PATH:'',GITLAB_CI:'true',CI_PIPELINE_ID:'3',CI_JOB_TOKEN:'private-job-token',
   SYSTEM_DISPOSABLE_CANDIDATE:'I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION',...override,
  }});
  assert.ifError(result.error);
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.match(result.stderr,/failed: candidate-preparation-failed; .* Operation: verify-candidate-context\./);
  assert.doesNotMatch(result.stderr,/private-job-token|ENOENT/);
  return result.stderr;
 };
 const unavailable='Candidate image preparation failure report unavailable.\n';
 for(const override of [{GITLAB_CI:'false'},{SYSTEM_DISPOSABLE_CANDIDATE:''},{CI_JOB_ID:'../foreign'}]){
  assert(!execute(override).includes(unavailable));
 }
 assert.deepEqual(fs.readdirSync(report),[]);
 assert(!execute().includes(unavailable));
 assert.equal(fs.statSync(receipt).mode&0o777,0o600);
 const retained=fs.readFileSync(receipt,'utf8');
 assert.deepEqual(JSON.parse(retained),
  {operation:'verify-candidate-context',code:'candidate-preparation-failed'});
 assert(execute().endsWith(unavailable));
 assert.equal(fs.readFileSync(receipt,'utf8'),retained);

 fs.unlinkSync(receipt);
 const foreign=path.join(root,'foreign');
 fs.writeFileSync(foreign,'do not overwrite');
 fs.symlinkSync(foreign,receipt);
 assert(execute().endsWith(unavailable));
 assert.equal(fs.readFileSync(foreign,'utf8'),'do not overwrite');
 assert(fs.lstatSync(receipt).isSymbolicLink());
});

test('v2 Wizard browser job builds the standalone app from its verified archive in the same job',async t=>{
 const {root,env}=fixture(t,true),calls=[];
 env.CI_JOB_STARTED_AT='2026-11-27T12:00:00Z';
 const metadata={version:'2.1.0',revision:env.CI_COMMIT_SHA,createdAt:'2026-11-27T12:00:00.000Z',buildId:env.CI_JOB_ID};
 const labels={
  'org.opencontainers.image.version':metadata.version,
  'org.opencontainers.image.revision':metadata.revision,
  'org.opencontainers.image.created':metadata.createdAt,
  'org.system-bootstrapper.build-id':metadata.buildId,
 };
 const image='sha256:'+'c'.repeat(64);
 fs.mkdirSync(path.join(root,'apps/bootstrapper'),{recursive:true});
 fs.writeFileSync(path.join(root,'apps/bootstrapper/package.json'),'{}');
 fs.writeFileSync(path.join(root,'.wizard-browser-context/manifest.json'),JSON.stringify({revision:env.CI_COMMIT_SHA,sourceLayout:'system-monorepo-v2'}));
 const adapter={async run(binary,args,options){
   calls.push({binary,args,options});
   if(binary==='git'){
    assert.deepEqual(args,['show',env.CI_COMMIT_SHA+':VERSION']);
    assert.equal(options.cwd,root);
    return metadata.version+'\n';
   }
   if(binary==='tar'){
    const staged=path.join(args.at(-1),'apps/wizard');
    fs.mkdirSync(staged,{recursive:true});
    fs.writeFileSync(path.join(staged,'Dockerfile'),'FROM scratch\n');
   }
   if(args[0]==='build'&&args.at(-1).endsWith('/source/apps/wizard')){
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(args.at(-1),'.wizard-build-input.json'))),metadata);
    assert.equal(fs.readFileSync(path.join(args.at(-1),'Dockerfile'),'utf8'),'FROM scratch\n');
   }
   if(args[0]==='wait') return '0';
   if(args[0]==='image'&&args[1]==='inspect'){
    return args[3]==='{{json .Config.Labels}}'?JSON.stringify(labels):image;
   }
   if(args[0]==='run'){
    assert.deepEqual(args.slice(-3),['cat',image,'/usr/share/nginx/html/wizard-build.json']);
    return JSON.stringify(metadata);
   }
   if(args[0]==='cp') fs.writeFileSync(path.join(root,'test-results/wizard-browser/junit.xml'),'<testsuite/>');
   return '';
 }};
 await new ContainerCheckService(adapter).execute('wizard-browser',root,env,'run');
 const builds=calls.filter(call=>call.args[0]==='build');
 assert.equal(builds.length,2);
 const standalone=builds[1];
 assert(standalone.args.includes('system-wizard-standalone:ci-1-2'));
 assert(standalone.args.at(-1).endsWith('/source/apps/wizard'));
 assert.equal(standalone.args[standalone.args.indexOf('-f')+1],standalone.args.at(-1)+'/Dockerfile');
 assert(calls.find(call=>call.binary==='tar').args[1].endsWith('/.wizard-browser-context/context.tar'));
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'test-results/wizard-browser/standalone-image.json'))),
  {revision:env.CI_COMMIT_SHA,sourceLayout:'system-monorepo-v2',imageId:image,metadata});
 for(const [key,value] of Object.entries(labels))assert(standalone.args.includes(key+'='+value));
});
