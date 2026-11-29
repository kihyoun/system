'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CheckpointRetention } = require('../../apps/bootstrapper/dist/modules/storage/checkpointCatalog');
const { inventory } = require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/checkpointFiles');
const sha = (input) => crypto.createHash('sha256').update(input).digest('hex');
const revision = 'a'.repeat(40);
const writable = (name, bytes) => fs.writeFileSync(name, bytes, { mode: 0o600 });
const json = (name, value) => writable(name, JSON.stringify(value));
const mkdir = (directory) => fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-checkpoints-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  mkdir(path.join(root, 'configuration/.projects.env'));
  mkdir(path.join(root, 'host/letsencrypt'));
  mkdir(path.join(root, 'gitlab/data'));
  mkdir(path.join(root, 'recovery'));
  writable(path.join(root, '.system-bootstrapper-volume'), 'system-bootstrapper-persistence-v1\n');
  const main = fs.readFileSync(path.resolve(__dirname, '../../infrastructure/system/.docker.env.example')).subarray(0, 1184);
  return { root, main };
}

function makeGitlab(root, name, at, phase = 'promoted') {
  const directory = path.join(root, 'configuration/gitlab-upgrades', name);
  mkdir(path.join(directory, 'gitlab/data'));
  mkdir(path.join(directory, 'configuration'));
  writable(path.join(directory, 'gitlab/data/database'), 'fixture data');
  const value = {
    format: 'system-gitlab-cold-checkpoint-v1', sourceRevision: revision, createdAt: at,
    plan: {
      format: 'system-gitlab-upgrade-plan-v1', sourceRevision: revision,
      checkpointDir: '/state/gitlab-upgrades/' + name,
      fromImageId: 'sha256:' + '1'.repeat(64), toImageId: 'sha256:' + '2'.repeat(64),
    },
    entries: inventory(directory),
  };
  const bytes = JSON.stringify(value);
  writable(path.join(directory, 'checkpoint.json'), bytes);
  json(path.join(directory, 'operation.json'), {
    format: 'system-gitlab-upgrade-operation-v1', phase,
    checkpointSha256: sha(bytes), toImage: 'gitlab:fixture', sourceRevision: revision,
  });
  return directory;
}

function makePaired(f, name, completedAt) {
  const directory = path.join(f.root, 'recovery/controller-updates', name);
  mkdir(directory);
  const before = Buffer.concat([f.main, Buffer.from('\nBOOTSTRAPPER_IMAGE=older\n')]);
  const after = Buffer.concat([f.main, Buffer.from('\nBOOTSTRAPPER_IMAGE=newer\n')]);
  writable(path.join(directory, 'main-before.env'), before);
  writable(path.join(directory, 'main-after.env'), after);
  const configurationBeforeSha256 = sha(before);
  json(path.join(directory, 'baseline-before.json'), {
    schemaVersion: 1, configurationFiles: { 'configuration/.docker.env': configurationBeforeSha256 },
  });
  json(path.join(directory, 'verification.json'), {
    passed: true, authenticatedFetchMatchesSavedBytes: true, cubeExact: true,
  });
  json(path.join(directory, 'operation.json'), {
    format: 'system-public-controller-update-v1', phase: 'completed', completedAt, databaseRewound: false,
    leaseOperation: 'f'.repeat(32), configurationBeforeSha256, configurationAfterSha256: sha(after),
  });
  return directory;
}

const date = (day) => '2026-01-' + String(day).padStart(2, '0') + 'T00:00:00.000Z';

test('checkpoint policy preserves latest verified, public dependencies, explicit pins and incomplete history', t => {
  const f = fixture(t);
  const old = makeGitlab(f.root, 'old', date(1));
  const current = makeGitlab(f.root, 'current', date(5));
  const pinned = makeGitlab(f.root, 'pinned', date(2));
  const uncertain = makeGitlab(f.root, 'uncertain', date(3), 'checkpoint-complete');
  const corrupt = makeGitlab(f.root, 'corrupt', date(9));
  writable(path.join(corrupt, 'gitlab/data/database'), 'changed');
  const referenced = makePaired(f, 'linked', date(2));
  const replacement = makePaired(f, 'replacement', date(5));
  const pairedObsolete = makePaired(f, 'obsolete', date(1));
  const link = path.join(f.root, 'recovery/controller-updates/not-owned');
  fs.symlinkSync(old, link);
  writable(path.join(f.root, 'recovery/checkpoint-pins'), 'gitlab:pinned\n');
  const upgrade = path.join(f.root, 'recovery/public-upgrades/retained');
  mkdir(upgrade);
  json(path.join(upgrade, 'plan.json'), {
    format: 'system-public-upgrade-plan-v1',
    checkpoint: referenced,
    gitlabPrerequisite: { checkpoint: pinned },
  });

  const storage = new CheckpointRetention();
  const plan = storage.plan(f.root, 'gitlab:old');
  const result = Object.fromEntries(plan.checkpoints.map(row => [row.id, row]));
  assert.ok(plan.confirmSha256);
  assert.equal(result['gitlab:current'].reason, 'latest-verified-recovery');
  assert.equal(result['gitlab:pinned'].reason, 'pinned-or-referenced');
  assert.equal(result['gitlab:uncertain'].state, 'incomplete');
  assert.equal(result['gitlab:corrupt'].state, 'ambiguous');
  assert.equal(result['paired:linked'].reason, 'pinned-or-referenced');
  assert.equal(result['paired:replacement'].reason, 'latest-verified-recovery');
  assert.equal(result['paired:not-owned'].state, 'ambiguous');
  assert.equal(storage.plan(f.root, 'gitlab:current').confirmSha256, undefined);
  assert.deepEqual(storage.apply(f.root, 'gitlab:old', plan.confirmSha256), { status: 'removed', checkpoint: 'gitlab:old' });
  const pairedPlan = storage.plan(f.root, 'paired:obsolete');
  storage.apply(f.root, 'paired:obsolete', pairedPlan.confirmSha256);
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(pairedObsolete));
  [current, pinned, uncertain, corrupt, referenced, replacement].forEach(directory => assert.ok(fs.existsSync(directory)));
});

test('malformed dependencies, live operation and changed approval prevent deletion', t => {
  const f = fixture(t);
  const older = makeGitlab(f.root, 'old', date(1));
  makeGitlab(f.root, 'current', date(2));
  const target = 'gitlab:old';
  const storage = new CheckpointRetention();
  const review = storage.plan(f.root, target);
  const lock = path.join(f.root, 'configuration/.storage-operation-lock');
  mkdir(lock);
  assert.equal(storage.plan(f.root, target).checkpoints.find(row => row.id === target).reason, 'live-operation-active');
  assert.throws(() => storage.apply(f.root, target, review.confirmSha256), /checkpoint-plan-changed-or-protected/);
  fs.rmdirSync(lock);
  const unknown = path.join(f.root, 'configuration/gitlab-prerequisites/fault');
  mkdir(unknown);
  writable(path.join(unknown, 'preparation.json'), 'untrusted');
  assert.equal(storage.plan(f.root, target).checkpoints.find(row => row.id === target).reason, 'dependency-inventory-unverified');
  assert.throws(() => storage.apply(f.root, target, review.confirmSha256), /checkpoint-plan-changed-or-protected/);
  fs.rmSync(unknown, { recursive: true });
  const altered = new CheckpointRetention({ acquire() {
    writable(path.join(f.root, 'recovery/checkpoint-pins'), target + '\n');
    return { describe: () => ({ held: [] }), assertIdle() {}, release() {}, detach() {} };
  } });
  assert.throws(() => altered.apply(f.root, target, review.confirmSha256), /checkpoint-plan-changed-or-protected/);
  assert.ok(fs.existsSync(older));
});

test('interrupted retirement quarantines only the explicit old checkpoint and retains recovery barriers', t => {
  const f = fixture(t);
  const older = makeGitlab(f.root, 'old', date(1));
  const replacement = makeGitlab(f.root, 'current', date(2));
  const storage = new CheckpointRetention();
  const review = storage.plan(f.root, 'gitlab:old');
  const remove = fs.rmSync;
  try {
    fs.rmSync = (filename, options) => {
      if (path.basename(filename).startsWith('.retired-old-')) {
        throw Error('fixture-storage-io-failure');
      }
      return remove(filename, options);
    };
    assert.throws(() => storage.apply(f.root, 'gitlab:old', review.confirmSha256), error =>
      error.message === 'checkpoint-retirement-unconfirmed' && error.uncertain);
  } finally {
    fs.rmSync = remove;
  }
  assert.ok(!fs.existsSync(older));
  assert.ok(fs.existsSync(replacement));
  assert.ok(fs.existsSync(path.join(f.root, 'configuration/.storage-operation-lock')));
  assert.ok(fs.readdirSync(path.dirname(older)).some(name => name.startsWith('.retired-old-')));
});
