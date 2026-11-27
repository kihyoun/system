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
