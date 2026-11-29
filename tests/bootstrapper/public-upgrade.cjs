const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { fixture, image, reference } = require('./paired-native-fixture.cjs');
const { PublicUpgradeService } = require('../../apps/bootstrapper/dist/modules/host/publicUpgrade.service'),
  { PublicUpgradePlanService } = require('../../apps/bootstrapper/dist/modules/host/publicUpgradePlan.service'),
  {
    PublicUpgradeApplyService,
  } = require('../../apps/bootstrapper/dist/modules/host/publicUpgradeApply.service'),
  { UpgradeLifecycleService } = require('../../apps/bootstrapper/dist/modules/host/upgradeLifecycle.service'),
  { bytesSha } = require('../../apps/bootstrapper/dist/modules/host/releaseSelection.service');
function publicFixture(t) {
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 20 * 1024 ** 3, bsize: 1 }));
  const f = fixture(t, { selected: true }),
    graph = require('../../infrastructure/releases/upgrade-paths.json'),
    previous = {
      version: '1.2.0',
      source: { revision: 'd'.repeat(40), tree: 'e'.repeat(40), wizardRevision: 'f'.repeat(40) },
      images: {
        controller: { reference: reference('0'), imageId: image('0') },
        wizard: { reference: reference('6'), imageId: image('6') },
      },
    };
  fs.writeFileSync(
    path.join(f.directory, 'configuration/.release-images.json'),
    JSON.stringify(previous),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    path.join(f.directory, 'configuration/.release-images.env'),
    'previous-profile\n',
    { mode: 0o600 },
  );
  const input = {
    operation: 'plan',
    checkout: f.directory,
    persistenceEnv: path.join(f.directory, 'storage.env'),
    directory: path.join(f.directory, 'recovery/public-upgrades/target'),
    repository: 'example/system',
    target: '2.0.0',
    backupFile: path.join(f.directory, 'backup.zip'),
    tokenFile: path.join(f.directory, 'token'),
    gitlabCheckpoint: path.join(f.directory, 'gitlab-checkpoint'),
    timeout: 60,
    backupTimeout: 60,
  };
  const lifecycle = new UpgradeLifecycleService(),
    calls = [],
    sample = { digest: 'unchanged' };
  const accepted = {
    raw: fs.readFileSync(f.input.accepted),
    proofBytes: Buffer.from('frozen-proof'),
    metadata: f.metadata,
    release: f.release,
    evidence: {
      evidence: {
        publicUpgrade: {
          fromVersion: previous.version,
          fromSourceRevision: previous.source.revision,
          fromControllerImageId: image('0'),
          fromWizardImageId: image('6'),
        },
      },
    },
    security: f.input.security,
    graph,
  };
  const host = { ...f.host, rootUser: () => true },
    nativeRun = f.host.runner.run;
  f.host.runner.run = (binary, args, options) =>
    args.includes('info')
      ? { status: 0, stdout: f.directory, stderr: '' }
      : nativeRun(binary, args, options);
  const preparation = {
    inputs: async () => accepted,
    installed: async () => previous,
    verifyHost() {},
    syncIdle: async () => {},
  };
  const backup = {
    target: async (_config, filename) => filename,
    matching: async () => {
      calls.push('backup');
      if (f.backupFailure) throw Error('backup-failed');
      if (f.afterBackup) f.afterBackup();
    },
  };
  const archive = {
    save: async (directory, ref, id, source) => {
      calls.push('archive:' + ref);
      const file = 'images/' + id.slice(7) + '.tar.gz';
      fs.writeFileSync(path.join(directory, file), 'retained', { mode: 0o600 });
      return { file, imageId: id, sha256: bytesSha(Buffer.from('retained')), ...source };
    },
  };
  const controller = {
    publicCandidate: () => ({ ...accepted, evidence: f.input.evidence, authority: f.authority }),
  };
  const plans = new PublicUpgradePlanService({}),
    applies = new PublicUpgradeApplyService(lifecycle, {}),
    prerequisite = { verify: () => ({ checkpoint: input.gitlabCheckpoint, verified: true }) };
  const service = new PublicUpgradeService(
    host,
    f.runtime,
    preparation,
    backup,
    plans,
    applies,
    controller,
    f.service,
    f.native,
    prerequisite,
    lifecycle,
    { verifyCheckout() {} },
    archive,
    { sample: async () => sample },
    {
      connect: () => ({
        get: async () => {
          throw Error('unexpected API');
        },
      }),
    },
  );
  Object.assign(f, {
    publicInput: input,
    publicService: service,
    calls,
    accepted,
    sample,
    plan: () => service.execute(input),
    apply: (confirmation, progress) => service.execute({ ...input, operation: 'apply', confirmation, progress }),
    publicJournal: () => JSON.parse(fs.readFileSync(path.join(input.directory, 'operation.json'))),
  });
  return f;
}
test('public native plan and apply retain independent archives before backup and preserve post-backup health and data gates', async (t) => {
  const f = publicFixture(t),
    plan = await f.plan();
  assert.equal(plan.targetVersion, '2.0.0');
  assert.equal(plan.gitlabPrerequisite.verified, true);
  assert.equal(plan.transitions[0].serviceImagesPreserved, false);
  assert(!fs.existsSync(path.join(f.directory, 'recovery/controller-updates/target')));
  const phases = [];
  const result = await f.apply(plan.confirmPlanSha256, (phase) => phases.push(phase));
  assert.deepEqual(phases, ['reading-installation', 'checking-reviewed-plan', 'retaining-previous-images',
    'backup-starting', 'backup-services-resuming', 'paired-update-starting', 'completed']);
  assert.equal(result.phase, 'completed');
  assert(f.calls[0].startsWith('archive:'));
  assert(f.calls[1].startsWith('archive:'));
  assert.equal(f.calls[2], 'backup');
  assert(fs.existsSync(path.join(f.publicInput.directory, 'previous-images.json')));
  assert(fs.existsSync(path.join(f.publicInput.directory, 'post-backup-verification.json')));
  assert.equal(f.rows.system_bootstrapper_1.Image, image('1'));
});
test('public native plan preserves private early and late errors with finite failed-step context', async (t) => {
  const { fixtureDiagnostic } = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry'),
    { publicUpgradePlanFailureStep } = require('../../apps/bootstrapper/dist/modules/host/publicUpgradeFailureContext'),
    diagnostics = require('../e2e/public-upgrade-diagnostics.json');
  for (const step of ['backup-target', 'capture', 'data-sample']) {
    const f = publicFixture(t),
      sentinel = 'private-plan-token:/private/operator/' + step,
      error = Object.freeze(new Error(sentinel)),
      fail = () => { throw error; };
    if (step === 'backup-target') {
      f.publicInput.directory = path.join(f.directory, 'unvalidated-plan');
      f.publicService.backup.target = fail;
    } else if (step === 'capture') f.publicService.runtime.capture = fail;
    else f.publicService.data.sample = async () => fail();
    await assert.rejects(f.plan(), (caught) => {
      assert.strictEqual(caught, error);
      assert.equal(caught.message, sentinel);
      assert(caught instanceof Error);
      assert.equal(publicUpgradePlanFailureStep(caught), step);
      const marker = diagnostics.marker + fixtureDiagnostic(caught, diagnostics);
      assert.equal(marker, diagnostics.marker + 'plan-step-' + step + '-failed');
      assert(!marker.includes(sentinel));
      return true;
    });
    if (step === 'backup-target') {
      assert(!fs.existsSync(f.publicInput.directory), 'early failure creates no unvalidated journal');
    } else {
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(f.publicInput.directory, 'preflight.json'))).phase,
        'failed',
      );
      assert(!fs.existsSync(path.join(f.publicInput.directory, 'plan.json')));
      for (const name of fs.readdirSync(f.publicInput.directory))
        assert(!fs.readFileSync(path.join(f.publicInput.directory, name), 'utf8').includes(sentinel));
    }
  }
});
test('public native apply refuses unconfirmed plans before external calls and retains recovery inputs on backup, health, update or sample failures', async (t) => {
  for (const mode of ['confirmation', 'backup', 'health', 'update', 'sample']) {
    const f = publicFixture(t),
      plan = await f.plan();
    if (mode === 'backup') f.backupFailure = true;
    if (mode === 'health')
      f.afterBackup = () => {
        f.failReadiness = true;
        f.native.host.deadline = Date.now();
      };
    if (mode === 'update') f.failCompose = true;
    if (mode === 'sample')
      f.afterBackup = () => {
        f.sample.digest = 'changed';
      };
    const count = f.commands.length;
    await assert.rejects(f.apply(mode === 'confirmation' ? 'wrong' : plan.confirmPlanSha256));
    if (mode === 'confirmation') {
      assert.equal(f.commands.length, count);
      assert.equal(f.calls.length, 0);
    } else {
      assert.equal(f.publicJournal().phase, 'needs-inspection');
      assert(fs.existsSync(path.join(f.publicInput.directory, 'previous-images.json')));
      if (mode !== 'update') assert(!f.commands.some((args) => args[0] === 'stop'));
    }
  }
});
test('public native coordinator lock excludes concurrent attempts without interrupting the active preflight', async (t) => {
  const f = publicFixture(t);
  let unblock;
  const hold = new Promise((resolve) => {
      unblock = resolve;
    }),
    original = f.publicService.data.sample;
  f.publicService.data.sample = async () => {
    await hold;
    return original();
  };
  const first = f.plan();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(f.publicInput.directory, 'preflight.json'))).phase,
    'checking',
  );
  await assert.rejects(f.plan(), /busy|locked|running|lock/);
  unblock();
  const plan = await first;
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(f.publicInput.directory, 'preflight.json'))).phase,
    'passed',
  );
  assert.equal(typeof plan.confirmPlanSha256, 'string');
});
test('public authority freezes publisher identity without contacting installation CI and rejects missing gates, failed jobs or cross-attempt images', async () => {
  const {
      PublicUpgradePublicationService,
    } = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service'),
    {
      HostReleaseAuthorityService,
    } = require('../../apps/bootstrapper/dist/modules/host/releaseAuthority.service'),
    { PairedControllerService } = require('../../apps/bootstrapper/dist/modules/host/pairedController.service');
  const input = require('../shared/public-upgrade-fixture').publicationFixture(),
    security = require('../../infrastructure/gitlab/security-release.json'),
    root = path.resolve(__dirname, '../..'),
    produced = new PublicUpgradePublicationService({
      verify() {
        throw Error('unexpected checkpoint');
      },
    }).prepare(root, input),
    validator = new HostReleaseAuthorityService({});
  const service = new PairedControllerService(
    undefined,
    undefined,
    validator,
    undefined,
    {
      connect() {
        throw Error('public authority contacted private CI');
      },
    },
    undefined,
  );
  const accepted = service.publicCandidate(produced.metadata, produced.proof, security),
    images = produced.metadata.images;
  assert.equal((await accepted.authority.pipeline()).authority, 'public-github-release');
  await accepted.authority.pair(images.controller.reference, images.wizard.reference);
  produced.metadata.acceptance.candidateJobId++;
  await assert.rejects(accepted.authority.pipeline(), /accepted-inputs-changed/);
  for (const mutate of [
    (proof) => (proof.publication.requiredMergeGate = false),
    (proof) => proof.publication.jobs.pop(),
    (proof) => (proof.publication.jobs[0].status = 'failed'),
    (proof) => proof.publication.jobs[0].pipelineId++,
    (proof) => (proof.release.wizardImageId = image('f')),
  ]) {
    const fresh = new PublicUpgradePublicationService({
        verify() {
          throw Error('unexpected checkpoint');
        },
      }).prepare(root, input),
      proof = JSON.parse(fresh.proof);
    mutate(proof);
    const bytes = Buffer.from(JSON.stringify(proof));
    fresh.metadata.publicUpgrade.sha256 = bytesSha(bytes);
    assert.throws(() => validator.publicInputs(fresh.metadata, bytes, security));
  }
});
function configurationZip(entries) {
  const { crc32 } = require('node:zlib');
  let offset = 0;
  const body = [],
    central = [];
  for (const [name, data] of Object.entries(entries)) {
    const filename = Buffer.from(name),
      raw = Buffer.from(data),
      local = Buffer.alloc(30),
      record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(filename.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt32LE(crc32(raw), 16);
    record.writeUInt32LE(raw.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(offset, 42);
    body.push(local, filename, raw);
    central.push(record, filename);
    offset += 30 + filename.length + raw.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}
test('native matching backup verifies real ZIP bytes, completed Seed and exact live configuration before accepting the pair', async (t) => {
  const {
    PublicUpgradeBackupService,
  } = require('../../apps/bootstrapper/dist/modules/host/publicUpgradeBackup.service');
  for (const mode of [
    'valid',
    'not-completed',
    'not-protected',
    'manifest',
    'configuration',
    'association',
    'missing-file',
    'hash',
  ]) {
    const f = fixture(t),
      seed = path.join(f.directory, 'seed'),
      target = path.join(f.directory, 'retained'),
      generation = 'snapshot-1',
      operation = 'a'.repeat(32),
      manifest = Buffer.from('completed manifest');
    fs.mkdirSync(path.join(seed, 'snapshots', generation), { recursive: true });
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(seed, 'snapshots', generation, 'manifest.json'), manifest);
    const project = Buffer.from('PRIVATE=exact\n');
    fs.writeFileSync(path.join(f.directory, 'configuration/.projects.env/.app.env'), project, {
      mode: 0o600,
    });
    f.config.SEED_DIR = seed;
    const seedIdentity = {
        status: 'completed',
        generation,
        manifestSha256: bytesSha(manifest),
        gitlabImageId: image('3'),
      },
      association = {
        ...seedIdentity,
        format: 'system-backup-pair-v1',
        status: 'matched-completed-seed',
        verified: true,
        operation,
        configurationFiles: [
          { filename: '.docker.env', sha256: bytesSha(f.raw) },
          { filename: '.projects.env/.app.env', sha256: bytesSha(project) },
        ],
      };
    if (mode === 'association') association.operation = 'b'.repeat(32);
    if (mode === 'missing-file') association.configurationFiles.pop();
    const zip = configurationZip({
        'recovery.json': JSON.stringify({ seed: association }),
        '.docker.env': f.raw,
        '.projects.env/.app.env': project,
      }),
      coordinated = path.join(f.directory, 'configuration/.coordinated-backups', operation);
    fs.mkdirSync(coordinated, { recursive: true });
    fs.writeFileSync(path.join(coordinated, 'bootstrapper.zip'), zip, { mode: 0o600 });
    const status = {
      id: operation,
      state: mode === 'not-completed' ? 'failed' : 'ready',
      helperCompletedAt: 'completed',
      ...(mode==='not-protected'?{retention:'managed'}:{}),
      configuration: { status: 'ready', sha256: mode === 'hash' ? 'wrong' : bytesSha(zip) },
      seed: seedIdentity,
    };
    const service = new PublicUpgradeBackupService({}, {});
    service.request = async (_config, route, request) => {
      assert.equal(route,'/command/backup');
      assert.deepEqual(request,{protectSeed:true});
      return status;
    };
    if (mode === 'manifest')
      fs.writeFileSync(path.join(seed, 'snapshots', generation, 'manifest.json'), 'changed');
    if (mode === 'configuration') fs.appendFileSync(f.config._main, 'CHANGED=1\n');
    const plan = {
      configurationBackup: path.join(f.directory, 'backup.zip'),
      configurationSha256: bytesSha(f.raw),
    };
    if (mode === 'valid') {
      await service.matching(f.config, target, plan, 60);
      assert(fs.readFileSync(plan.configurationBackup).equals(zip));
      assert.equal(fs.statSync(plan.configurationBackup).mode & 0o777, 0o600);
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(target, 'backup.json'))).seed.generation,
        generation,
      );
    } else {
      await assert.rejects(service.matching(f.config, target, plan, 60));
      assert(!fs.existsSync(path.join(target, 'backup.json')));
    }
  }
  const f = fixture(t),
    service = new PublicUpgradeBackupService(
      {
        execute: async () => {
          throw Error('missing-backup-medium');
        },
      },
      {},
    );
  f.config.SEED_DIR = '/missing/selected-seed';
  f.config.SEED_MOUNT = '/missing/selected-seed';
  const target = path.join(f.directory, 'fallback/backup.zip');
  await assert.rejects(
    service.target(f.config, target, f.directory, '/selector'),
    /missing-backup-medium/,
  );
  assert(!fs.existsSync(path.dirname(target)));
});
test('native retained-image recovery verifies bytes before loading and creates exact owned aliases without registry access', async (t) => {
  const { RecoveryImageService } = require('../../apps/bootstrapper/dist/modules/host/recoveryImages'),
    f = fixture(t),
    directory = path.join(f.directory, 'retained');
  fs.mkdirSync(path.join(directory, 'images'), { recursive: true });
  const payload = Buffer.from('immutable save archive'),
    file = 'images/controller-a.tar.gz';
  fs.writeFileSync(path.join(directory, file), payload, { mode: 0o600 });
  const descriptor = { file, sha256: bytesSha(payload), imageId: image('0') },
    expected = { controller: { reference: reference('0'), imageId: image('0') } },
    commands = [],
    aliases = new Map();
  const command = async (args) => {
    commands.push(args);
    if (args[1] === 'inspect') return JSON.stringify([{ Id: aliases.get(args[2]) || args[2] }]);
    if (args[1] === 'tag') aliases.set(args[3], args[2]);
    return '';
  };
  const service = new RecoveryImageService();
  await assert.rejects(
    service.restoreRetained(
      directory,
      { controller: { ...descriptor, sha256: 'f'.repeat(64) } },
      expected,
      command,
    ),
    /archive-changed/,
  );
  assert.equal(commands.length, 0);
  const result = await service.restoreRetained(
    directory,
    { controller: descriptor },
    expected,
    command,
  );
  assert.match(result.controller.reference, /^system-bootstrapper-recovery:[a-f0-9]{64}$/);
  assert.equal(result.controller.originalReference, reference('0'));
  assert(commands.some((args) => args[1] === 'load'));
  assert(!commands.some((args) => args.includes('pull')));
  await assert.rejects(
    service.restoreRetained(directory, { controller: descriptor }, expected, async (args) => {
      if (args[1] === 'ls') throw Error('transport-failed');
      return command(args);
    }),
    /transport-failed/,
  );
});
async function completedRollbackFixture(t) {
  const f = publicFixture(t);
  const { retainedRecoveryAlias } = require('../../apps/bootstrapper/dist/modules/host/recoveryImages');
  const { imageAssignment } = require('../../apps/bootstrapper/dist/modules/host/releaseSelection.service');
  const version = f.publicInput.target;
  const provenance = Buffer.from(JSON.stringify({ version, release: f.release }));
  const sha = bytesSha(provenance);
  f.accepted.proofBytes = provenance;
  f.accepted.metadata.publicUpgrade = { sha256: sha };
  f.accepted.raw = Buffer.from(JSON.stringify(f.accepted.metadata));
  f.authority.pipeline = async () => ({ authority: 'public-github-release', provenanceSha256: sha });
  f.authority.pair = async () => ({ authority: 'public-github-release', provenanceSha256: sha });
  const plan = await f.plan();
  await f.apply(plan.confirmPlanSha256);

  const inner = path.join(plan.checkpoint, 'operation.json');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  const state = read(inner);
  const descriptors = read(path.join(f.publicInput.directory, 'previous-images.json'));
  const recovered = Object.fromEntries(
    [['controller', 'Controller'], ['wizard', 'Wizard']].map(([role, property]) => {
      const prior = state['previous' + property], descriptor = descriptors[role];
      const originalReference = prior.reference;
      const reference = retainedRecoveryAlias(originalReference, prior.imageId, descriptor.sha256);
      Object.assign(prior, { reference, originalReference });
      f.rows['system_' + (role === 'controller' ? 'bootstrapper' : 'wizard') + '_1'].Image = prior.imageId;
      return [role, { reference, originalReference, imageId: prior.imageId,
        archiveSha256: descriptor.sha256, file: descriptor.file }];
    }),
  );
  const restored = imageAssignment(imageAssignment(f.raw, recovered.controller.reference),
    recovered.wizard.reference, 'WIZARD_IMAGE');
  fs.writeFileSync(f.config._main, restored);
  const recoveredConfigurationSha256 = bytesSha(restored);
  f.service.selections.write(f.config._main, plan.checkpoint, state.releaseSelection, 'before');
  write(path.join(path.dirname(f.config._main), '.release-images.recovered.json'), {
    format: 'system-public-recovered-images-v1', checkpoint: plan.checkpoint,
    configurationSha256: recoveredConfigurationSha256, images: recovered,
  });
  const readiness = { passed: true, configurationUnchanged: true,
    authenticatedFetchMatchesSavedBytes: true, runnerManagers: { checked: true },
    sourceCommit: f.release.sourceRevision, sourceTree: f.release.sourceTree };
  write(path.join(plan.checkpoint, 'rollback-verification.json'), readiness);
  const operation = '7'.repeat(32);
  Object.assign(state, { leaseOperation: operation, recoveredImages: recovered, recoveredConfigurationSha256,
    phase: 'rolled-back', databaseRewound: false, rolledBackAt: new Date().toISOString() });
  write(inner, state);

  // Model the durable boundary immediately after the paired journal reached
  // rolled-back, before the public coordinator could publish its own result.
  const rollback = { ...f.publicInput, operation: 'recover', confirmation: plan.confirmPlanSha256 };
  const verify = f.runtime.verify;
  f.runtime.verify = async (...args) => { await verify(...args); return readiness; };
  t.mock.method(f.service, 'rollback', () => assert.fail('a completed rollback must never replay mutations'));
  return { f, state, inner, operation, write, recover: () => f.publicService.execute(rollback) };
}

test('public recovery adopts the completed paired rollback after lost coordinator power', async t => {
  const f = await completedRollbackFixture(t);
  assert.equal(f.f.publicJournal().phase, 'completed');
  const commands = f.f.commands.length;
  const result = await f.recover();
  assert.equal(result.controller, 'rolled-back');
  assert.equal(result.operation.phase, 'rolled-back');
  assert.equal(result.operation.databaseRewound, false);
  assert.equal(result.operation.recoveryImageSelectors, true);
  assert.equal(f.f.commands.length, commands, 'settlement must not load, tag, stop or recreate services');
  assert(f.f.events.includes('finish:false'));
});

test('a completed rollback adopts the exact abandoned native lease from the previous boot', async t => {
  const {f, operation, recover, write} = await completedRollbackFixture(t);
  const { ControllerLeaseService } = require('../../apps/bootstrapper/dist/modules/host/controllerLease.service');
  const dirs = ['configuration/.gitlab-upgrade-lock', 'configuration/.storage-operation-lock',
    'host/letsencrypt/.system-bootstrapper-certificate-lock',
    'configuration/.projects.env/.wizard.env.environments.lock'].map(relative => path.join(f.config._root, relative));
  f.native.lease = new ControllerLeaseService();
  for (const directory of dirs) {
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    write(path.join(directory, 'controller-owner.json'), {format: 'system-controller-operation-v1',
      storageLease: 'live-v1', operation, pid: 1, processStart: '1', bootId: 'fixture-previous-boot'});
  }
  const commands = f.commands.length;
  assert.equal((await recover()).operation.phase, 'rolled-back');
  assert(dirs.every(directory => !fs.existsSync(directory)));
  assert.equal(f.commands.length, commands);
});

test('public recovery refuses mismatched plans, database boundaries, leases and changed journals', async t => {
  for (const conflict of ['plan', 'database', 'lease', 'selected-image', 'selection', 'inner-journal', 'outer-journal']) {
    await t.test(conflict, async t => {
      const {f, state, inner, operation, write, recover} = await completedRollbackFixture(t);
      const outer = path.join(f.publicInput.directory, 'operation.json');
      let expected = /completed-public-rollback-journal-changed/;
      if (conflict === 'plan') {
        fs.appendFileSync(path.join(f.publicInput.directory, 'target.json'), ' ');
        expected = /completed-public-rollback-plan-mismatch/;
      } else if (conflict === 'database') {
        write(inner, {...state, databaseRewound: true});
        expected = /completed-public-rollback-identity-mismatch/;
      } else if (conflict === 'lease') {
        fs.mkdirSync(path.join(f.config._root, 'configuration/.gitlab-upgrade-lock'));
        t.mock.method(f.native.lease, 'adopt', (_value, id) => {
          assert.equal(id, operation);
          throw Error('controller-recovery-lease-ownership-mismatch');
        });
        expected = /lease-ownership-mismatch/;
      } else if (conflict === 'selection') {
        fs.appendFileSync(path.join(path.dirname(f.config._main), '.release-images.json'), ' ');
        expected = /public-release-selection-changed/;
      } else if (conflict === 'selected-image') {
        f.rows.system_wizard_1.Image = image('2');
        f.host.deadline = Date.now() - 1;
        expected = /selected-image-changed/;
      } else {
        const readiness = f.runtime.verify;
        f.runtime.verify = async (...args) => {
          const result = await readiness(...args);
          const changed = conflict === 'inner-journal' ? inner : outer;
          const journal = JSON.parse(fs.readFileSync(changed));
          write(changed, {...journal, changed: true});
          return result;
        };
        if (conflict === 'outer-journal') expected = /public-upgrade-recovery-plan-changed/;
      }
      await assert.rejects(recover(), expected);
      assert.equal(f.publicJournal().phase, 'completed', 'conflicting evidence must never publish recovery success');
    });
  }
});

test('public native apply coordinator excludes a second caller before repeating archives or cold backup', async (t) => {
  const f = publicFixture(t),
    plan = await f.plan();
  let release;
  const hold = new Promise((resolve) => {
      release = resolve;
    }),
    matching = f.publicService.backup.matching;
  f.publicService.backup.matching = async (...args) => {
    await hold;
    return matching(...args);
  };
  const first = f.apply(plan.confirmPlanSha256);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.publicJournal().phase, 'backup-starting');
  const count = f.calls.length;
  await assert.rejects(f.apply(plan.confirmPlanSha256), /busy|locked|running|lock/);
  assert.equal(f.calls.length, count);
  assert.equal(f.publicJournal().phase, 'backup-starting');
  release();
  assert.equal((await first).phase, 'completed');
});

test('public native upgrade journals the archive timeout before any live mutation despite cleanup errors', async t => {
  const { ManagedChildFailure } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
  const f = publicFixture(t);
  const plan = await f.plan();
  const nativeFailure = new ManagedChildFailure('docker', null, null, true, undefined, 'timeout',
    ['group-drain-unconfirmed'], 'docker image save', true);
  const cleanup = Error('private-archive-cleanup-path');
  const failure = new AggregateError([nativeFailure, cleanup], 'controller-image-archive-and-cleanup-failed',
    { cause: nativeFailure });
  f.publicService.archives.save = async () => { throw failure; };
  await assert.rejects(f.apply(plan.confirmPlanSha256), error => error === failure);
  const journal = f.publicJournal();
  assert.equal(journal.phase, 'needs-inspection');
  assert.equal(journal.lastActivePhase, 'retaining-previous-images');
  assert.equal(journal.failure.reason, 'timeout');
  assert.equal(journal.failure.uncertain, true);
  assert(!JSON.stringify(journal).includes(cleanup.message));
  assert(!f.calls.includes('backup'));
  assert(!fs.existsSync(path.join(f.publicInput.directory, 'previous-images.json')));
});
