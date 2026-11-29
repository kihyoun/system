'use strict';

require('../../apps/bootstrapper/node_modules/reflect-metadata');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { GuidedUpgradeService } = require('../../apps/bootstrapper/dist/modules/host/guidedUpgrade.service');
const { GuidedUpgradeModule, parseGuidedUpgrade } = require('../../apps/bootstrapper/dist/modules/host/guidedUpgradeEntry');
const { NestFactory } = require('../../apps/bootstrapper/node_modules/@nestjs/core');
const { UpgradeReadCredentialService } = require('../../apps/bootstrapper/dist/modules/gitlab-provision/upgradeReadCredential.service');
const { directory, writeStatus } = require('../../apps/bootstrapper/dist/modules/storage/backupRecord');
const graph = require('../../infrastructure/releases/upgrade-paths.json');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const body = (value) => JSON.stringify(value) + '\n';
const privateFile = (file, value) => fs.writeFileSync(file, value, { mode: 0o600 });
const mkdir = (pathname) => fs.mkdirSync(pathname, { recursive: true, mode: 0o700 });
const revision = 'a'.repeat(40);
const migrationDigest = 'b'.repeat(64);
const checkpointDigest = 'c'.repeat(64);
const backupId = 'd'.repeat(32);

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-upgrade-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function fixture(t, databaseMigration = true) {
  const root = temp(t);
  const edge = graph.transitions.find(edge => edge.databaseMigration === databaseMigration);
  assert.ok(edge, 'production graph must cover this test path');
  const trace = [];
  const flags = {};
  const state = path.join(root, 'configuration');
  const config = { _root: root, _main: path.join(state, '.docker.env'),
    SEED_DIR: path.join(root, 'backup-device'), GITLAB_HOST: 'own.example.test', GITLAB_DOMAIN_MODE: '2' };
  const input = { operation: 'plan', checkout: root, persistenceEnv: path.join(root, 'persistence.env'),
    directory: path.join(root, 'recovery/guided-upgrades/selected'), repository: 'owner/system', target: edge.to,
    backupFile: path.join(root, 'before.zip'), postBackupFile: path.join(root, 'after.zip'), timeout: 60, backupTimeout: 60 };
  mkdir(state);
  privateFile(config._main, 'initial config');
  privateFile(path.join(state, '.release-images.json'), 'initial receipt');
  privateFile(input.persistenceEnv, 'explicit private selector');
  const target = { graph, raw: Buffer.from('target'), proofBytes: Buffer.from('proof'),
    release: { sourceRevision: revision }, security: {}, metadata: {} };
  let native = 'not-started';
  let paired = 'not-started';
  let nativeRecoveryPublished = true;

  const service = new GuidedUpgradeService(
    { rootUser: () => true, environment: {} },
    { async settings() { return { ...config, version: paired === 'completed' ? edge.to : edge.from }; } },
    {
      async inputs() { return target; },
      verifyHost() { trace.push('host-preflight'); },
      async syncIdle() { trace.push('sync-idle'); },
      async installed(selected) { return { version: selected.version, source: { revision } }; },
    },
    {
      async target(_config, file) {
        assert.ok(path.isAbsolute(file));
        if (flags.rejectPostTarget && file === input.postBackupFile && paired === 'completed') {
          throw Error('fixture-backup-target-unavailable');
        }
      },
      async matching(_config, dir, plan) {
        const post = path.basename(dir).startsWith('post-backup-');
        trace.push(post ? 'post-backup' : 'pre-migration-backup');
        assert.equal(plan.configurationSha256, sha(fs.readFileSync(config._main)));
        if (post && flags.postFault) {
          privateFile(path.join(dir, 'backup-operation.json'), body({ id: backupId }));
          throw Error('fixture-post-backup-unconfirmed');
        }
        privateFile(path.join(dir, 'backup.json'), 'fixture verified pair');
      },
    },
    {
      async execute(request) {
        trace.push('gitlab-' + request.operation);
        const checkpointDir = path.join(state, 'gitlab-upgrades/public-' + path.basename(request.directory));
        if (request.operation === 'promote') {
          assert.equal(request.confirmation, migrationDigest);
          native = 'promoted';
          privateFile(config._main, 'migrated db configuration');
          if (flags.lostMigrationResponse) throw Error('fixture-lost-migration-response');
        }
        if (request.operation === 'rollback') {
          assert.equal(request.confirmation, checkpointDigest);
          if (paired === 'rolled-back') assert.ok(request.pairedCheckpoint);
          native = 'restored-checkpoint';
        }
        if (request.operation === 'status') {
          return { checkpointDir, checkpointSha256: checkpointDigest, locked: flags.migrationLocked === true, phase: native };
        }
        return { checkpointDir, planSha256: migrationDigest };
      },
    },
    {
      source: { verifyCheckout(value, checkout) { assert.equal(value.sourceRevision, revision); assert.equal(checkout, root); } },
      async execute(request) {
        trace.push('paired-' + request.operation);
        if (request.operation !== 'status') {
          assert.equal(request.tokenFile, undefined);
          assert.equal(typeof request.gitlabRead.get, 'function');
        }
        if (request.operation === 'plan') {
          mkdir(request.directory);
          const bytes = body({
            format: 'system-public-upgrade-plan-v1', targetVersion: edge.to, installedVersion: edge.from,
            repository: input.repository, targetSha256: sha(target.raw), provenanceSha256: sha(target.proofBytes),
            configurationBackup: request.backupFile, configurationSha256: sha(fs.readFileSync(config._main)),
            checkpoint: root + '/recovery/controller-updates/guided-selected',
            gitlabPrerequisite: databaseMigration ? { checkpoint: request.gitlabCheckpoint, checkpointSha256: checkpointDigest } : null,
          });
          privateFile(path.join(request.directory, 'plan.json'), bytes);
          return { confirmPlanSha256: sha(bytes) };
        }
        if (request.operation === 'apply') {
          assert.equal(request.confirmation, sha(fs.readFileSync(path.join(request.directory, 'plan.json'))));
          paired = 'completed';
          privateFile(config._main, 'upgraded runtime configuration');
        }
        if (request.operation === 'recover') {
          if (flags.interruptPairedRecovery) {
            paired = 'rollback-started';
            flags.interruptPairedRecovery = false;
            throw Error('fixture-interrupted-paired-rollback');
          }
          paired = 'rolled-back';
          if (flags.loseNativeRecoveryPublication) {
            flags.loseNativeRecoveryPublication = false;
            nativeRecoveryPublished = false;
            throw Error('fixture-native-rollback-coordinator-lost');
          }
          nativeRecoveryPublished = true;
        }
        return {
          controller: paired,
          operation: { phase: paired === 'rolled-back' && !nativeRecoveryPublished ? 'completed' : paired, version: edge.to, sourceRevision: revision,
            dataSampleVerified: true, configurationPreserved: true, runnerRegistryOperationalChecks: true,
            databaseRewound: false },
        };
      },
    },
    { verify() { trace.push('verify-cold-checkpoint'); return { checkpointSha256: checkpointDigest }; } },
    {
      inspect() { return undefined; },
      async use(_opts, action) { return action('read-only-memory-credential'); },
    },
    { withCredential(url, secret) {
      assert.equal(url, 'https://own.example.test');
      assert.equal(secret, 'read-only-memory-credential');
      return { async get() {}, async pages() {} };
    } },
  );
  t.mock.method(service, 'verifyBackup', (_config, dir) => {
    assert.equal(fs.readFileSync(path.join(dir, 'backup.json'), 'utf8'), 'fixture verified pair');
    return { operation: backupId, receiptSha256: sha('fixture verified pair') };
  });
  return { service, input, trace, flags, state, root, edge, target };
}

const apply = (fixture, plan) => ({ ...fixture.input, operation: 'apply', confirmation: plan.confirmPlanSha256 });

test('guided upgrade verifies protected backup, database checkpoint and paired upgrade before post-backup', async t => {
  const f = fixture(t);
  const plan = await f.service.execute(f.input);
  assert.equal(plan.gitlab.planSha256, migrationDigest);
  assert.ok(!f.trace.includes('gitlab-promote'));
  assert.ok(!f.trace.includes('paired-apply'));
  await assert.rejects(f.service.execute({ ...apply(f, plan), confirmation: '0'.repeat(64) }), /approved-plan-mismatch/);
  const result = await f.service.execute(apply(f, plan));
  assert.equal(result.upgrade, 'verified');
  assert.equal(result.postBackup.state, 'verified');
  assert.equal(result.gitlabCheckpointSha256, checkpointDigest);
  const ordered = ['pre-migration-backup', 'gitlab-promote', 'verify-cold-checkpoint', 'paired-plan', 'paired-apply', 'post-backup'];
  assert.deepEqual(f.trace.filter(value => ordered.includes(value)), ordered);
  await f.service.execute(apply(f, plan));
  assert.equal(f.trace.filter(value => value === 'gitlab-promote').length, 1);
  assert.equal(f.trace.filter(value => value === 'post-backup').length, 1);
});

test('a completed GitLab migration is checked and adopted after a lost response without rerunning it', async t => {
  const f = fixture(t);
  const plan = await f.service.execute(f.input);
  f.flags.lostMigrationResponse = true;
  await assert.rejects(f.service.execute(apply(f, plan)), /lost-migration-response/);
  mkdir(plan.gitlab.checkpoint);
  privateFile(path.join(plan.gitlab.checkpoint, 'operation.json'), body({
    phase: 'checkpoint-complete', checkpointSha256: checkpointDigest,
  }));
  const inspected = await f.service.execute({ ...f.input, operation: 'status' });
  assert.equal(inspected.phase, 'gitlab-started');
  assert.equal(inspected.gitlabRecovery.checkpointSha256, checkpointDigest);
  f.flags.migrationLocked = true;
  await assert.rejects(f.service.execute(apply(f, plan)), /gitlab-outcome-unconfirmed/);
  assert.ok(!f.trace.includes('paired-apply'));
  f.flags.migrationLocked = false;
  const result = await f.service.execute(apply(f, plan));
  assert.equal(result.upgrade, 'verified');
  assert.equal(f.trace.filter(value => value === 'gitlab-promote').length, 1);
  await assert.rejects(f.service.execute({ ...apply(f, plan), operation: 'recover-gitlab',
    checkpointConfirmation: checkpointDigest }), /settled-paired-boundary/);
  assert.equal((await f.service.execute({ ...apply(f, plan), operation: 'recover-paired' })).phase, 'paired-rolled-back');
  assert.equal((await f.service.execute({ ...apply(f, plan), operation: 'recover-gitlab',
    checkpointConfirmation: checkpointDigest })).phase, 'gitlab-rolled-back');
  assert.ok(f.trace.indexOf('gitlab-rollback') > f.trace.indexOf('paired-recover'));
  await f.service.execute({ ...apply(f, plan), operation: 'recover-gitlab', checkpointConfirmation: checkpointDigest });
  assert.equal(f.trace.filter(value => value === 'gitlab-rollback').length, 1);
});

test('interrupted paired recovery resumes the exact native rollback and settles without replay', async t => {
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  await f.service.execute(apply(f, plan));
  const recover = { ...apply(f, plan), operation: 'recover-paired' };
  f.flags.interruptPairedRecovery = true;
  await assert.rejects(f.service.execute(recover), /fixture-interrupted-paired-rollback/);
  assert.equal((await f.service.execute({ ...f.input, operation: 'status' })).phase, 'paired-recovery-started');
  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal(f.trace.filter(value => value === 'paired-recover').length, 2);
});

test('guided paired recovery distinguishes failed credential acquisition from a native dispatch', async t => {
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  await f.service.execute(apply(f, plan));
  const recover = { ...apply(f, plan), operation: 'recover-paired' };
  const status = { ...f.input, operation: 'status' };
  const credentials = f.service.credentials;
  const unavailable = Error('gitlab-native-request-incomplete');
  const denied = t.mock.method(credentials, 'use', async () => { throw unavailable; });
  await assert.rejects(f.service.execute(recover), error => error === unavailable);
  assert.equal((await f.service.execute(status)).phase, 'verified');
  assert.ok(!f.trace.includes('paired-recover'));

  let reconciled = false;
  t.mock.method(credentials, 'inspect', () => ({ state: reconciled ? 'revoked' : 'requested' }));
  credentials.reconcile = async () => { reconciled = true; };
  await assert.rejects(f.service.execute(recover), /upgrade-read-credential-reconciliation-required/);
  assert.equal(denied.mock.callCount(), 1);
  assert.ok(!f.trace.includes('paired-recover'));
  const released = await f.service.execute({ ...recover, operation: 'recover-credential' });
  assert.equal(released.phase, 'verified');
  assert.equal(released.credential, 'revoked');
  denied.mock.restore();

  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal(f.trace.filter(value => value === 'paired-recover').length, 1);
});

test('guided recovery delegates completed but unpublished native rollback to the settlement path', async t => {
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  await f.service.execute(apply(f, plan));
  const recover = {...apply(f, plan), operation: 'recover-paired'};
  f.flags.loseNativeRecoveryPublication = true;
  await assert.rejects(f.service.execute(recover), /native-rollback-coordinator-lost/);
  assert.equal((await f.service.execute({...f.input, operation: 'status'})).phase, 'paired-recovery-started');
  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal(f.trace.filter(value => value === 'paired-recover').length, 2);
});

test('post-upgrade backup reserves earlier destinations and refuses to redirect a completed receipt', async t => {
  const f = fixture(t, false);
  const input = {...f.input, postBackupFile: undefined};
  const plan = await f.service.execute(input);
  const verified = await f.service.execute(apply({...f, input}, plan));
  assert.equal(verified.postBackup.state, 'available-on-request');
  const backup = {...apply({...f, input}, plan), operation: 'backup'};
  // Even without an existing ZIP to trigger O_EXCL, the before path is reserved.
  await assert.rejects(f.service.execute({...backup, postBackupFile: input.backupFile}), /backup-filenames-must-differ/);
  const after = await f.service.execute({...backup, postBackupFile: f.input.postBackupFile});
  assert.equal(after.postBackup.state, 'verified');
  await assert.rejects(f.service.execute({...backup, postBackupFile: path.join(f.root, 'another.zip')}),
    /guided-post-backup-already-verified-for-another-path/);
  const repeated = await f.service.execute({...backup, postBackupFile: f.input.postBackupFile});
  assert.deepEqual(repeated.postBackup, after.postBackup);
  assert.equal(f.trace.filter(value => value === 'post-backup').length, 1);
});

test('post-upgrade failed backup cannot change migration success and is retried only after a settled failure', async t => {
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  assert.ok(plan.initialPairedPlanSha256);
  assert.ok(!f.trace.some(value => value.startsWith('gitlab-')));
  f.flags.postFault = true;
  const verified = await f.service.execute(apply(f, plan));
  assert.equal(verified.upgrade, 'verified');
  assert.equal(verified.postBackup.state, 'unconfirmed');
  const retry = { ...apply(f, plan), operation: 'backup', postBackupFile: path.join(f.root, 'retry.zip') };
  await assert.rejects(f.service.execute(retry), /guided-post-backup-outcome-unconfirmed/);
  const record = directory(f.state, backupId);
  mkdir(record);
  writeStatus(record, {
    format: 'system-coordinated-backup-v1', id: backupId, state: 'failed', phase: 'failed',
    startedAt: '2026-01-01T00:00:00Z', seed: null, configuration: { status: 'unavailable' },
  });
  f.flags.postFault = false;
  const completed = await f.service.execute(retry);
  assert.equal(completed.upgrade, 'verified');
  assert.equal(completed.postBackup.state, 'verified');
  assert.equal(f.trace.filter(value => value === 'paired-apply').length, 1);
  assert.equal(f.trace.filter(value => value === 'post-backup').length, 2);
});

test('guided CLI requires reviewed identities and accepts no manually supplied API token selector', () => {
  const input = ['--checkout', '/tree', '--persistence-env', '/state', '--plan-dir', '/report'];
  assert.equal(parseGuidedUpgrade([...input, '--target', '2.1.0', '--backup-file', '/before.zip']).operation, 'plan');
  assert.throws(() => parseGuidedUpgrade([...input, '--operation', 'apply']), /explicit-inputs/);
  assert.throws(() => parseGuidedUpgrade([...input, '--operation', 'apply', '--confirm-plan', 'a'.repeat(64), '--token-file', '/secret']), /Unknown option/);
  assert.throws(() => parseGuidedUpgrade([...input, '--operation', 'recover-gitlab', '--confirm-plan', 'a'.repeat(64)]), /explicit-inputs/);
});

test('guided CLI composes the native host and GitLab credential providers in one module', async () => {
  const app = await NestFactory.createApplicationContext(GuidedUpgradeModule, { logger: false, abortOnError: false });
  try {
    assert.ok(app.get(GuidedUpgradeService));
    assert.ok(app.get(UpgradeReadCredentialService));
  } finally {
    await app.close();
  }
});

function authority(t) {
  const dir = temp(t);
  const opts = { directory: dir, checkout: dir, configDirectory: dir };
  const flags = {};
  const calls = [];
  let issued;
  const existing = { context: { containerId: '3'.repeat(64), checkout: dir },
    account: { id: 2, username: 'controller-automation' }, credential: { id: 3, token: 'protected-authorizing-credential' } };
  const service = new UpgradeReadCredentialService({ async existing() { return existing; } },
    { async request(context, token, verb, route, input) {
      assert.equal(context, existing.context);
      assert.equal(token, existing.credential.token);
      calls.push([verb, route]);
      if (route === 'user') return { status: 200, value: { id: 2, username: 'controller-automation', state: 'active', is_admin: true } };
      if (route === 'personal_access_tokens/self') return { status: 200, value: { id: 3, user_id: 2, active: true, revoked: false } };
      if (verb === 'POST') {
        assert.equal(route, 'users/2/personal_access_tokens');
        assert.deepEqual(input.scopes, ['read_api']);
        assert.ok(Date.parse(input.expires_at) > Date.now());
        if (!flags.absent) issued = { id: 4, name: input.name, scopes: input.scopes, expires_at: input.expires_at,
          user_id: 2, revoked: false, active: true, token: 'short-lived-read-test-secret' };
        if (flags.lost || flags.absent) throw Error('fixture-lost-response');
        return { status: 201, value: issued };
      }
      if (route.startsWith('personal_access_tokens?')) return { status: 200, value: issued ? [issued] : [] };
      assert.equal(route, 'personal_access_tokens/4');
      if (verb === 'DELETE') {
        if (!flags.revocationIncomplete) Object.assign(issued, { revoked: true, active: false });
        if (flags.lostDelete) throw Error('fixture-lost-revoke-response');
      }
      return { status: 200, value: issued };
    } });
  return { service, opts, flags, calls };
}

test('temporary credential carries read_api only and lost revocation response needs verified readback', async t => {
  const f = authority(t);
  f.flags.lostDelete = true;
  assert.equal(await f.service.use(f.opts, async value => {
    assert.equal(value, 'short-lived-read-test-secret');
    assert.equal(f.service.inspect(f.opts.directory).state, 'issued');
    return 'read completed';
  }), 'read completed');
  assert.equal(f.service.inspect(f.opts.directory).state, 'revoked');
  const saved = fs.readFileSync(path.join(f.opts.directory, 'read-credential.json'), 'utf8');
  assert.ok(!saved.includes('short-lived-read-test-secret') && !saved.includes('protected-authorizing-credential'));
});

test('an uncertain create is revoked only by exact ownership evidence and absent readback cannot authorize a retry', async t => {
  const f = authority(t);
  f.flags.lost = true;
  await assert.rejects(f.service.use(f.opts, async () => assert.fail('unknown token used')), /lost-response/);
  assert.equal(f.service.inspect(f.opts.directory).state, 'revoked');
  f.flags.absent = true;
  await assert.rejects(f.service.use(f.opts, async () => assert.fail()), /revocation-unconfirmed/);
  assert.equal(f.service.inspect(f.opts.directory).state, 'requested');
  const posts = f.calls.filter(([verb]) => verb === 'POST').length;
  await assert.rejects(f.service.use(f.opts, async () => assert.fail()), /reconciliation-required/);
  assert.equal(f.calls.filter(([verb]) => verb === 'POST').length, posts);
});

test('an issued token remains visibly unsettled until explicit reconciliation verifies revocation', async t => {
  const f = authority(t);
  f.flags.revocationIncomplete = true;
  await assert.rejects(f.service.use(f.opts, async () => 'verified operation result'), /revocation-unconfirmed/);
  assert.equal(f.service.inspect(f.opts.directory).state, 'issued');
  f.flags.revocationIncomplete = false;
  await f.service.reconcile(f.opts);
  assert.equal(f.service.inspect(f.opts.directory).state, 'revoked');
  assert.equal(f.calls.filter(([verb]) => verb === 'POST').length, 1);
});

function injectNativeJournalFailure(fs, journal, flag) {
  if (!fs.existsSync(flag)) return () => {};
  const stage = fs.readFileSync(flag, 'utf8');
  const { renameSync, fsyncSync, openSync } = fs;
  const failure = Error('fixture-rollback-journal-' + stage);
  let published = false;
  let denyReadback = false;
  fs.renameSync = (source, destination) => {
    if (destination !== journal || !fs.existsSync(flag)) return renameSync(source, destination);
    fs.unlinkSync(flag);
    if (stage === 'after-rename') {
      renameSync(source, destination);
      published = true;
      return;
    }
    denyReadback = stage === 'unreadable';
    throw failure;
  };
  fs.fsyncSync = descriptor => {
    if (published && fs.fstatSync(descriptor).isDirectory()) {
      published = false;
      throw failure;
    }
    return fsyncSync(descriptor);
  };
  fs.openSync = (filename, ...args) => {
    if (denyReadback && filename === journal) {
      denyReadback = false;
      throw Error('fixture-rollback-journal-readback-denied');
    }
    return openSync(filename, ...args);
  };
  return () => Object.assign(fs, { renameSync, fsyncSync, openSync });
}

async function nativePublicRecovery(runtime, root, request, injectJournalFailure) {
  const fs = require('node:fs'), path = require('node:path');
  const assert = require('node:assert/strict'), crypto = require('node:crypto');
  const { ControllerLeaseService } = require(runtime + '/controllerLease.service');
  const { ControllerRollbackSequenceService } = require(runtime + '/controllerRollbackSequence.service');
  const { PairedUpdateService } = require(runtime + '/pairedUpdate.service');
  const { PublicUpgradeService } = require(runtime + '/publicUpgrade.service');
  const { UpgradeLifecycleService } = require(runtime + '/upgradeLifecycle.service');
  const { RecoveryImageService } = require(runtime + '/recoveryImages');
  const { PublicUpgradeTransportService } = require(path.join(runtime, '../testing/publicUpgradeTransport.service'));
  const names = ['system_bootstrapper_1', 'system_wizard_1'];
  const state = path.join(root, 'configuration');
  const checkpoint = path.join(root, 'recovery/controller-updates/guided-selected');
  const fixture = path.join(root, 'transport');
  const journal = path.join(checkpoint, 'operation.json');
  const trace = event => fs.appendFileSync(path.join(root, 'native-trace.jsonl'), JSON.stringify(event) + '\n');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const config = { _root: root, _main: path.join(state, '.docker.env') };
  const images = new Map();
  const recovery = read(path.join(checkpoint, 'baseline-before.json')).selectedImages;
  const after = read(path.join(root, 'fixture-selected.json'));
  const active = () => fs.existsSync(path.join(fixture, 'compose-ran'));
  const current = name => ({
    Id: (name === names[1] ? '2' : active() ? '3' : '4').repeat(64),
    Image: (active() ? recovery : after)[name].imageId,
    Config: {Labels:{'com.docker.compose.project':'system',
      'com.docker.compose.service': name === names[0] ? 'bootstrapper' : 'wizard'}},
    State: { Running: active() || !fs.existsSync(path.join(fixture, 'stopped')) },
  });
  const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

  const runner = { run(command, argv) {
    assert.equal(command, 'docker');
    assert.deepEqual(argv.slice(0, 3), ['--host=unix:///var/run/docker.sock', 'image', 'inspect']);
    return JSON.stringify([{ Id: images.get(argv[3]) }]);
  } };
  const lease = new ControllerLeaseService();
  const context = {
    config, operation: () => lease.operation,
    acquire: operation => operation ? lease.adopt({root}, operation) : lease.acquire({root}),
    finish: failed => lease.finish(failed),
    critical: () => { lease.critical = true; },
    pairedBaseline() {},
    rollbackServices: () => Object.fromEntries(names.map(name => [name, current(name)])),
    inspect: name => current(name === names[1] ? names[1] : names[0]),
    reload() {},
    async docker(args, _timeout, _stdin, reference) {
      if (args[0] === 'image') {
        if (args[1] === 'load') {
          const owner = read(path.join(state, '.gitlab-upgrade-lock/controller-owner.json'));
          trace({action:'image-load', phase:read(journal).phase, owner:owner.operation,
            journalOwner:read(journal).leaseOperation});
          const role = path.basename(args[3]).includes('-a-') ? names[0] : names[1];
          if (fs.existsSync(path.join(fixture, 'fail-image-prefix-once'))) {
            fs.unlinkSync(path.join(fixture, 'fail-image-prefix-once'));
            throw Error('fixture-early-retained-image-load-failed');
          }
          assert.equal(fs.readFileSync(args[3], 'utf8'), role + '\n');
          const id = recovery[role].imageId;
          images.set(id, id);
          return '';
        }
        if (args[1] === 'inspect') return JSON.stringify([{Id:images.get(args[2])}]);
        if (args[1] === 'ls') return '';
        assert.equal(args[1], 'tag');
        images.set(args[3], images.get(args[2]));
        return '';
      }
      if (args[0] === 'compose') {
        trace({action:'compose',phase:read(journal).phase, alias:/^system-bootstrapper-recovery:/.test(reference)});
        const transport = new PublicUpgradeTransportService();
        const result = await transport.docker('docker', args, {
          ...process.env, SYSTEM_PUBLIC_UPGRADE_FIXTURE: fixture, BOOTSTRAPPER_IMAGE: reference,
        });
        if (result.status) throw Error('fixture-native-compose-' + result.status);
        return '';
      }
      if (args[0] === 'stop') fs.writeFileSync(path.join(fixture, 'stopped'), '');
      else assert.equal(args[0], 'update');
      return '';
    },
    services: () => Object.fromEntries(names.map(name => [name, current(name)])),
    waitReady: () => {
      assert(active());
      assert.equal(read(journal).recoveredConfigurationSha256, sha(fs.readFileSync(config._main)));
      return { passed: true };
    },
  };
  const paired = new PairedUpdateService(runner, { verifyCheckout: () => {} },
    { manifestAbsent: () => {} }, { context: () => context }, {},
    new RecoveryImageService(runner), {}, {}, new ControllerRollbackSequenceService({}));
  const publicUpgrade = new PublicUpgradeService({ rootUser: () => true, environment: {} },
    { settings: () => config }, {}, {}, {}, {}, {}, paired, {}, {},
    new UpgradeLifecycleService(), {}, {}, {}, {});
  const restoreFs = injectJournalFailure(fs, journal, path.join(fixture, 'journal-publication-failure'));
  try {
    const result = await publicUpgrade.execute({ ...request,
      ...(request.operation === 'recover' ? { gitlabRead: {} } : {}),
    });
    process.stdout.write(JSON.stringify(result));
  } finally {
    restoreFs();
    lease.detach();
  }
}

function nativeGuidedRecovery(t, f, plan, failure) {
  const { execFileSync } = require('node:child_process');
  const fixtures = path.join(f.root, 'transport'), checkpoint = path.join(f.root, 'recovery/controller-updates/guided-selected');
  const before = path.join(checkpoint, 'main-before.env');
  const journal = path.join(checkpoint, 'operation.json');
  mkdir(fixtures); mkdir(checkpoint);
  privateFile(path.join(f.root, 'VERSION'), plan.edge.to + '\n');
  mkdir(path.join(f.state, '.projects.env'));
  mkdir(path.join(f.root, 'host/letsencrypt'));
  mkdir(path.join(plan.pairedDirectory, 'images'));
  const cube = fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8').slice(0, 1184);
  const container = 'system_bootstrapper_1', wizard = 'system_wizard_1';
  const previousController = { reference:'docker.io/example/controller@sha256:'+'1'.repeat(64),
    imageId:'sha256:'+'5'.repeat(64), restartPolicy:{Name:'no'} };
  const previousWizard = { reference:'docker.io/example/wizard@sha256:'+'2'.repeat(64), imageId:'sha256:'+'6'.repeat(64) };
  const currentController = { ...previousController, imageId:'sha256:'+'7'.repeat(64) };
  const currentWizard = { ...previousWizard, imageId:'sha256:'+'8'.repeat(64) };
  const original = cube + "\nexport BOOTSTRAPPER_IMAGE='" + previousController.reference + "'\n" +
    "export WIZARD_IMAGE='" + previousWizard.reference + "'\n";
  const upgraded = original + '# candidate configuration\n';
  privateFile(before,original); privateFile(path.join(f.state,'.docker.env'),upgraded);
  const stat = fs.statSync(before);
  const earlier = '9'.repeat(32);
  privateFile(journal,body({
    format:'system-public-controller-update-v1',phase:'completed',leaseOperation:earlier,
    completedAt:'2026-01-01T00:00:00.000Z',databaseRewound:false,otherServiceImagesPreserved:true,
    configurationChangedOnlyReleaseImages:true,
    release:{sourceRevision:revision}, wizard:currentWizard,controller:currentController,previousController,previousWizard,
    configurationBeforeSha256:sha(original),configurationAfterSha256:sha(upgraded),
    configurationMetadata:{mode:stat.mode&0o777,uid:stat.uid,gid:stat.gid}}));
  privateFile(path.join(f.root,'fixture-selected.json'),body({[container]:currentController,[wizard]:currentWizard}));
  privateFile(path.join(checkpoint,'baseline-before.json'),body({
    selectedImages:{[container]:previousController,[wizard]:previousWizard},
    configurationFiles:{'configuration/.docker.env':sha(original)},
  }));
  privateFile(path.join(plan.pairedDirectory,'operation.json'),body({format:'system-public-upgrade-operation-v1',phase:'completed'}));
  const descriptors={};
  for(const [role,selected,name,letter] of [
    ['controller',previousController,container,'a'],['wizard',previousWizard,wizard,'b'],
  ]){
    const file='images/controller-'+letter+'-aaaa.tar.gz', content=name+'\n';
    privateFile(path.join(plan.pairedDirectory,file),content);
    descriptors[role]={file,imageId:selected.imageId,sha256:sha(content)};
  }
  privateFile(path.join(plan.pairedDirectory,'previous-images.json'),body(descriptors));
  if (failure === 'changed-archive') {
    privateFile(path.join(plan.pairedDirectory, descriptors.controller.file), 'changed fixture archive\n');
  }
  privateFile(path.join(fixtures,'images.tsv'),
    previousController.reference.replace(/^docker.io\//, '') + '\t' + previousController.imageId + '\tprevious\n' +
    previousWizard.reference.replace(/^docker.io\//, '') + '\t' + previousWizard.imageId + '\tprevious\n');
  privateFile(path.join(fixtures,'offline-recovery'),'previous transport disabled\n');
  const compose = path.join(fixtures,'docker-compose.native');
  fs.writeFileSync(compose,'#!'+process.execPath+'\nrequire("node:fs").writeFileSync('+
    JSON.stringify(path.join(fixtures,'compose-ran'))+', "owned fixture");\n',{mode:0o700});
  // Keep the exact real Compose one-shot for the late scenario; the early
  // failure represents the unobserved prefix before that condition can run.
  if (failure && failure !== 'changed-archive') privateFile(path.join(fixtures, failure), 'one-shot\n');
  const runtime = path.resolve(__dirname,'../../apps/bootstrapper/dist/modules/host');
  t.mock.method(f.service.paired,'execute',request=>{
    const portable={...request,signal:undefined,gitlabRead:undefined,progress:undefined};
    const worker = '(' + nativePublicRecovery.toString() + ')(process.argv[1],process.argv[2],JSON.parse(process.argv[3]),' +
      injectNativeJournalFailure.toString() + ').catch(error=>{process.stderr.write(error.message);process.exitCode=1;});';
    try {
      return JSON.parse(execFileSync(process.execPath,['-e',worker,runtime,f.root,JSON.stringify(portable)],
        {encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}));
    } catch(error) {
      if (!error.status) throw error;
      throw Error(String(error.stderr).trim().split('\n').at(-1));
    }
  });
  return {
    journal, earlier, descriptors, previousController, previousWizard, fixtures,
    trace: path.join(f.root, 'native-trace.jsonl'),
    owners: [
      'configuration/.gitlab-upgrade-lock',
      'configuration/.storage-operation-lock',
      'host/letsencrypt/.system-bootstrapper-certificate-lock',
      'configuration/.projects.env/.wizard.env.environments.lock',
    ].map(name => path.join(f.root, name, 'controller-owner.json')),
  };
}

for (const [label, failure, expected] of [
  ['retained image prefix','fail-image-prefix-once','fixture-early-retained-image-load-failed'],
  ['native Compose one-shot','fail-recovery-once','fixture-native-compose-88'],
]) test('guided recovery resumes a real native journal after '+label+' interruption', async t => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root for private controller configuration');
    return;
  }
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  await f.service.execute(apply(f,plan));
  const native = nativeGuidedRecovery(t,f,plan,failure);
  const recover = {...apply(f,plan),operation:'recover-paired'};
  await assert.rejects(f.service.execute(recover),{message:expected});
  const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
  const first = read(native.journal);
  const owners = native.owners.map(file => fs.existsSync(file) ? read(file) : undefined);
  assert(!fs.existsSync(path.join(native.fixtures, failure)));
  assert(!fs.existsSync(path.join(native.fixtures, 'compose-ran')));
  assert.equal((await f.service.execute({...f.input,operation:'status'})).phase,'paired-recovery-started');
  if (failure === 'fail-recovery-once') {
    const foreign = native.owners.at(-1);
    const originalOwner = fs.readFileSync(foreign);
    const replacement = body({ ...JSON.parse(originalOwner), operation: 'e'.repeat(32) });
    privateFile(foreign, replacement);
    const commandsBefore = fs.readFileSync(native.trace);
    await assert.rejects(f.service.execute(recover), /controller-recovery-lease-ownership-mismatch/);
    assert.equal(fs.readFileSync(foreign, 'utf8'), replacement);
    assert.deepEqual(fs.readFileSync(native.trace), commandsBefore);
    assert.deepEqual(read(native.journal), first);
    privateFile(foreign, originalOwner);
  }
  const retry = await f.service.execute(recover).catch(error => ({error:error.message}));
  assert.deepEqual({nativePhase:first.phase,leaseMatches:owners.every(owner =>
    owner?.operation===first.leaseOperation && owner.storageLease==='live-v1'),
    guidedOutcome:retry.phase??retry.error},
  {nativePhase:'rollback-started',leaseMatches:true,guidedOutcome:'paired-rolled-back'});
  assert.notEqual(first.leaseOperation,native.earlier);
  const settled = read(native.journal);
  assert.equal(settled.phase,'rolled-back');
  assert.equal(settled.databaseRewound,false);
  assert.equal(settled.leaseOperation,first.leaseOperation);
  assert(native.owners.every(file => !fs.existsSync(path.dirname(file))));
  const retained = read(path.join(f.state,'.release-images.recovered.json'));
  const { retainedRecoveryAlias } = require('../../apps/bootstrapper/dist/modules/host/recoveryImages');
  const runtime = fs.readFileSync(path.join(f.state,'.docker.env'), 'utf8');
  for (const [role, previous, key] of [
    ['controller',native.previousController,'BOOTSTRAPPER_IMAGE'],
    ['wizard',native.previousWizard,'WIZARD_IMAGE'],
  ]) {
    const reference = retainedRecoveryAlias(previous.reference, previous.imageId, native.descriptors[role].sha256);
    assert.equal(retained.images[role].imageId, previous.imageId);
    assert.equal(retained.images[role].reference, reference);
    assert(runtime.includes('export ' + key + "='" + reference + "'"));
  }
  assert.equal(retained.configurationSha256, sha(runtime));
  const commands = fs.readFileSync(native.trace,'utf8').trim().split('\n').map(JSON.parse);
  if (failure === 'fail-image-prefix-once') {
    const firstLoad = commands.find(event => event.action === 'image-load');
    assert.equal(firstLoad.phase, 'rollback-started');
    assert.equal(firstLoad.owner, firstLoad.journalOwner);
  }
  const compose = commands.filter(event => event.action === 'compose');
  assert.equal(compose.length, failure === 'fail-recovery-once' ? 2 : 1);
  assert(compose.every(event => event.phase === 'rollback-started' && event.alias));
  assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
  assert.equal((await f.service.execute({...f.input,operation:'status'})).phase, 'paired-rolled-back');
  assert.deepEqual(fs.readFileSync(native.trace,'utf8').trim().split('\n').map(JSON.parse),commands);
});

test('guided recovery retains indeterminate intent after a nonmutating retained archive refusal', async t => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root for private controller configuration');
    return;
  }
  const f = fixture(t, false);
  const plan = await f.service.execute(f.input);
  await f.service.execute(apply(f, plan));
  const native = nativeGuidedRecovery(t, f, plan, 'changed-archive');
  const recovery = {...apply(f, plan), operation: 'recover-paired'};
  const prior = fs.readFileSync(native.journal);
  await assert.rejects(f.service.execute(recovery), /previous-image-archive-changed/);
  assert.deepEqual(fs.readFileSync(native.journal), prior);
  assert(native.owners.every(file => !fs.existsSync(path.dirname(file))));
  assert.equal((await f.service.execute({...f.input,operation:'status'})).phase, 'paired-recovery-started');
  await assert.rejects(f.service.execute(recovery), /guided-paired-recovery-unconfirmed/);
  assert(!fs.existsSync(native.trace), 'no daemon mutation is authorized');
});


for (const stage of ['before-rename', 'after-rename', 'unreadable', 'adopted-before-rename']) {
  test('guided rollback journal publication handles ' + stage, async t => {
    if (process.getuid() !== 0) {
      t.skip('requires namespace root for private controller configuration');
      return;
    }
    const f = fixture(t, false);
    const plan = await f.service.execute(f.input);
    await f.service.execute(apply(f, plan));
    const adopted = stage === 'adopted-before-rename';
    const native = nativeGuidedRecovery(t, f, plan, adopted ? 'fail-image-prefix-once' : undefined);
    const recover = { ...apply(f, plan), operation: 'recover-paired' };
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    if (adopted) {
      await assert.rejects(f.service.execute(recover), { message: 'fixture-early-retained-image-load-failed' });
    }

    const prior = fs.readFileSync(native.journal);
    const configuration = fs.readFileSync(path.join(f.state, '.docker.env'));
    const fault = adopted ? 'before-rename' : stage;
    const marker = path.join(native.fixtures, 'journal-publication-failure');
    privateFile(marker, fault);
    await assert.rejects(f.service.execute(recover), { message: 'fixture-rollback-journal-' + fault });
    assert(!fs.existsSync(marker));
    assert.deepEqual(fs.readFileSync(path.join(f.state, '.docker.env')), configuration);
    assert(!fs.existsSync(path.join(native.fixtures, 'compose-ran')));
    assert.equal((await f.service.execute({ ...f.input, operation: 'status' })).phase, 'paired-recovery-started');

    const current = read(native.journal);
    if (stage !== 'after-rename') assert.deepEqual(fs.readFileSync(native.journal), prior);
    if (adopted) {
      const events = fs.readFileSync(native.trace, 'utf8').trim().split('\n').map(JSON.parse);
      assert.deepEqual(events.map(event => event.action), ['image-load', 'image-load', 'image-load']);
      assert(events.every(event => event.owner === current.leaseOperation && event.journalOwner === current.leaseOperation));
    } else {
      assert(!fs.existsSync(native.trace), 'journal failure precedes any image or Compose dispatch');
    }
    if (stage === 'before-rename') {
      assert(native.owners.every(file => !fs.existsSync(path.dirname(file))));
    } else {
      const operation = read(native.owners[0]).operation;
      assert.notEqual(operation, native.earlier);
      assert(native.owners.every(file => read(file).operation === operation));
      if (stage !== 'unreadable') assert.equal(operation, current.leaseOperation);
    }

    if (stage === 'after-rename' || adopted) {
      assert.equal(current.phase, 'rollback-started');
      assert.equal((await f.service.execute(recover)).phase, 'paired-rolled-back');
      assert.equal(read(native.journal).leaseOperation, current.leaseOperation);
      assert(native.owners.every(file => !fs.existsSync(path.dirname(file))));
    } else {
      assert.equal(current.phase, 'completed');
      await assert.rejects(f.service.execute(recover), { message: 'guided-paired-recovery-unconfirmed' });
      assert(!fs.existsSync(native.trace));
    }
  });
}
