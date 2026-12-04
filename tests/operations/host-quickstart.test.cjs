'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {QuickstartService}=require('../../apps/bootstrapper/dist/modules/host-bootstrap/quickstart.service');
const {hash,integrity}=require('../../apps/bootstrapper/dist/modules/release/npmIdentity');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'quickstart-native-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source={repository:'https://github.com/example/system.git',revision:'a'.repeat(40),tree:'b'.repeat(40),sourceLayout:'system-monorepo-v1',wizardSourceTree:'c'.repeat(40)};
 const receipt={format:'system-cli-source-v1',name:'@systembootstrapper/cli',version:'2.0.0',sourceRevision:source.revision,sourceTree:source.tree,pipelineId:1,packageJobId:2,filename:'systembootstrapper-cli-2.0.0.tgz',sha256:hash(Buffer.from('x')),integrity:integrity(Buffer.from('x'))};
 const value={format:'system-accepted-release-v1',version:'2.0.0',source,quickstart:{cli:receipt},acceptance:{requiredChecksPassed:true,controllerWizardSameAttempt:true},images:Object.fromEntries(['controller','wizard'].map(role=>[role,{reference:'example/'+role+'@sha256:'+'d'.repeat(64)}]))};
 const manifest=path.join(root,'release.json'),checkout=path.join(root,'checkout'),pkg=path.join(root,'package');
 fs.writeFileSync(manifest,JSON.stringify(value),{mode:0o600});for(const name of ['dist','node_modules','assets']){fs.mkdirSync(path.join(pkg,name),{recursive:true});fs.writeFileSync(path.join(pkg,name,'accepted'),'exact');}
 // Exercise the actual package policy's relative dependencies after placement,
 // rather than accepting a checkout whose entrypoints cannot load their assets.
 fs.cpSync(path.join(__dirname,'../../apps/bootstrapper/dist'),path.join(pkg,'dist'),{recursive:true});
 return {root,source,value,manifest,checkout,pkg};
}
function checkoutMetadata(f,nested=false) {
 const metadata=nested?path.join(f.checkout,'apps/bootstrapper'):f.checkout;
 fs.mkdirSync(metadata,{recursive:true,mode:0o755});
 fs.writeFileSync(path.join(metadata,'package.json'),JSON.stringify({
   name:'@systembootstrapper/cli',version:f.value.version,bin:{'system-bootstrapper':'dist/cli/main.js'},
 }));
 fs.writeFileSync(path.join(f.checkout,'VERSION'),f.value.version+'\n');
}
function checkoutGit(f,args) {
 if(args.includes('--show-toplevel'))return f.checkout;
 if(args.includes('--absolute-git-dir'))return path.join(f.checkout,'.git');
 return undefined;
}
test('accepted source verified before runtime placement and native install, followed by real readiness contract',async t=>{
 const f=fixture(t),calls=[];
 const child={async run(binary,args){calls.push([binary,...args]);if(args.includes('clone')){fs.mkdirSync(path.join(f.checkout,'.git'),{recursive:true});checkoutMetadata(f);}const checkout=checkoutGit(f,args);if(checkout!==undefined)return checkout;if(args.includes('HEAD^{tree}'))return f.source.tree;if(args.includes('ls-tree'))return `040000 tree ${f.source.wizardSourceTree}\twizard`;if(args.includes('HEAD'))return f.source.revision;return '';}};
 const installer={async install(args,checkout){calls.push(['install']);assert.equal(checkout,f.checkout);assert.equal(args.releaseMetadata,f.manifest);for(const name of ['dist','node_modules','assets'])assert.equal(fs.readFileSync(path.join(checkout,name,'accepted'),'utf8'),'exact');const policy=require(path.join(checkout,'dist/modules/release/lifecyclePolicy.js')).lifecyclePolicy();assert.equal(typeof policy.validateAuthority,'function');assert(policy.stagesV2.includes('system-beta-native-deploy'));}};
 const requests=[];const service=new QuickstartService(child,{async install(){calls.push(['ubuntu']);}},installer,f.pkg,async url=>{requests.push(url);return new Response(url.endsWith('configuration')?'<html>fixture</html>':'',{status:url.endsWith('configuration')?200:401});},{async check(){}});
 await service.install(f.checkout,f.manifest,{});
 assert.equal(calls[0][0],'ubuntu');assert.equal(calls.at(-1)[0],'install');assert.equal(requests.length,2);
 assert(calls.filter(row=>row.includes('clone')||row.includes('checkout')).every(row=>row.includes('core.hooksPath=/dev/null')));
});
test('wrong accepted tree leaves checkout for inspection without placing runtime or starting installation',async t=>{
 const f=fixture(t);let installed=false;
 const child={async run(binary,args){if(args.includes('clone')){fs.mkdirSync(path.join(f.checkout,'.git'),{recursive:true});checkoutMetadata(f);}const checkout=checkoutGit(f,args);if(checkout!==undefined)return checkout;if(args.includes('HEAD'))return f.source.revision;return 'wrong';}};
 const service=new QuickstartService(child,{async install(){}},{async install(){installed=true;}},f.pkg,undefined,{async check(){}});
 await assert.rejects(service.install(f.checkout,f.manifest,{}),/source tree mismatch/);
 assert.equal(installed,false);assert(!fs.existsSync(path.join(f.checkout,'dist')));
});
test('mismatched CLI source refuses all host mutations',async t=>{
 const f=fixture(t);f.value.quickstart.cli.sourceRevision='e'.repeat(40);fs.writeFileSync(f.manifest,JSON.stringify(f.value));let mutated=false;
 const service=new QuickstartService(undefined,{async install(){mutated=true;}});
 await assert.rejects(service.install(f.checkout,f.manifest,{}),/same-source/);assert.equal(mutated,false);
});
test('readiness rejects unauthenticated sync and respects cancellation',async()=>{
 const service=new QuickstartService(undefined,undefined,undefined,undefined,async()=>new Response('<html>',{status:200}));
 await assert.rejects(service.ready(undefined,5),/readiness timed out/);
 const abort=new AbortController();abort.abort(new Error('cancelled'));await assert.rejects(service.ready(abort.signal),/cancelled/);
});

test('public bootstrap verifies accepted artifact before handing off to Nest',async t=>{
 const shell=fs.readFileSync(path.join(__dirname,'../../infrastructure/quickstart/quickstart.sh'),'utf8');
 const source=shell.split("<<'SYSTEM_QUICKSTART_JS'\n")[1].split('\nSYSTEM_QUICKSTART_JS')[0];
 const quick=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const original=global.fetch;
 const artifact=Buffer.from('bundled accepted CLI');
 const tag='v2.0.0',repo='https://github.com/kihyoun/system',base=repo+'/releases/download/'+tag+'/';
 const value={format:'system-accepted-release-v1',tag,version:'2.0.0',platform:'linux/amd64',acceptance:{requiredChecksPassed:true,controllerWizardSameAttempt:true},source:{repository:repo+'.git',sourceLayout:'system-monorepo-v1',revision:'a'.repeat(40),tree:'b'.repeat(40),wizardSourceTree:'c'.repeat(40)}};
 value.quickstart={cli:{format:'system-cli-source-v1',name:'@systembootstrapper/cli',version:value.version,sourceRevision:value.source.revision,sourceTree:value.source.tree,pipelineId:1,packageJobId:2,filename:'systembootstrapper-cli-2.0.0.tgz',sha256:hash(artifact),integrity:integrity(artifact)}};
 const name='system-release-'+tag+'.json';let corrupt=false,redirect=false;
 global.fetch=async url=>{
   const address=String(url),raw=Buffer.from(JSON.stringify(value));
   if(address.includes('/releases/latest'))return Response.json({tag_name:tag,draft:false,prerelease:false,assets:[name,name+'.sha256',value.quickstart.cli.filename].map(name=>({name,browser_download_url:base+name}))});
   if(address===base+name)return new Response(raw);
   if(address===base+name+'.sha256')return new Response(hash(raw)+'  '+name+'\n');
   if(redirect)return new Response(null,{status:302,headers:{location:'https://unapproved.example/cli'}});
   return new Response(corrupt?'tampered':artifact);
 };
 try {
   assert.equal((await quick.metadata()).artifact.toString(),artifact.toString());
   corrupt=true;await assert.rejects(quick.metadata(),/CLI checksum mismatch/);corrupt=false;
   redirect=true;await assert.rejects(quick.metadata(),/Unapproved public download origin/);redirect=false;
   value.quickstart.cli.sourceRevision='e'.repeat(40);await assert.rejects(quick.metadata(),/CLI receipt/);
 }finally{global.fetch=original;}
 assert(!shell.includes('python3'));assert(shell.includes('--offline'));assert(shell.includes('--ignore-scripts'));
 const {spawnSync}=require('node:child_process');
 assert.equal(spawnSync('bash',['-n'],{input:shell}).status,0);
 if(process.getuid?.()===0){const result=spawnSync('bash',[],{input:shell,uid:65534});assert.equal(result.status,1);assert.match(result.stderr.toString(),/sudo\/root/);}
 const cleanup=shell.match(/(cleanup_quickstart\(\) \{[\s\S]*?\n\})\ntrap cleanup_quickstart EXIT/);
 assert(cleanup,'the actual EXIT cleanup must be available for isolated failure checks');
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'quickstart-cleanup-'));t.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
 for(const [index,created,handoff,status,preserved] of [[0,1,false,7,false],[1,1,true,7,true],[2,0,false,7,true],[3,1,false,0,true]]){
   const directory=path.join(temporary,String(index)),runtime=path.join(directory,'runtime'),staging=path.join(directory,'staging');
   fs.mkdirSync(runtime,{recursive:true});fs.mkdirSync(staging);fs.writeFileSync(path.join(runtime,'owned-by-fixture'),'retained');
   if(handoff)fs.writeFileSync(path.join(runtime,'.host-handoff'),'native-quickstart\n');
   const script='runtime="$1"\nstaging="$2"\nruntime_created="$3"\n'+cleanup[1]+'\ntrap cleanup_quickstart EXIT\nexit "$4"\n';
   const result=spawnSync('bash',['--noprofile','--norc','-c',script,'quickstart-cleanup',runtime,staging,String(created),String(status)],{encoding:'utf8'});
   assert.equal(result.status,status,result.stderr);assert(!fs.existsSync(staging));assert.equal(fs.existsSync(runtime),preserved);
   if(preserved)assert.equal(fs.readFileSync(path.join(runtime,'owned-by-fixture'),'utf8'),'retained');
 }
 assert(shell.indexOf('runtime_created=0')<shell.indexOf('mkdir "$runtime"'));
 assert(shell.indexOf('runtime_created=1')>shell.indexOf('mkdir "$runtime"'));
 const marker=source.indexOf("fs.writeFileSync(path.join(runtime,'.host-handoff')");
 assert(marker>source.indexOf("if (mode === 'runtime')"));
 assert(marker<source.indexOf("run([entry,'host-bootstrap','quickstart'"));
 assert(source.includes("'--artifact',retainedArtifact"));
});

test('nested accepted source verifies the nested Wizard tree and places offline runtime under its app',async t=>{
 const f=fixture(t),checkoutRoot=path.resolve(__dirname,'../..'),packageRoot=path.join(checkoutRoot,'apps/bootstrapper');
 const {stagePublicPayload,verifyPublicPayload}=require('../../apps/bootstrapper/dist/common/publicPayload');
 stagePublicPayload(packageRoot,f.pkg,name=>name);
 fs.copyFileSync(path.join(packageRoot,'assets/public-runtime.json'),path.join(f.pkg,'assets/public-runtime.json'));
 f.value.version='2.1.0';f.source.sourceLayout='system-monorepo-v2';
 f.value.quickstart.cli.version=f.value.version;f.value.quickstart.cli.filename='systembootstrapper-cli-2.1.0.tgz';
 fs.writeFileSync(f.manifest,JSON.stringify(f.value));
 const nested=path.join(f.checkout,'apps/bootstrapper');
 let installed=false, mixed=false;
 const child={async run(binary,args){
   assert.equal(binary,'git');
   if(args.includes('clone')){fs.mkdirSync(path.join(f.checkout,'.git'),{recursive:true});checkoutMetadata(f,true);}
   const checkout=checkoutGit(f,args);if(checkout!==undefined)return checkout;
   if(args.includes('HEAD^{tree}'))return f.source.tree;
   if(args.includes('ls-tree')){
     assert.deepEqual(args.slice(-2),['wizard','apps/wizard']);
     const entry=`040000 tree ${f.source.wizardSourceTree}\tapps/wizard`;
     return mixed ? entry+`\n040000 tree ${f.source.wizardSourceTree}\twizard` : entry;
   }
   return args.includes('HEAD')?f.source.revision:'';
 }};
 const installer={async install(_inputs,checkout){
   installed=true;assert.equal(checkout,f.checkout);
   for(const name of ['dist','node_modules','assets']){
     assert.equal(fs.readFileSync(path.join(nested,name,'accepted'),'utf8'),'exact');
     assert(!fs.existsSync(path.join(checkout,name)));
   }
   assert.deepEqual(verifyPublicPayload(nested),verifyPublicPayload(packageRoot));
 }};
 const service=new QuickstartService(child,{async install(){}},installer,f.pkg,async url=>new Response(url.endsWith('configuration')?'<html>fixture</html>':'',{status:url.endsWith('configuration')?200:401}),{async check(){}});
 await service.install(f.checkout,f.manifest,{});assert(installed);
 fs.rmSync(f.checkout,{recursive:true});mixed=true;installed=false;
 await assert.rejects(service.install(f.checkout,f.manifest,{}),/source tree mismatch/);
 assert(!installed);assert(!fs.existsSync(path.join(nested,'dist')));
});

test('checkout configuration recognizes historical, flat native and nested native release layouts',t=>{
 const f=fixture(t);
 const {checkoutConfiguration,checkoutUpgradeGraph,releaseLayout}=require('../../apps/bootstrapper/dist/common/runtime/checkoutLayout');
 for(const [version,config,graph] of [
   ['1.2.0','system','bootstrapper'],
   ['2.0.1','config/system','config/releases'],
   ['2.1.0','infrastructure/system','infrastructure/releases'],
   ['2.1.1','infrastructure/system','infrastructure/releases'],
   ['2.2.0','infrastructure/system','infrastructure/releases'],
 ]){
   fs.writeFileSync(path.join(f.root,'VERSION'),version+'\n');
   assert.equal(checkoutConfiguration(f.root,'system','.docker.env.example'),path.join(f.root,config,'.docker.env.example'));
   assert.equal(checkoutUpgradeGraph(f.root),path.join(f.root,graph,'upgrade-paths.json'));
   assert.equal(releaseLayout(version),version==='1.2.0'?'historical':'native');
 }
 fs.writeFileSync(path.join(f.root,'VERSION'),'2.0.1\n');
 const app=path.join(f.root,'apps/bootstrapper');fs.mkdirSync(app,{recursive:true});fs.writeFileSync(path.join(app,'package.json'),'{}');
 assert.equal(checkoutConfiguration(f.root,'system','.docker.env.example'),path.join(f.root,'infrastructure/system/.docker.env.example'));
 assert.equal(checkoutUpgradeGraph(f.root),path.join(f.root,'infrastructure/releases/upgrade-paths.json'));
 fs.writeFileSync(path.join(f.root,'VERSION'),'99.0.0\n');
 assert.throws(()=>checkoutConfiguration(f.root,'system','file'),/unsupported-checkout-layout-version/);
});

test('offline checkout runtime prepare verifies source and package and resumes only matching output', async t=>{
 const f=fixture(t);
 const {execFileSync}=require('node:child_process');
 const nested=path.join(f.checkout,'apps/bootstrapper');
 fs.mkdirSync(nested,{recursive:true});fs.mkdirSync(path.join(f.checkout,'apps/wizard'));
 const packageRoot=path.resolve(__dirname,'../../apps/bootstrapper');
 const {stagePublicPayload,verifyPublicPayload}=require('../../apps/bootstrapper/dist/common/publicPayload');
 stagePublicPayload(packageRoot,f.pkg,name=>name);
 fs.copyFileSync(path.join(packageRoot,'assets/public-runtime.json'),path.join(f.pkg,'assets/public-runtime.json'));
 fs.chmodSync(path.join(f.pkg,'dist/accepted'),0o750);
 f.value.version='2.1.0';checkoutMetadata(f,true);
 fs.writeFileSync(path.join(nested,'.gitignore'),'/dist/\n/node_modules/\n/assets/\n/config/\n/templates/\n/containers/\n');
 fs.writeFileSync(path.join(f.checkout,'apps/wizard/source.txt'),'wizard');
 const git=(...args)=>execFileSync('git',['-C',f.checkout,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Source');
 f.source.revision=git('rev-parse','HEAD');f.source.tree=git('rev-parse','HEAD^{tree}');
 f.source.wizardSourceTree=git('rev-parse','HEAD:apps/wizard');f.source.sourceLayout='system-monorepo-v2';
 const receipt=f.value.quickstart.cli;
 receipt.sourceRevision=f.source.revision;receipt.sourceTree=f.source.tree;
 receipt.version='2.1.0';receipt.filename='systembootstrapper-cli-2.1.0.tgz';
 fs.writeFileSync(f.manifest,JSON.stringify(f.value));
 let verifications=0;
 const noMutation=()=>{throw Error('offline preparation must not install, fetch, or start');};
 const artifact=path.join(f.root,'accepted-cli.tgz');
 fs.writeFileSync(artifact,'x',{mode:0o600});
 const service=new QuickstartService(undefined,{install:noMutation},{install:noMutation},f.pkg,noMutation,{check:noMutation},{
   verifyArtifact(root,node,selected,archive){
     assert.equal(root,f.pkg);assert.equal(node,process.execPath);assert.deepEqual(selected,receipt);assert.equal(archive,artifact);
     verifications++;
   }
 });
 const prepare=()=>service.prepareCheckoutRuntime(f.checkout,f.manifest,artifact,process.env);
 const extra=path.join(f.checkout,'untracked');
 fs.writeFileSync(extra,'operator edit');
 await assert.rejects(prepare(),/checkout-runtime-clean-checkout-required/);
 assert(!fs.existsSync(path.join(nested,'dist')));fs.unlinkSync(extra);

 const conflict=path.join(nested,'assets');
 fs.mkdirSync(conflict);fs.writeFileSync(path.join(conflict,'foreign'),'keep');
 await assert.rejects(prepare(),/checkout-runtime-destination-conflict/);
 assert(!fs.existsSync(path.join(nested,'dist')));assert(fs.existsSync(path.join(conflict,'foreign')));
 fs.rmSync(conflict,{recursive:true});

 await prepare();
 assert.equal(fs.statSync(path.join(nested,'dist/accepted')).mode&0o777,0o750);
 assert.deepEqual(verifyPublicPayload(nested),verifyPublicPayload(packageRoot));
 assert.equal(git('status','--porcelain'),'');
 const inode=fs.statSync(path.join(nested,'dist')).ino;
 fs.rmSync(path.join(nested,'node_modules'),{recursive:true});
 await prepare();
 assert.equal(fs.statSync(path.join(nested,'dist')).ino,inode);
 assert.equal(fs.readFileSync(path.join(nested,'node_modules/accepted'),'utf8'),'exact');
 assert.equal(verifications,4);
});
