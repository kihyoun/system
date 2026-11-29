'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {checksum, pairedZip, readyFixture}=require('../shared/coordinated-backup-fixture');
const workflow=require('../../apps/bootstrapper/dist/api/operations/coordinatedBackupWorkflow');
const native=require('../../apps/bootstrapper/dist/modules/storage/coordinatedBackup');
const {operationDirectory}=require('../../apps/bootstrapper/dist/modules/storage/backupRecord');
const {exportBackupPair}=require('../../apps/bootstrapper/dist/modules/storage/backupExport');
const {StorageError}=require('../../apps/bootstrapper/dist/modules/storage/types');
async function fixture(run) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sync-backup-'));
  const previous=process.env.SYSTEM_CONFIG_DIR;process.env.SYSTEM_CONFIG_DIR=root;
  try {await run(root);} finally {if(previous===undefined)delete process.env.SYSTEM_CONFIG_DIR;else process.env.SYSTEM_CONFIG_DIR=previous;fs.rmSync(root,{recursive:true,force:true});}
}
function persistReadyBackup(root, id) {
  const operation = operationDirectory(root, id, true);
  const statusFile = path.join(operation, 'status.json');
  const zipFile = path.join(operation, 'bootstrapper.zip');
  const {status, bytes} = readyFixture(id);
  native.writeStatus(operation, {...status, helperCompletedAt: status.completedAt});
  fs.writeFileSync(zipFile, bytes, {mode: 0o600});
  return {operation, statusFile, zipFile, bytes};
}

test('status and matching configuration preserve exact historical IDs with leading zeros', () => fixture(root => {
  const ids = ['0'.repeat(32), '0'.repeat(30) + 'a1'];
  for (const id of ids) {
    const {operation, zipFile, bytes} = persistReadyBackup(root, id);
    assert.equal(operation, path.join(root, '.coordinated-backups', id));
    assert.equal(operationDirectory(root, id), operation);
    const status = workflow.backupWorkflowStatus(id);
    assert.equal(status.id, id);
    assert.equal(status.state, 'ready');
    assert.equal(status.retention, undefined);
    assert.equal(status.pairAvailability, undefined);
    const download = workflow.backupWorkflowDownload(id);
    assert.equal(download.filename, zipFile);
    assert.equal(download.sha256, checksum(bytes));
    assert.deepEqual(download.bytes, bytes);
  }
  assert.deepEqual(fs.readdirSync(path.join(root, '.coordinated-backups')).sort(), ids);
}));

test('backup record entry points reject malformed and nonstring IDs before changing state', () => fixture(root => {
  const valid = 'a'.repeat(32);
  const invalid = [
    '', valid.slice(1), valid + 'a', valid.slice(0, -1) + 'g', valid.toUpperCase(), valid + ' ', valid + '\n',
    'not-an-operation-id', null, undefined, 0, {}, [valid], new String(valid),
    {toString() { assert.fail('operation IDs must not be coerced'); }},
  ];
  const invalidOperation = error => error instanceof StorageError && error.code === 'invalid-backup-operation';
  const seed = path.join(root, 'unused-seed');
  const output = path.join(root, 'configuration.zip');
  for (const id of invalid) {
    assert.throws(() => operationDirectory(root, id, true), invalidOperation);
    assert.throws(() => workflow.backupWorkflowStatus(id), invalidOperation);
    assert.throws(() => workflow.backupWorkflowDownload(id), invalidOperation);
    assert.throws(() => exportBackupPair(root, id, seed, output), invalidOperation);
    assert.deepEqual(fs.readdirSync(root), []);
  }
}));

test('backup status and ZIP readers require real operation directories and private regular files', () => fixture(root => {
  const id = 'b'.repeat(32);
  const {operation, statusFile, zipFile, bytes} = persistReadyBackup(root, id);
  const retained = path.join(root, 'retained-operation');
  fs.renameSync(operation, retained);
  fs.symlinkSync(retained, operation, 'dir');
  const unsafeDirectory = error => error instanceof StorageError && error.code === 'unsafe-backup-directory';
  assert.throws(() => workflow.backupWorkflowStatus(id), unsafeDirectory);
  assert.throws(() => workflow.backupWorkflowDownload(id), unsafeDirectory);
  assert(fs.lstatSync(operation).isSymbolicLink());
  fs.unlinkSync(operation);
  fs.renameSync(retained, operation);

  for (const [file, read] of [
    [statusFile, () => workflow.backupWorkflowStatus(id)],
    [zipFile, () => workflow.backupWorkflowDownload(id)],
  ]) {
    const untouched = fs.readFileSync(file);
    const regular = file + '.private';
    fs.renameSync(file, regular);
    fs.symlinkSync(regular, file);
    assert.throws(read, {code: 'ELOOP'});
    fs.unlinkSync(file);
    fs.linkSync(regular, file);
    const invalidFile = error => error instanceof StorageError && error.code === 'invalid-backup-file';
    assert.throws(read, invalidFile);
    fs.unlinkSync(file);
    fs.renameSync(regular, file);
    fs.chmodSync(file, 0o640);
    assert.throws(read, invalidFile);
    fs.chmodSync(file, 0o600);
    assert.deepEqual(fs.readFileSync(file), untouched);
  }
  assert.equal(workflow.backupWorkflowStatus(id).state, 'ready');
  assert.deepEqual(workflow.backupWorkflowDownload(id).bytes, bytes);
}));

test('ready exports cannot download until native helper cleanup is witnessed; ZIP tamper is rejected',()=>fixture(root=>{
  const id='a'.repeat(32),operation=native.directory(root,id);fs.mkdirSync(operation,{recursive:true});
  const { status, bytes } = readyFixture(id);
  fs.writeFileSync(path.join(operation,'bootstrapper.zip'),bytes,{mode:0o600});
  native.writeStatus(operation,status);
  assert.equal(workflow.backupWorkflowStatus(id).state,'interrupted');
  assert.throws(()=>workflow.backupWorkflowDownload(id),/configuration-backup-unavailable/);
  native.writeStatus(operation,{...status,helperCompletedAt:new Date().toISOString()});
  assert.equal(workflow.backupWorkflowDownload(id).filename,path.join(operation,'bootstrapper.zip'));
  fs.appendFileSync(path.join(operation,'bootstrapper.zip'),'tamper');
  assert.throws(()=>workflow.backupWorkflowDownload(id),/configuration-backup-checksum-mismatch/);
  assert.throws(()=>workflow.backupWorkflowStatus('../outside'),/invalid-backup-operation/);
}));
test('one active operation excludes another start; lost completion remains interrupted without false success', () => fixture(async root => {
  const launched = Promise.withResolvers();
  const completed = Promise.withResolvers();
  let calls = 0;
  const child = {
    run(command, args, options) {
      calls++;
      assert.equal(command, process.execPath);
      assert(args[0].endsWith('/dist/cli/main.js'));
      assert.deepEqual(args.slice(1), ['storage', 'launch', 'harvest']);
      assert.match(options.env.SYSTEM_COORDINATED_BACKUP, /^[a-f0-9]{32}$/);
      assert.equal(options.timeout, null);
      return launched.promise;
    }
  };
  const start = () => workflow.startBackupWorkflow(child, completed.resolve);
  const status = start();
  assert.equal(status.state, 'working');
  assert.equal(status.phase, 'preflight');
  assert.throws(start, /storage-operation-busy/);
  assert.equal(workflow.backupWorkflowStatus(status.id).state, 'working');
  assert.equal(calls, 1);

  launched.reject(Error('private stderr must not leak'));
  await completed.promise;
  const result = workflow.backupWorkflowStatus(status.id);
  assert.equal(result.state, 'interrupted');
  assert.equal(result.configuration.status, 'unavailable');
  assert.ok(!JSON.stringify(result).includes('private stderr'));

  fs.mkdirSync(path.join(root, '.storage-operation-lock'));
  assert.throws(start, /storage-operation-busy/);
}));

test('authenticated reads refuse mismatched ZIP contents even when the complete archive hash matches', () => fixture(root => {
  const id = 'e'.repeat(32);
  const operation = native.directory(root, id);
  fs.mkdirSync(operation, { recursive: true });
  const { status, association, environment } = readyFixture(id);
  const bytes = pairedZip({ ...association, generation: 'other-seed' }, environment);
  fs.writeFileSync(path.join(operation, 'bootstrapper.zip'), bytes, { mode: 0o600 });
  native.writeStatus(operation, {
    ...status, helperCompletedAt: new Date().toISOString(),
    configuration: { ...status.configuration, sha256: checksum(bytes) },
  });
  assert.throws(() => workflow.backupWorkflowDownload(id), /invalid-backup-seed-identity/);
}));

test('persisted latest operation is discoverable without the browser session, and pin precedes launch', () => fixture(async root => {
  const launched = Promise.withResolvers(), completed = Promise.withResolvers();
  assert.equal(workflow.backupWorkflowLatest(), null);
  const child = { run(command, args, options) {
    const id = options.env.SYSTEM_COORDINATED_BACKUP;
    const status = JSON.parse(fs.readFileSync(path.join(native.directory(root,id),'status.json')));
    assert.equal(status.retention, 'protected');
    assert.equal(status.phase, 'preflight');
    return launched.promise;
  } };
  const first = workflow.startBackupWorkflow(child, completed.resolve, true);
  assert.equal(workflow.backupWorkflowLatest().id, first.id);
  const operation = native.directory(root, first.id);
  native.writeStatus(operation, { ...first, state:'interrupted', error:'original-outcome' });
  launched.reject(Error('secondary-outcome'));
  await completed.promise;
  assert.equal(workflow.backupWorkflowLatest().error, 'original-outcome');
}));

test('the CLI and native reader export only a uniquely matching named Seed and ZIP', () => fixture(root => {
  const { readBackupPair, parseBackupPair, pairedSeedForRestore } = require('../../apps/bootstrapper/dist/modules/storage/backupPair');
  const { inventory } = require('../../apps/bootstrapper/dist/modules/storage/manifest');
  const seedRoot = path.join(root, 'seed');
  const snapshot = path.join(seedRoot, 'snapshots/chosen');
  for (const runtime of ['srv', 'ssl', 'letsencrypt']) {
    fs.mkdirSync(path.join(snapshot, runtime), { recursive: true });
  }
  const sample = path.join(snapshot, 'srv', 'data');
  fs.writeFileSync(sample, 'known Seed payload');
  const manifest = Buffer.from(JSON.stringify({
    format: 'system-bootstrapper-seed-v2', consistency: 'gitlab-stopped',
    completedAt: '2026-01-01T00:00:00.000Z', gitlabImage: 'gitlab/test:1',
    gitlabImageId: 'sha256:' + 'b'.repeat(64), runnerImage: '', entries: inventory(snapshot),
  }));
  fs.writeFileSync(path.join(snapshot,'manifest.json'), manifest, { mode: 0o600 });
  fs.symlinkSync('snapshots/other', path.join(seedRoot, 'current'));

  const id = '0'.repeat(31) + '9';
  const location = native.directory(root, id);
  fs.mkdirSync(location, { recursive: true });
  const { status, bytes } = readyFixture(id, { generation: 'chosen', manifestSha256: checksum(manifest), retention: 'managed' });
  const zip = path.join(location, 'bootstrapper.zip');
  fs.writeFileSync(zip, bytes, { mode: 0o600 });
  native.writeStatus(location, { ...status, helperCompletedAt: new Date().toISOString() });
  assert.deepEqual(pairedSeedForRestore(zip, seedRoot), { generation: 'chosen', manifestSha256: checksum(manifest) });
  const historical = path.join(root, 'historical.zip');
  fs.writeFileSync(historical, pairedZip(undefined,[['.docker.env','historical configuration']]));
  assert.equal(pairedSeedForRestore(historical,seedRoot),undefined);
  const corrupt = path.join(root,'corrupt.zip');
  const {association}=readyFixture(id,{generation:'chosen',manifestSha256:checksum(manifest)});
  fs.writeFileSync(corrupt,pairedZip(association,[['.docker.env','unmatched configuration']]));
  assert.throws(()=>pairedSeedForRestore(corrupt,seedRoot),/configuration-backup-entry-checksum-mismatch/);

  const output = path.join(root, 'configuration.zip');
  fs.writeFileSync(output + '.json', 'foreign data', { mode: 0o600 });
  assert.throws(() => exportBackupPair(root, id, seedRoot, output), /backup-export-conflicts-with-existing-file/);
  assert(!fs.existsSync(output), 'destination conflict must not leave a new ZIP');
  fs.unlinkSync(output + '.json');
  fs.writeFileSync(output, bytes, { mode: 0o600 });
  const exported = exportBackupPair(root, id, seedRoot, output);
  assert.equal(exported.destination.configuration, output);
  assert.equal(exported.destination.descriptor, output + '.json');
  assert.deepEqual(parseBackupPair(JSON.parse(fs.readFileSync(output+'.json'))), exported.pair);
  assert.throws(() => parseBackupPair({...exported.pair, token:'private'}), /invalid-backup-pair-descriptor/);
  assert.equal(fs.statSync(output+'.json').mode & 0o777, 0o600);
  assert.deepEqual(exportBackupPair(root, id, seedRoot, output), exported, 'idempotent retry must not clobber');

  fs.writeFileSync(sample, 'invalid Seed payload');
  assert.throws(() => readBackupPair(root,id,seedRoot), /seed-payload-invalid/);
  native.writeStatus(location, { ...status, helperCompletedAt: new Date().toISOString(), pairAvailability: 'expired' });
  assert.throws(() => readBackupPair(root,id,seedRoot), /paired-seed-expired/);
  assert.deepEqual(workflow.backupWorkflowDownload(id).bytes, bytes);
}));

test('operation retention eligibility protects historical, partial, unverified and explicitly pinned pairs', () => fixture(root => {
  const { eligiblePairedSeeds } = require('../../apps/bootstrapper/dist/modules/storage/backupPair');
  const seedRoot = path.join(root,'seed');
  for (const [key, retention, state] of [
    ['a','managed','ready'], ['b','protected','ready'], ['c',undefined,'ready'],
    ['d','managed','partial'], ['e','managed','ready']
  ]) {
    const id = key.repeat(32), generation = 'generation-' + key;
    fs.mkdirSync(path.join(seedRoot,'snapshots',generation),{recursive:true});
    const { status, bytes } = readyFixture(id,{generation,retention});
    const operation = native.directory(root,id);
    fs.mkdirSync(operation,{recursive:true});
    fs.writeFileSync(path.join(operation,'bootstrapper.zip'),key === 'e' ? Buffer.from('tampered') : bytes,{mode:0o600});
    native.writeStatus(operation,{...status,state,helperCompletedAt:new Date().toISOString()});
  }
  const replacement = { generation:'new', completedAt:'2026-01-02T00:00:00.000Z' };
  const eligible = eligiblePairedSeeds(root,replacement,seedRoot);
  assert.deepEqual([...eligible.keys()], ['generation-a']);
  eligible.get('generation-a').expire();
  assert.equal(workflow.backupWorkflowStatus('a'.repeat(32)).pairAvailability,'expired');
  assert.ok(workflow.backupWorkflowDownload('a'.repeat(32)).bytes.length>0);
  assert.equal(workflow.backupWorkflowStatus('b'.repeat(32)).pairAvailability,'available');
}));

test('an uncertain CLI submission sends the authenticated start once and remains discoverable', async () => {
  const { BackupSyncClient } = require('../../apps/bootstrapper/dist/modules/host/backupSyncClient');
  const { parseBackupArguments } = require('../../apps/bootstrapper/dist/cli/backup');
  const calls = [];
  const id = 'e'.repeat(32);
  const client = new BackupSyncClient({
    SYNC_ENABLE:'true', SYNC_HOST:'sync.example.test', SYNC_DOMAIN_MODE:'2',
    SYNC_USER:'name', SYNC_PASS:'never logged',
  }, {
    async http(url, _signal, body, headers) {
      calls.push(new URL(url).pathname);
      switch (calls.at(-1)) {
        case '/login':
          return {status:200,body:Buffer.from(JSON.stringify({accessToken:'fixture'}))};
        case '/command/backup':
          assert.deepEqual(body,{});
          assert.equal(headers.Authorization,'Bearer fixture');
          throw Error('connection closed after server started');
        default:
          return {status:200, body:Buffer.from(JSON.stringify({...readyFixture(id).status,
            state:'working',phase:'harvesting',completedAt:undefined}))};
      }
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(client.start(signal),/backup-submission-unconfirmed-check-backup-status/);
  const status = await client.status(id,signal);
  assert.equal(status.phase,'harvesting');
  assert.deepEqual(calls,['/login','/command/backup','/backup/'+id]);
  assert.equal(parseBackupArguments(['--checkout','/repo','--wait','--json']).wait,true);
  assert.equal(parseBackupArguments(['status','--checkout','/repo']).id,undefined);
  assert.throws(()=>parseBackupArguments(['status',id,'--checkout','/repo','--wait']),/invalid-backup-command/);
});

test('unsettled host cleanup keeps earlier generations and preserves the independently verified replacement', () => fixture(root => {
  const seedRoot = path.join(root,'seed');
  const predecessor = '1'.repeat(32), replacement = '2'.repeat(32);
  for (const [id, generation, completedAt] of [
    [predecessor, 'prior', '2026-01-01T00:00:00.000Z'],
    [replacement, 'replacement', '2026-01-02T00:00:00.000Z'],
  ]) {
    const operation = native.directory(root,id);
    fs.mkdirSync(operation,{recursive:true});
    fs.mkdirSync(path.join(seedRoot,'snapshots',generation),{recursive:true});
    const {status,bytes} = readyFixture(id,{generation,completedAt,retention:'managed'});
    const receipt = {...status, pairVerifiedAt:completedAt,
      ...(id===predecessor ? {helperCompletedAt:completedAt} : {retentionPhase:'pending'})};
    native.writeStatus(operation,receipt);
    fs.writeFileSync(path.join(operation,'bootstrapper.zip'),bytes,{mode:0o600});
  }
  assert.throws(()=>workflow.backupWorkflowDownload(replacement),/configuration-backup-unavailable/);
  const lease = path.join(root,'.storage-operation-lock');
  fs.mkdirSync(lease);
  assert.equal(native.helperCompleted(root,replacement,'system-storage-harvest-'+'1'.repeat(24)),false);
  const status=workflow.backupWorkflowStatus(replacement);
  assert.equal(status.state,'interrupted');
  assert.equal(status.error,'storage-lease-release-unconfirmed');
  assert.equal(status.configuration.status,'ready');
  assert.ok(workflow.backupWorkflowDownload(replacement).bytes.length);
  assert.equal(workflow.backupWorkflowStatus(predecessor).pairAvailability,'available');
  assert(fs.existsSync(path.join(seedRoot,'snapshots/prior')));
}));

test('a separate ongoing retention helper does not cause the observer to announce safe completion', () => fixture(async root => {
  const launched = Promise.withResolvers(), completed = Promise.withResolvers();
  const child = { run() { return launched.promise; } };
  const {id} = workflow.startBackupWorkflow(child,completed.resolve);
  const operation = native.directory(root,id);
  const {status,bytes}=readyFixture(id,{retention:'managed'});
  native.writeStatus(operation,{...status, pairVerifiedAt:status.completedAt,
    helperCompletedAt:status.completedAt, retentionPhase:'pruning'});
  fs.writeFileSync(path.join(operation,'bootstrapper.zip'),bytes,{mode:0o600});
  assert.equal(workflow.backupWorkflowStatus(id).phase,'retaining-seed');
  assert.equal(workflow.backupWorkflowStatus(id).state,'working');

  launched.reject(Error('helper completion lost'));
  await completed.promise;
  const observed = workflow.backupWorkflowStatus(id);
  assert.equal(observed.state,'interrupted');
  assert.equal(observed.retentionError,'seed-retention-incomplete');
  assert.deepEqual(workflow.backupWorkflowDownload(id).bytes,bytes);
}));
