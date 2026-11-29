const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {PlatformCheckService}=require('../../apps/bootstrapper/dist/modules/ci/platform.service');
const {cleanupAuthority}=require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const {ProcessFailure}=require('../../apps/bootstrapper/dist/common/runtime/process');
const env={CI_PROJECT_ID:'1',CI_JOB_ID:'7',CI_SERVER_URL:'https://gitlab.example.test'};
const tag='system-platform-candidate:ci-1-7';
const imageId='sha256:'+'a'.repeat(64);

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ci-platform-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'tests/e2e'),{recursive:true});
 fs.writeFileSync(path.join(root,'tests/e2e/prepare-images.js'),`exports.identifiers=()=>({candidate:'${tag}'});`);
 return root;
}

function inventory(args,job){
 if(args[0]==='image'&&args[1]==='ls')return imageId+'\t'+tag;
 if(args[0]==='image'&&args[1]==='inspect')return JSON.stringify({
  id:imageId,created:'2026-01-01T00:00:00Z',tags:[tag],digests:[],size:1,labels:{
   'org.system-bootstrapper.cleanup-authority':cleanupAuthority(env),
   'org.system-bootstrapper.test-project':'1','org.system-bootstrapper.test-job':job,
   'org.system-bootstrapper.test-kind':'platform',
  },
 });
 return '';
}

test('platform failure still cleans up owned images and preserves primary failure',async t=>{
 const root=fixture(t), calls=[], primary=Error('candidate-failed');
 const service=new PlatformCheckService({async run(binary,args,options){
  calls.push({binary,args,options});
  if(args.includes('.candidate-images/spec.json'))throw primary;
  return inventory(args,'7');
 }});
 await assert.rejects(service.execute(root,env),error=>error===primary);
 assert(calls.some(c=>c.args.includes('cleanup-all')));
 assert(calls.some(c=>c.args.join(' ')==='image rm --no-prune '+imageId));
 assert(!calls.some(c=>c.args.at(-1)==='successor'));
 const events=fs.readFileSync(path.join(root,'test-results/successor/stages-7.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(events.filter(row=>row.outcome==='failed').map(row=>row.phase),['verify-platform']);
 assert.equal(events.at(-1).outcome,'passed','cleanup cannot overwrite the candidate failure record');
 assert(!JSON.stringify(events).includes(primary.message));
});

test('candidate reports the failed subprocess while preserving its outcome and private input',async t=>{
 const root=fixture(t),failure=new ProcessFailure('/private-path/rsync',23,null,false,'source-read-failed');
 const service=new PlatformCheckService({async run(binary,args){
  if(args.includes('tests/e2e/prepare-images.js'))throw failure;
  return inventory(args,'7');
 }});
 await assert.rejects(service.execute(root,env),error=>error===failure);
 const lines=fs.readFileSync(path.join(root,'test-results/successor/stages-7.jsonl'),'utf8');
 assert(!lines.includes('private-path'));
 const row=lines.trim().split('\n').map(JSON.parse).find(row=>row.outcome==='failed');
 assert.equal(row.stage,'platform-candidate');assert.equal(row.phase,'prepare-candidate-images');
 assert.equal(row.failure.operation,'rsync');assert.equal(row.failure.status,23);
 assert.equal(row.failure.code,'source-read-failed');assert.equal(row.failure.uncertain,false);
});

test('cleanup refuses foreign images and runs despite an aborted main signal',async t=>{
 const root=fixture(t),calls=[],abort=new AbortController();abort.abort();
 const service=new PlatformCheckService({async run(binary,args,options){
  calls.push({args,options});
  return inventory(args,'8');
 }});
 await assert.rejects(service.execute(root,env,true,abort.signal),/current-job-unverified/);
 assert(calls.every(c=>c.options.signal===undefined));
 assert(!calls.some(c=>c.args[1]==='rm'));
});
