'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { environmentAssignments } = require('../../apps/bootstrapper/dist/common/runtime/environmentAssignments');
const { StorageReconciliation, inspectStorageRuntime } = require('../../apps/bootstrapper/dist/modules/storage/reconciliation');
const { parseStorageAdministration } = require('../../apps/bootstrapper/dist/modules/storage/administrationEntry');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-reconciliation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, 'copy');
  const seed = path.join(root, 'selected-medium', 'seed');
  fs.mkdirSync(path.join(live, 'configuration'), { recursive: true });
  fs.mkdirSync(seed, { recursive: true });
  const privateWrite = (file, bytes) => fs.writeFileSync(file, bytes, { mode: 0o600 });
  const main = path.join(live, 'configuration/.docker.env');
  const portable = Buffer.concat([
    fs.readFileSync(path.resolve(__dirname, '../../infrastructure/system/.docker.env.example')).subarray(0, 1184),
    Buffer.from('\nSEED_DIR=/old/seed\nSEED_UUID=old-uuid\nSYNC_PASS=private-do-not-report\n'),
  ]);
  privateWrite(main, portable);
  privateWrite(path.join(live, '.system-bootstrapper-volume'), 'system-bootstrapper-persistence-v1\n');
  const input = { persistenceEnv: path.join(root, 'persistence.env'), selection: path.join(root, 'proposed.env') };
  const old = 'PERSISTENCE_MODE=local\nPERSISTENT_DIR=' + root + '/detached\nSEED_UUID=old-uuid\n' +
    '# keep this comment\nOTHER_PRIVATE=private-selector-value\n';
  privateWrite(input.persistenceEnv, old);
  privateWrite(input.selection, [
    'PERSISTENCE_MODE=local', 'PERSISTENT_MOUNT=/', 'PERSISTENT_DIR=' + live,
    'SEED_MOUNT=' + path.dirname(seed), 'SEED_DIR=' + seed, 'SEED_UUID=new-uuid', 'SEED_RETENTION=1',
  ].join('\n') + '\n');
  const runtime = { active: [], controller: { id: 'f'.repeat(64), stateDirectory: root + '/detached/configuration',
    selectors: { PERSISTENT_DIR: root + '/detached', SEED_UUID: 'old-uuid' } } };
  const trace = [];
  const ports = {
    mounts(selection) {
      assert.equal(selection.SEED_UUID, 'new-uuid');
      return {
        live: { path: live, mount: '/', uuid: '', device: '8:1', filesystem: 'ext4', directoryIdentity: '17:18' },
        seed: { path: seed, mount: path.dirname(seed), uuid: 'new-uuid', device: '8:2', filesystem: 'ext4', directoryIdentity: '19:20' },
      };
    },
    runtime: () => runtime,
    acquire(directory) {
      assert.equal(directory, live);
      trace.push('acquire');
      return {
        release() { trace.push('release'); },
        detach() { trace.push('detach'); },
      };
    },
  };
  return { root, input, portable, main, old, ports, trace, runtime, live, seed };
}

test('host storage plan exposes effective mount and controller differences and apply persists only explicit selectors', t => {
  const f = fixture(t);
  const service = new StorageReconciliation({ rootUser: () => true }, f.ports);
  const plan = service.plan(f.input);
  assert.equal(plan.mounts.seed.uuid, 'new-uuid');
  assert.equal(plan.savedHost.SEED_UUID, 'old-uuid');
  assert.equal(plan.savedConfiguration.SEED_UUID, 'old-uuid');
  assert.equal(plan.runtime.controller.selectors.SEED_UUID, 'old-uuid');
  assert.equal(plan.activationRequired, true);
  assert.ok(!JSON.stringify(plan).includes('private-'));
  assert.equal(fs.readFileSync(f.input.persistenceEnv, 'utf8'), f.old);
  assert.deepEqual(service.apply(f.input, plan.confirmSha256), {
    status: 'updated', activationRequired: true, live: f.live, seed: f.seed,
  });
  assert.deepEqual(f.trace, ['acquire', 'release']);
  const saved = fs.readFileSync(f.input.persistenceEnv, 'utf8');
  assert.match(saved, /# keep this comment\nOTHER_PRIVATE=private-selector-value\n/);
  assert.equal(environmentAssignments(saved).SEED_DIR, f.seed);
  assert.equal(environmentAssignments(saved).SEED_UUID, 'new-uuid');
  assert.equal(environmentAssignments(saved).SEED_RETENTION, '1');
  assert.deepEqual(fs.readFileSync(f.main), f.portable);
  assert.throws(() => service.apply(f.input, plan.confirmSha256), /storage-reconciliation-plan-changed/);

  f.runtime.controller.selectors = plan.proposed;
  f.runtime.controller.stateDirectory = path.dirname(f.main);
  assert.equal(service.plan(f.input).activationRequired, false);
});

test('reconciliation refuses runtime writers, an attached old live tree, ambiguous UUID and amended selections', t => {
  const f = fixture(t);
  const service = new StorageReconciliation({ rootUser: () => true }, f.ports);
  f.runtime.active.push('f'.repeat(64));
  let plan = service.plan(f.input);
  assert.ok(plan.blocked.includes('stop-owned-platform-writers-before-reconciliation'));
  assert.throws(() => service.apply(f.input, plan.confirmSha256), /stop-owned-platform-writers/);
  f.runtime.active.length = 0;
  fs.mkdirSync(path.join(f.root, 'detached'));
  plan = service.plan(f.input);
  assert.throws(() => service.apply(f.input, plan.confirmSha256), /detach-old-live-storage/);
  fs.rmdirSync(path.join(f.root, 'detached'));
  f.runtime.volumes = { system_configuration: f.root + '/detached/configuration' };
  plan = service.plan(f.input);
  assert.throws(() => service.apply(f.input, plan.confirmSha256), /existing-platform-volume-bindings/);
  delete f.runtime.volumes;
  const unavailable = new StorageReconciliation({ rootUser: () => true }, {
    ...f.ports, mounts() { throw Error('filesystem-identity-mismatch'); },
  });
  assert.throws(() => unavailable.plan(f.input), /filesystem-identity-mismatch/);
  const previous = f.ports.acquire;
  f.ports.acquire = root => {
    const held = previous(root);
    fs.appendFileSync(f.input.selection, '# amended during lease acquisition\n');
    return held;
  };
  const refreshed = new StorageReconciliation({ rootUser: () => true }, f.ports);
  plan = refreshed.plan(f.input);
  assert.throws(() => refreshed.apply(f.input, plan.confirmSha256), /storage-reconciliation-plan-changed/);
  assert.equal(fs.readFileSync(f.input.persistenceEnv, 'utf8'), f.old);
  assert.deepEqual(f.trace, ['acquire', 'release']);
});

test('unconfirmed selector publication retains its shared lease and reports the fault without secret contents', t => {
  const f = fixture(t);
  const service = new StorageReconciliation({ rootUser: () => true }, {
    ...f.ports,
    replace(filename, bytes) {
      fs.writeFileSync(filename, bytes);
      throw Error('private fault');
    },
  });
  const plan = service.plan(f.input);
  assert.throws(() => service.apply(f.input, plan.confirmSha256), error =>
    error.message === 'storage-selector-update-unconfirmed' && error.uncertain);
  assert.deepEqual(f.trace, ['acquire', 'detach']);
  assert.deepEqual(fs.readFileSync(f.main), f.portable);
});

test('runtime storage evidence reads exact owned Docker rows and only exposes selectors', () => {
  const id = 'e'.repeat(64);
  const calls = [];
  const host = { run(binary, args) {
    assert.equal(binary, 'docker');
    assert.equal(args[0], '--host=unix:///var/run/docker.sock');
    calls.push(args);
    if (args[2] === 'ls') {
      if (args[1] === 'volume') return 'system_configuration';
      return args.includes('label=com.docker.compose.project=system') ? id : '';
    }
    if (args[1] === 'volume') {
      assert.deepEqual(args.slice(1), ['volume', 'inspect', 'system_configuration']);
      return JSON.stringify([{ Name: 'system_configuration', Driver: 'local',
        Options: { type: 'none', o: 'bind', device: '/fixture/configuration' } }]);
    }
    assert.deepEqual(args.slice(1), ['container', 'inspect', id]);
    return JSON.stringify([{ Id: id, Name: '/system_bootstrapper_1', State: { Running: false, Status: 'exited' },
      Config: { Labels: { 'com.docker.compose.project': 'system', 'com.docker.compose.service': 'bootstrapper' },
        Env: ['PERSISTENT_DIR=/fixture', 'SEED_UUID=witnessed', 'PRIVATE=must-not-expose'] },
      Mounts: [{ Destination: '/state', Type: 'volume', Name: 'system_configuration' }] }]);
  } };
  assert.deepEqual(inspectStorageRuntime(host), {
    active: [], volumes: { system_configuration: '/fixture/configuration' }, controller: { id, stateDirectory: '/fixture/configuration',
      selectors: { PERSISTENT_DIR: '/fixture', SEED_UUID: 'witnessed' } },
  });
  assert.equal(calls.length, 5);
});

test('storage administration accepts only explicit local commands and exact apply inputs', () => {
  assert.equal(parseStorageAdministration(['reconcile', 'plan', '--selection', '/chosen']).persistenceEnv,
    '/etc/system-bootstrapper/persistence.env');
  assert.throws(() => parseStorageAdministration(['reconcile', 'apply', '--selection', '/chosen']), /invalid-storage-administration/);
  assert.throws(() => parseStorageAdministration(['checkpoints', 'apply', '--checkout', '/chosen', '--confirm', 'a'.repeat(64)]), /invalid-storage-checkpoint/);
  assert.throws(() => parseStorageAdministration(['checkpoints', 'apply', '--checkout', '/chosen', '--checkpoint', 'gitlab:../outside',
    '--confirm', 'a'.repeat(64)]), /invalid-storage-checkpoint/);
});


test('planned storage paths detect writers in separately named runner pools or other containers without reading their environment', () => {
  const ids=['1'.repeat(64),'2'.repeat(64),'3'.repeat(64)];
  const host={run(_,args){
    if(args[1]==='volume')return '';
    if(args[2]==='ls')return args.includes('--all')?'':ids.join('\n');
    assert(args.includes('--format'));assert(args.every(arg=>!arg.includes('.Env')));
    return ids.map((id,index)=>JSON.stringify({id,mounts:[{Type:'bind',RW:index!==1,Source:index===2?'/other':'/platform/runners'}]})).join('\n');
  }};
  assert.deepEqual(inspectStorageRuntime(host,['/platform']).active,[ids[0]]);
});
