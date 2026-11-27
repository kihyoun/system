'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {CleanupService, CleanupExecutionFailure} = require('../../apps/bootstrapper/dist/modules/cleanup/cleanup.service');
const {CleanupFiles} = require('../../apps/bootstrapper/dist/modules/cleanup/files');
const {cleanupOptions} = require('../../apps/bootstrapper/dist/modules/cleanup/options');
const {cleanupAuthority} = require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const {cleanupScopes} = require('../../apps/bootstrapper/dist/modules/cleanup/types');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cleanup-scope-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const env = {GITLAB_CI:'true', CI_PROJECT_ID:'7', CI_JOB_ID:'9',CI_COMMIT_SHA:'e'.repeat(40),CI_SERVER_URL:'https://example.test'};
  const context = cleanupOptions([],env,root,Date.now()).context;
  const calls = [];
  const make = (id,fields={})=>({scope:'containers',name:'test-'+id,id,projectId:'7',jobId:id,
    createdAt:new Date(context.now-48*3600000).toISOString(),estimatedBytes:100,...fields});
  const items=[make('1'),make('2'),make('3'),make('4',{projectId:'88'}),
    make('5',{protectedReason:'recovery-dependency'}),make('6',{createdAt:new Date(context.now).toISOString()}),make('9')];
  const backend={inventory:async()=>items, remove:async(r)=>{calls.push('remove-'+r.id);}};
  const ports={
    backends:Object.fromEntries(cleanupScopes.map(scope=>[scope,backend])),
    acquire:async()=>{calls.push('lease');return async()=>{calls.push('release');};},
    currentJob:async()=>true, jobState:async(_c,id)=>({2:'active',3:'unknown'}[id]||'terminal'),
    usage:async()=>{calls.push('measure');return {workspaceAvailableBytes:calls.filter(c=>c==='measure').length*4096};},
  };
  return {root,env,context,items,make,backend,ports,calls,service:new CleanupService(ports)};
}

test('inventory selects only proven terminal resources and dry run has no effects',async t=>{
  const f=fixture(t);
  const report=await f.service.execute(f.context,['containers']);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(report.items.map(r=>r.reason),['verified-disposable-owner','active-job','job-state-unverified',
    'other-project','recovery-dependency','within-retention','current-job']);
  assert.equal(report.estimatedBytes,100);
  assert.equal(report.items.filter(r=>r.action==='would-remove').length,1);
});

test('apply holds the lease, refreshes dependencies after container removal and measures actual free space',async t=>{
  const f=fixture(t);
  f.backend.inventory=async(_ctx,scopes)=>scopes.includes('containers')?[f.make('1')]:
    [f.make('1',{scope:'volumes',protectedReason:f.calls.includes('remove-1')?undefined:'container-attached'})];
  const report=await f.service.execute(f.context,['volumes','containers'],true);
  assert.deepEqual(f.calls,['lease','measure','remove-1','remove-1','measure','release']);
  assert.equal(report.observedFreeBytesChange.workspaceAvailableBytes,4096);
  assert.equal(report.estimatedBytes,200);
  assert.deepEqual(report.items.map(r=>r.action),['removed','removed']);
});

test('an authenticated job can clean its own private scratch after cancellation and cannot expire reusable resources',async t=>{
  const f=fixture(t);
  f.context.phase='post';
  f.items.splice(0,f.items.length,f.make('9',{createdAt:undefined}),f.make('9',{scope:'runner-cache'}));
  f.ports.currentJob=async()=>false;
  await assert.rejects(f.service.execute(f.context,['containers'],true),/current-job-unverified/);
  assert.deepEqual(f.calls,[]);
  f.ports.currentJob=async()=>true;
  f.ports.jobState=async()=> 'active';
  const report=await f.service.execute(f.context,['containers','runner-cache'],true);
  assert.deepEqual(report.items.map(r=>r.action),['removed','retained']);
});

test('ambiguous inventory and mutation failures retain original evidence and release independently',async t=>{
  const f=fixture(t);
  f.items.push(f.items[0]);
  await assert.rejects(f.service.execute(f.context,['containers'],true),/duplicate-identity/);
  assert.deepEqual(f.calls,[]);
  f.items.pop();
  const original=Error('fixture native transport lost'),secondary=Error('fixture lease readback failed');
  f.backend.remove=async()=>{throw original;};
  f.ports.acquire=async()=>async()=>{throw secondary;};
  await assert.rejects(f.service.execute(f.context,['containers'],true),error=>{
    assert(error instanceof AggregateError);
    assert(error.errors[0] instanceof CleanupExecutionFailure);
    assert.equal(error.errors[0].cause,original);
    assert.equal(error.errors[0].report.items[0].action,'unconfirmed');
    assert.equal(error.errors[1],secondary);
    return true;
  });
});

test('scratch cleanup recognizes its private marker, refuses a successor and leaves foreign paths intact',async t=>{
  const f=fixture(t),files=new CleanupFiles();
  f.context.phase='pre';
  files.prepare(f.context);
  const directory=files.path(f.context);
  fs.writeFileSync(path.join(directory,'temporary'),Buffer.alloc(16384));
  const [original]=await files.inventory(f.context);
  assert(!original.protectedReason);
  const retained=path.join(f.root,'retained');
  fs.renameSync(directory,retained);
  fs.symlinkSync(retained,directory);
  assert((await files.inventory(f.context))[0].protectedReason);
  await assert.rejects(files.remove(original,f.context),/identity-changed/);
  fs.unlinkSync(directory);
  files.prepare(f.context);
  await assert.rejects(files.remove(original,f.context),/identity-changed/);
  const [successor]=await files.inventory(f.context);
  await files.remove(successor,f.context);
  assert(fs.existsSync(path.join(retained,'temporary')));
  assert(!fs.existsSync(directory));
});

test('manual and CI cleanup validate authorities, retention, scopes and the selected job',t=>{
  const f=fixture(t);
  assert.equal(cleanupAuthority(f.env),cleanupAuthority({SYSTEM_CLEANUP_GITLAB_API:'https://example.test/api/v4'}));
  for(const args of [['--project-id','42'],['--scope','system'],['--retention-hours','-1'],
    ['--dry-run','--apply'],['--phase','pre','--checkout','/tmp/../etc']]) {
    assert.throws(()=>cleanupOptions(args,f.env,f.root,Date.now()));
  }
  assert.throws(()=>cleanupAuthority({...f.env,CI_API_V4_URL:'https://other.test/api/v4'}));
  assert.throws(()=>cleanupAuthority({CI_SERVER_URL:'https://user:private@example.test'}));
});

test('concurrent empty sweeps need no daemon lease and recheck eligibility after waiting for a mutation',async t=>{
  const f=fixture(t);
  f.ports.jobState=async()=> 'active';
  const empty=await Promise.all(Array.from({length:4},()=>f.service.execute(f.context,['containers'],true)));
  assert(empty.every(report=>report.complete&&!report.dryRun&&report.items.every(item=>item.action==='retained')));
  assert.deepEqual(f.calls,[]);
  f.ports.jobState=async()=> 'terminal';
  f.ports.acquire=async()=>{
    f.calls.push('lease');
    f.items.length=0;
    return async()=>{f.calls.push('release');};
  };
  const raced=await f.service.execute(f.context,['containers'],true);
  assert(raced.complete&&!raced.dryRun);
  assert.equal(raced.items.length,0);
  assert.deepEqual(f.calls,['lease','release']);
});
