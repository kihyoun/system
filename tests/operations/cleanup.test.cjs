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
const {CleanupLease} = require('../../apps/bootstrapper/dist/modules/cleanup/lease');
const {ManagedChildFailure} = require('../../apps/bootstrapper/dist/common/runtime/managedChild');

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

const lockId = 'a'.repeat(64);
const foreignId = 'b'.repeat(64);

function leaseFailure(kind) {
  return new ManagedChildFailure('docker', kind === 'nonzero-exit' ? 1 : null, null,
    kind !== 'nonzero-exit', undefined, kind, [], 'docker', true);
}

function leaseFixture(t, handlers) {
  const { context } = fixture(t);
  context.jobId = undefined;
  const calls = [];
  let fields;
  const lease = new CleanupLease({
    async run(binary, args, options) {
      assert.equal(binary, 'docker');
      assert.equal(args[0], 'container');
      const verb = args[1];
      calls.push(verb);
      if (verb === 'create') {
        fields = { name: args[3], image: args.at(-1) };
        for (let index = 0; index < args.length; index++) {
          if (args[index] === '--label') {
            const [key, value] = args[index + 1].slice('org.system-bootstrapper.cleanup-'.length).split('=');
            fields[key] = value;
          }
        }
      }
      return handlers[verb](args, options, fields);
    },
  }, async () => 'unknown');
  return { acquire: () => lease.acquire(context), calls, context };
}

function lockRow(f, nonce = f.nonce) {
  return ['/' + f.name, f.image, 'created', f.format, f.authority, f.project,
    f.boot, f.namespace, f.pid, f.start, nonce, f.job, f.executor].join('|');
}

test('settled unrelated create failure gets one readback and no new write', async t => {
  const { acquire, calls } = leaseFixture(t, {
    ls: () => '',
    create(args, options) {
      options.output(Buffer.from('private native diagnostic'), 'stderr');
      throw leaseFailure('nonzero-exit');
    },
  });
  await assert.rejects(acquire(), error =>
    error.message === 'cleanup-lock-create-nonzero-exit' &&
    !String(error).includes('private'));
  assert.deepEqual(calls, ['ls', 'create', 'ls']);
});

test('reads the same owned lease after a spawned create timeout without creating again', async t => {
  let listings = 0;
  const { acquire, calls } = leaseFixture(t, {
    ls: () => ++listings === 3 ? lockId : '',
    create() { throw leaseFailure('timeout'); },
    inspect(args, options, fields) {
      assert.equal(args.at(-1), lockId);
      return lockRow(fields);
    },
    rm(args) {
      assert.equal(args.at(-1), lockId);
      return '';
    },
  });
  const release = await acquire();
  await release();
  assert.deepEqual(calls, ['ls', 'create', 'ls', 'ls', 'inspect', 'rm', 'ls']);
});

test('a foreign nonce cannot reconcile a timed-out create or authorize lease removal', async t => {
  let submitted = false;
  const { acquire, calls } = leaseFixture(t, {
    ls: () => submitted ? foreignId : '',
    create() {
      submitted = true;
      throw leaseFailure('timeout');
    },
    inspect(args, options, fields) {
      assert.equal(args.at(-1), foreignId);
      return lockRow(fields, 'c'.repeat(32));
    },
  });
  await assert.rejects(acquire(), /cleanup-lock-create-timeout/);
  assert.deepEqual(calls, ['ls', 'create', 'ls', 'inspect']);
});

function dockerConflict(options, name) {
  const message = 'Error response from daemon: Conflict. The container name "/' + name +
    '" is already in use by container "' + foreignId +
    '". You have to remove (or rename) that container to be able to reuse that name.\n';
  options.output(Buffer.from(message.slice(0, 80)), 'stderr');
  options.output(Buffer.from(message.slice(80)), 'stderr');
  throw leaseFailure('nonzero-exit');
}

test('a verified name conflict can retry after the exact name and foreign ID are both released', async t => {
  const filters = [];
  let creates = 0;
  const { acquire, calls } = leaseFixture(t, {
    ls(args) {
      filters.push(args[args.indexOf('--filter') + 1]);
      return '';
    },
    create(args, options, fields) {
      if (++creates === 1) dockerConflict(options, fields.name);
      assert(filters.includes('id=' + foreignId));
      return lockId;
    },
    inspect(args, options, fields) {
      if (args.at(-1) === foreignId) throw leaseFailure('nonzero-exit');
      assert.equal(args.at(-1), lockId);
      return lockRow(fields);
    },
    rm(args) {
      assert.equal(args.at(-1), lockId);
      return '';
    },
  });
  const release = await acquire();
  await release();
  assert.deepEqual(calls, ['ls', 'create', 'ls', 'inspect', 'ls', 'ls', 'ls', 'create', 'inspect', 'rm', 'ls']);
  assert.match(filters[2], /^name=\^\/system-cleanup-lock-/);
  assert.equal(filters[3], 'id=' + foreignId);
});

test('a conflict never retries after an inspect error without independent absence evidence', async t => {
  for (const evidence of ['wrong-name', 'id-present', 'name-present', 'listing-failed']) {
    const exact = evidence !== 'wrong-name';
    let listings = 0;
    const { acquire, calls } = leaseFixture(t, {
      ls(args) {
        listings++;
        if (listings === 3 && evidence === 'name-present') return foreignId;
        if (!args.includes('id=' + foreignId)) return '';
        if (evidence === 'listing-failed') throw leaseFailure('timeout');
        return foreignId;
      },
      create(args, options, fields) {
        dockerConflict(options, exact ? fields.name : 'unrelated-name');
      },
      inspect(args) {
        assert(exact);
        assert.equal(args.at(-1), foreignId);
        throw leaseFailure('nonzero-exit');
      },
    });
    await assert.rejects(acquire(), error => {
      if (!exact) return error.message === 'cleanup-lock-create-nonzero-exit';
      return error instanceof AggregateError &&
        error.message === 'cleanup-lock-create-name-conflict' &&
        error.errors[1].message === 'cleanup-lock-inspect-nonzero-exit' &&
        (evidence !== 'listing-failed' || error.errors[2].message === 'cleanup-lock-ls-timeout');
    });
    assert.deepEqual(calls, ['ls', 'create', 'ls', ...(exact
      ? ['inspect', 'ls', ...(evidence === 'name-present' ? [] : ['ls'])]
      : [])]);
  }
});

test('a failed readback retains the original create failure alongside its separate diagnostic', async t => {
  let submitted = false;
  const { acquire, calls } = leaseFixture(t, {
    ls() {
      if (submitted) throw leaseFailure('nonzero-exit');
      return '';
    },
    create() {
      submitted = true;
      throw leaseFailure('timeout');
    },
  });
  await assert.rejects(acquire(), error =>
    error instanceof AggregateError &&
    error.message === 'cleanup-lock-create-timeout' &&
    error.cause === error.errors[0] &&
    error.errors[1].message === 'cleanup-lock-ls-nonzero-exit');
  assert.deepEqual(calls, ['ls', 'create', 'ls']);
});


test('caller cancellation stops timeout readback without another create', async t => {
  const controller = new AbortController();
  let submitted = false;
  const { acquire, calls, context } = leaseFixture(t, {
    ls() {
      if (submitted) controller.abort();
      return '';
    },
    create() {
      submitted = true;
      throw leaseFailure('timeout');
    },
  });
  context.signal = controller.signal;
  await assert.rejects(acquire(), error =>
    error instanceof AggregateError &&
    error.message === 'cleanup-lock-create-timeout' &&
    error.errors[1].name === 'AbortError');
  assert.deepEqual(calls, ['ls', 'create', 'ls']);
});
