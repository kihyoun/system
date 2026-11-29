'use strict';
// Actual Sync HTTP routes; no Docker socket or real GitLab is available here.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {spawn}=require('node:child_process');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'upgrade-sync-')),state=path.join(root,'state');fs.mkdirSync(state);
fs.mkdirSync(path.join(root,'config/system'),{recursive:true});
const startCode = `const path=require('node:path'),paths=require(path.join(path.dirname(process.argv[1]),'../common/runtime/installationPaths'));const fixture=process.argv[2];paths.checkoutRoot=()=>fixture;paths.sourceCheckoutRoot=()=>fixture;paths.checkoutPath=(...parts)=>path.join(fixture,...parts);paths.cliArguments=(command,args)=>[path.join(fixture,'dist/cli/main.js'),command,...args];require(process.argv[1]).bootstrap().catch(()=>{process.exitCode=1;});`;
let child, closed;
function launch() {
  child=spawn(process.execPath,['-e',startCode,process.env.SYNC_ENTRY||path.resolve(__dirname,'../../apps/bootstrapper/dist/api/index.js'),root],{cwd:root,env:{...process.env,SYSTEM_CONFIG_DIR:state,SYNC_USER:'fixture',SYNC_PASS:'fixture-password'},stdio:'ignore'});
  closed=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function startRequest(route,method='GET',token,body) {
  let req;
  const result=new Promise((resolve,reject)=>{
    req=http.request({hostname:'127.0.0.1',port:8071,path:route,method,headers:{'Content-Type':'application/json',...(body&&method!=='GET'?{'Content-Length':Buffer.byteLength(body)}:{}),...(token?{Authorization:'Bearer '+token}:{})}},res=>{let raw='';res.on('data',p=>raw+=p);res.on('end',()=>resolve({status:res.statusCode,body:raw}));});
    req.setTimeout(3000,()=>req.destroy(new Error('Sync HTTP response was blocked: '+route)));
    req.on('error',error=>reject(Object.assign(error,{route})));
    req.end(method==='GET'?undefined:body);
  });
  return {result,disconnect:()=>req.destroy()};
}
const request=(...args)=>startRequest(...args).result;
async function waitFor(predicate) {
  for(let i=0;i<100;i++){
    if(await predicate()) return;
    await pause(50);
  }
  assert.fail('Timed out waiting for the fixture operation');
}
async function ready() {
  await waitFor(()=>request('/status').then(()=>true,()=>false));
}
async function restarted() {
  const exit=await Promise.race([closed,pause(3000).then(()=>{throw Error('Sync did not restart after successful Seed');})]);
  assert.deepEqual(exit,{code:0,signal:null});
}
(async()=>{try{launch();await ready();fs.mkdirSync(path.join(state,'.gitlab-upgrade-lock'));
  const auth=await request('/login','POST',undefined,JSON.stringify({username:'fixture',password:'fixture-password'}));assert.equal(auth.status,200);const token=JSON.parse(auth.body).accessToken;assert(token);
  assert.equal((await request('/status','GET',token)).status,200);assert.equal(typeof JSON.parse((await request('/status','GET',token)).body).projectOperationInProgress,'boolean');
  for(const [route,method] of [['/config/zip','POST'],['/command/restart','POST'],['/projects','POST'],['/projects/wizard/source','POST'],['/config/main','DELETE'],['/projects/wizard/environments/status','GET']])assert.equal((await request(route,method,token,'{}')).status,409,route+' must not mutate during migration');
  fs.rmdirSync(path.join(state,'.gitlab-upgrade-lock'));assert.notEqual((await request('/config/zip','POST',token,'{}')).status,409);
  // The mutex lives with working state, so an absent or changed Seed target
  // cannot bypass it. Authentication and configuration reads stay usable.
  fs.mkdirSync(path.join(state,'.storage-operation-lock'));
  assert.equal((await request('/login','POST',undefined,JSON.stringify({username:'fixture',password:'fixture-password'}))).status,200);
  assert.equal((await request('/status','GET',token)).status,200);
  assert.notEqual((await request('/config/main','GET',token)).status,409);
  for(const [route,method] of [['/config/zip','POST'],['/command/restart','PATCH'],['/command/harvest','PATCH'],['/command/seed','PATCH'],['/projects','POST'],['/projects/wizard/source','POST'],['/config/main','DELETE'],['/projects/wizard/environments/status','GET']])assert.equal((await request(route,method,token,'{}')).status,409,route+' must respect the live-state storage lease');
  fs.rmdirSync(path.join(state,'.storage-operation-lock'));assert.notEqual((await request('/config/zip','POST',token,'{}')).status,409);
  const calls=path.join(root,'config/system','calls');
  const gate=path.join(root,'complete-native');
  const failLifecycle=path.join(root,'fail-lifecycle');
  const lease=path.join(state,'.storage-operation-lock');
  const pendingNative=`
    const timer=setInterval(()=>{
      if(!fs.existsSync(${JSON.stringify(gate)}))return;
      clearInterval(timer);
      clearTimeout(deadline);
      fs.appendFileSync(${JSON.stringify(calls)},'native-settled\\n');
    },10);
    const deadline=setTimeout(()=>process.exit(2),8000);
    console.log('private fixture subprocess output');
  `;
  fs.mkdirSync(path.join(root,'dist/modules/storage'),{recursive:true});
  fs.mkdirSync(path.join(root,'dist/cli'),{recursive:true});
  fs.writeFileSync(path.join(root,'dist/cli/main.js'), `
    const assert=require('node:assert/strict'), fs=require('node:fs');
    if(process.argv[2]==='lifecycle'){
      const action=process.argv[3];
      assert(['refresh-source','runner-unregister','stop-intermediate'].includes(action));
      assert.deepEqual(process.argv.slice(3),[action,${JSON.stringify(root)}]);
      fs.appendFileSync(${JSON.stringify(calls)},'native-'+action+'\\n');
      if(fs.existsSync(${JSON.stringify(failLifecycle)})){
        console.error('private fixture lifecycle error');
        process.exit(1);
      }
      if(action!=='refresh-source'){
        fs.mkdirSync(${JSON.stringify(lease)});
        process.on('exit',()=>fs.rmdirSync(${JSON.stringify(lease)}));
      }
      ${pendingNative}
    }else{
      assert.equal(process.argv[2],'storage');
      process.argv.splice(2,1);
      require('../modules/storage/entry.js');
    }
  `);
  const restore=path.join(root,'dist/modules/storage/entry.js');
  // Stub only the native operation boundary: the real HTTP service must invoke
  // the complete restore lease without separately stopping intermediate services.
  const nativeRestore='const assert=require("node:assert/strict"),fs=require("node:fs");assert.deepEqual(process.argv.slice(2),["launch","restore"]);assert.equal(process.cwd(),'+JSON.stringify(root)+');fs.appendFileSync('+JSON.stringify(calls)+',"native-restore\\n");\n';
  fs.writeFileSync(restore,nativeRestore+'console.error("private fixture failure");process.exit(1);\n');
  for(const route of ['/command/system/patch','/command/seed','/command/restart','/command/runners/unregister']) {
    assert.equal((await request(route,'PATCH',undefined,'{}')).status,401,route);
  }
  assert(!fs.existsSync(calls),'unauthenticated requests cannot launch maintenance');
  const failed=await request('/command/seed','PATCH',token,'{}');
  assert.equal(failed.status,500);
  assert.deepEqual(JSON.parse(failed.body),{message:'The operation failed. Inspect the protected service logs.'});
  assert.equal(fs.readFileSync(calls,'utf8'),'native-restore\n','a refused Seed must not stop any service');
  assert.equal((await request('/status','GET',token)).status,200,'failed restore preserves Sync');
  fs.unlinkSync(calls);

  const patching=request('/command/system/patch','PATCH',token,'{}');
  await waitFor(()=>fs.existsSync(calls));
  assert.equal((await request('/status','GET',token)).status,200,'Patch leaves authenticated reads responsive');
  assert.equal((await request('/command/seed','PATCH',token,'{}')).status,409,'admission precedes the native lease');
  assert.equal((await request('/projects','POST',token,'{}')).status,409,'project mutations respect admission');
  assert.equal(fs.readFileSync(calls,'utf8'),'native-refresh-source\n');
  fs.writeFileSync(gate,'');
  const patched=await patching;
  assert.equal(patched.status,200);
  assert.deepEqual(Object.keys(JSON.parse(patched.body)).sort(),['message','output','status']);
  assert.equal(JSON.parse(patched.body).message,'Repository updated.');
  assert.equal(JSON.parse(patched.body).status.needRestart,true);
  assert.equal(JSON.parse(patched.body).output,'');
  fs.unlinkSync(calls);
  fs.unlinkSync(gate);

  fs.writeFileSync(restore,nativeRestore+`
    fs.mkdirSync(${JSON.stringify(lease)});
    process.on('exit',()=>fs.rmdirSync(${JSON.stringify(lease)}));
    ${pendingNative}
  `);
  const restoring=request('/command/seed','PATCH',token,'{}');
  await waitFor(()=>fs.existsSync(lease));
  assert.equal((await request('/status','GET',token)).status,200,'Seed leaves authenticated reads responsive');
  assert.equal((await request('/command/system/patch','PATCH',token,'{}')).status,409);
  assert.equal(fs.readFileSync(calls,'utf8'),'native-restore\n');
  fs.writeFileSync(gate,'');
  const restored=await restoring;
  assert.equal(restored.status,200);assert.equal(JSON.parse(restored.body).status.needRestart,true);
  assert.equal(JSON.parse(restored.body).message,'Seed has been applied. Restarting system.');
  assert.equal(JSON.parse(restored.body).output,'');
  await restarted();
  assert.equal(fs.readFileSync(calls,'utf8'),'native-restore\nnative-settled\n','the native lease owns the complete restore');
  assert(!fs.existsSync(lease));
  fs.unlinkSync(calls);
  fs.unlinkSync(gate);

  launch();
  await ready();
  const renewed=await request('/login','POST',undefined,JSON.stringify({username:'fixture',password:'fixture-password'}));
  const restartedToken=JSON.parse(renewed.body).accessToken;
  assert(restartedToken);
  const disconnected=startRequest('/command/seed','PATCH',restartedToken,'{}');
  await waitFor(()=>fs.existsSync(lease));
  const dropped=assert.rejects(disconnected.result,{code:'ECONNRESET'});
  disconnected.disconnect();
  await dropped;
  assert.equal((await request('/status','GET',restartedToken)).status,200);
  assert(fs.existsSync(lease),'disconnect must not release the native lease');
  assert.equal(fs.readFileSync(calls,'utf8'),'native-restore\n');
  fs.writeFileSync(gate,'');
  await restarted();
  assert.equal(fs.readFileSync(calls,'utf8'),'native-restore\nnative-settled\n','disconnect must not cancel Seed or prevent restart');
  assert(!fs.existsSync(lease));
  fs.unlinkSync(calls);
  fs.unlinkSync(gate);

  launch();
  await ready();
  const login=await request('/login','POST',undefined,JSON.stringify({username:'fixture',password:'fixture-password'}));
  const freshToken=JSON.parse(login.body).accessToken;
  assert(freshToken);
  fs.writeFileSync(failLifecycle,'');
  for(const route of ['/command/runners/unregister','/command/restart']){
    const refused=await request(route,'PATCH',freshToken,'{}');
    assert.equal(refused.status,500);
    assert.deepEqual(JSON.parse(refused.body),{message:'The operation failed. Inspect the protected service logs.'});
    assert.equal((await request('/status','GET',freshToken)).status,200,'failed lifecycle operation preserves Sync');
  }
  assert.equal(fs.readFileSync(calls,'utf8'),'native-runner-unregister\nnative-stop-intermediate\n');
  fs.unlinkSync(failLifecycle);
  fs.unlinkSync(calls);
  const status=(await request('/status','GET',freshToken)).body;
  const unregistering=request('/command/runners/unregister','PATCH',freshToken,'{}');
  await waitFor(()=>fs.existsSync(lease));
  assert.equal((await request('/status','GET',freshToken)).body,status,'unregistration has no new status alias');
  assert.equal((await request('/command/restart','PATCH',freshToken,'{}')).status,409);
  assert.equal(fs.readFileSync(calls,'utf8'),'native-runner-unregister\n');
  fs.writeFileSync(gate,'');
  const unregistered=await unregistering;
  assert.equal(unregistered.status,200);
  const {projectOperationInProgress,...operationStatus}=JSON.parse(status);
  assert.deepEqual(JSON.parse(unregistered.body),{
    message:'Runner unregistered.', status:operationStatus, output:'',
  });
  assert.equal((await request('/status','GET',freshToken)).body,status,'unregistration does not restart Sync');
  assert(!fs.existsSync(lease));
  fs.unlinkSync(gate);
  fs.unlinkSync(calls);
  const restarting=request('/command/restart','PATCH',freshToken,'{}');
  await waitFor(()=>fs.existsSync(lease));
  assert.equal((await request('/status','GET',freshToken)).body,status,'Restart leaves status available until native stop settles');
  assert.equal((await request('/command/runners/unregister','PATCH',freshToken,'{}')).status,409);
  assert.equal(fs.readFileSync(calls,'utf8'),'native-stop-intermediate\n');
  fs.writeFileSync(gate,'');
  const restart=await restarting;
  assert.equal(restart.status,200);
  assert.deepEqual(JSON.parse(restart.body),{message:'Restarting system.',status:operationStatus,output:''});
  await restarted();
  assert.equal(fs.readFileSync(calls,'utf8'),'native-stop-intermediate\nnative-settled\n','native stop completes before Sync restarts');
  assert(!fs.existsSync(lease));
  console.log('PASS: authenticated Seed, Patch, Restart and runner unregistration keep status responsive, reject concurrent mutations and keep native diagnostics private. Seed completes across disconnect and Restart responds after native stop.');
}finally{child.kill();await closed;fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
