'use strict';
const { test } = require('node:test');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const {
  RestoreRehearsalService,
} = require('../../apps/bootstrapper/dist/modules/storage/restoreRehearsal.service');
const { resolveHostArguments } = require('../../apps/bootstrapper/dist/cli/main');
const { ManagedChildFailure } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { restore, nativeCopyRuntime } = require('../../apps/bootstrapper/dist/modules/storage/copy');
const { create } = require('../../apps/bootstrapper/dist/modules/storage/manifest');
const { environmentHash } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const { record } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const { readyFixture, pairedZip, checksum, managedBetaFixture } = require('../shared/coordinated-backup-fixture');

function fixture(t, mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-rehearsal-')),
    seed = path.join(root, 'seed'),
    work = path.join(root, 'work');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(work, { mode: 0o700 });
  const operation = 'f'.repeat(32),
    generation = 'g-' + operation + '-chosen',
    snap = path.join(seed, 'snapshots', generation);
  const imageId = 'sha256:' + 'b'.repeat(64),
    image = 'gitlab/test:1';
  Object.assign(process.env, { GITLAB_IMAGE: image, GITLAB_IMAGE_ID: imageId });
  for (const relative of [
    'srv/gitlab/log',
    'srv/gitlab/config',
    'srv/gitlab/data/postgresql/data',
    'ssl',
    'letsencrypt',
  ])
    fs.mkdirSync(path.join(snap, relative), { recursive: true });
  fs.writeFileSync(path.join(snap, 'srv/gitlab/data/postgresql/data/PG_VERSION'), '17');
  fs.writeFileSync(path.join(snap, 'srv/gitlab/config/gitlab-secrets.json'), 'fixture-secret', {
    mode: 0o600,
  });
  const metadata = create(snap, { repository: 'e'.repeat(32), generation, owner: 'coordinated' });
  const manifestSha256 = checksum(fs.readFileSync(path.join(snap, 'manifest.json')));
  const seedInfo = {
    generation,
    manifest: 'snapshots/' + generation + '/manifest.json',
    manifestSha256,
    gitlabImage: image,
    gitlabImageId: imageId,
    completedAt: metadata.completedAt,
  };
  const { association } = readyFixture(operation, seedInfo);
  const settings = fs.readFileSync(
    path.join(__dirname, '../../infrastructure/system/.docker.env.example'),
  );
  association.configurationFiles = [{ filename: '.docker.env', sha256: checksum(settings) }];
  const environment = [['.docker.env', settings]];
  const managed = mode === 'binding'
    ? managedBetaFixture(settings.subarray(0, 1184).toString(), environmentHash, record)
    : undefined;
  if (managed) {
    environment.push(['.projects.env/.wizard.env', managed.wizardEnv]);
    association.configurationFiles.push({
      filename: '.projects.env/.wizard.env', sha256: checksum(managed.wizardEnv),
    });
    association.systemBetaBinding = { content: managed.bindingText, sha256: checksum(managed.bindingText) };
  }
  const bytes = pairedZip(association, environment);
  const configuration = path.join(root, 'configuration.zip'),
    descriptor = path.join(root, 'pair.json');
  fs.writeFileSync(configuration, bytes, { mode: 0o600 });
  fs.writeFileSync(
    descriptor,
    JSON.stringify({
      format: 'system-backup-pair-export-v1',
      operation,
      startedAt: metadata.completedAt,
      completedAt: metadata.completedAt,
      seed: seedInfo,
      configuration: { filename: 'bootstrapper.zip', sha256: checksum(bytes) },
    }),
    { mode: 0o600 },
  );
  const id = 'd'.repeat(64),
    commands = [];
  let bindings,
    name,
    directory,
    removed = false;
  const cancel = new AbortController();
  const nativeFailure =
    mode === 'uncertain-readiness'
      ? new ManagedChildFailure('docker', null, null, true, undefined, 'cancelled', [
          'leader-exit-unconfirmed',
        ])
      : Error('private native detail in ' + root);
  const worker = new RestoreRehearsalService({
    async run(binary, args, opts) {
      if (binary === process.execPath) {
        const [, source, stage, owned, gen, hash] = args;
        assert.equal(source, seed);
        directory = stage;
        if (mode === 'copy') throw nativeFailure;
        // Run the actual native restore and rsync, replacing only the disposable Docker identity checks.
        const processPort = {
          run(bin, argv, options) {
            if (bin === 'rsync') return nativeCopyRuntime.process.run(bin, argv, options);
            assert.equal(bin, 'docker');
            return { stdout: argv[0] === 'image' ? imageId : '', stderr: '', status: 0 };
          },
        };
        restore(
          {
            seed: source,
            srv: path.join(stage, 'srv'),
            ssl: path.join(stage, 'ssl'),
            certbot: path.join(stage, 'letsencrypt'),
            gitlab: owned,
          },
          { ...nativeCopyRuntime, log() {}, process: processPort },
          { generation: gen, manifestSha256: hash },
        );
        return '';
      }
      assert.equal(binary, 'docker');
      assert.equal(args[0], '--host=unix:///var/run/docker.sock');
      const argv = args.slice(1);
      commands.push(argv.slice(0, 2).join(' '));
      if (argv[0] === 'image') {
        if (mode === 'image-inspect') throw nativeFailure;
        return imageId;
      }
      if (argv[1] === 'create') {
        name = argv[argv.indexOf('--name') + 1];
        assert.equal(argv.at(-1), imageId);
        assert.equal(argv[argv.indexOf('--network') + 1], 'none');
        assert(!argv.includes('--privileged'));
        assert(!argv.includes('--publish'));
        bindings = argv.flatMap((arg, i) =>
          arg === '--mount'
            ? [Object.fromEntries(argv[i + 1].split(',').map((field) => field.split('=')))]
            : [],
        );
        assert.equal(bindings.length, 3);
        assert(bindings.every((m) => m.src.startsWith(directory + '/srv/gitlab/')));
        assert.equal(
          fs.readFileSync(
            bindings.find((m) => m.dst === '/etc/gitlab').src + '/gitlab-secrets.json',
            'utf8',
          ),
          'fixture-secret',
        );
        if (managed) {
          const config = path.join(directory, 'configuration/.projects.env/.wizard.env');
          const sidecar = config + '.system-beta.json';
          assert.equal(fs.readFileSync(config, 'utf8'), managed.wizardEnv);
          assert.equal(fs.readFileSync(sidecar, 'utf8'), managed.bindingText);
          assert.equal(fs.statSync(sidecar).mode & 0o777, 0o600);
        }
        return id;
      }
      if (argv[1] === 'inspect') {
        assert.equal(argv.at(-1), id);
        const format = argv.at(-2);
        if (format === '{{.State.Running}}') return 'true';
        if (format.includes('.Id'))
          return [id, imageId, '/' + name, name].map(JSON.stringify).join(' ');
        return JSON.stringify({
          network: mode === 'isolation' ? 'bridge' : 'none',
          privileged: false,
          ports: null,
          pid: '',
          ipc: 'private',
          devices: [],
          capabilities: null,
          mounts: bindings.map((m) => ({
            Type: 'bind',
            Source: m.src,
            Destination: m.dst,
            RW: true,
          })),
        });
      }
      if (argv[1] === 'start') {
        if (mode === 'start') throw nativeFailure;
        return id;
      }
      if (argv[0] === 'exec' && argv[1] === id) {
        if (mode === 'uncertain-readiness') {
          cancel.abort();
          assert.equal(opts.signal, cancel.signal);
          throw nativeFailure;
        }
        return '200';
      }
      if (argv[0] === 'exec' && argv[1] === '-i') {
        assert.equal(argv[2], id);
        assert.equal(argv[3], 'gitlab-rails');
        assert.deepEqual(JSON.parse(opts.input), {
          project: 'fixture/app',
          commit: 'e'.repeat(40),
        });
        if (mode === 'data' || mode === 'data-and-cleanup') throw nativeFailure;
        return JSON.stringify({
          users: 2,
          projects: 3,
          runners: 1,
          mergeRequests: 4,
          revisionVerified: true,
        });
      }
      if (argv[1] === 'rm') {
        assert.equal(argv.at(-1), id);
        removed = true;
        return '';
      }
      if (argv[1] === 'ls') {
        assert(removed);
        return mode === 'data-and-cleanup' ? id : '';
      }
      assert.fail('unexpected native request');
    },
  });
  return {
    worker,
    commands,
    work,
    snap,
    configuration,
    nativeFailure,
    signal: cancel.signal,
    options: {
      seed,
      work,
      configuration,
      descriptor,
      project: 'fixture/app',
      commit: 'e'.repeat(40),
    },
  };
}

test('selected recovery uses independent destinations, verifies physical bytes and an exact Git revision, then removes only its own verified clone', async (t) => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const f = fixture(t);
  const result = await f.worker.verify(f.options);
  assert(result.ready && result.data.revisionVerified);
  assert.equal(result.data.mergeRequests, 4);
  assert.deepEqual(fs.readdirSync(f.work), []);
  assert(fs.existsSync(f.snap));
  assert(f.commands.includes('container rm'));
});

test('selected paired rehearsal materializes the exact private Beta binding inside its owned workspace', async t => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const f = fixture(t, 'binding');
  const result = await f.worker.verify(f.options);
  assert(result.ready && result.data.revisionVerified);
  assert.deepEqual(fs.readdirSync(f.work), []);
});

test('isolated recovery rejects unsafe bindings and mismatched archive before starting a writer', async (t) => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const unsafe = fixture(t, 'isolation');
  await assert.rejects(unsafe.worker.verify(unsafe.options), (error) => {
    assert(error instanceof AggregateError);
    assert.equal(error.message, 'restore-rehearsal-cleanup-unconfirmed');
    assert.equal(error.errors.length, 2);
    assert.equal(error.cause, error.errors[0]);
    assert(
      error.errors.every((failure) => failure.message === 'restore-rehearsal-isolation-mismatch'),
    );
    return true;
  });
  assert(!unsafe.commands.includes('container start'));
  assert(!unsafe.commands.includes('container rm'));
  assert.equal(fs.readdirSync(unsafe.work).length, 1);
  const corrupt = fixture(t);
  fs.appendFileSync(corrupt.configuration, 'mismatch');
  await assert.rejects(corrupt.worker.verify(corrupt.options), /checksum-mismatch/);
  assert.deepEqual(corrupt.commands, []);
  assert.deepEqual(fs.readdirSync(corrupt.work), []);
});

test('missing pair descriptor identifies verify-pair and preserves the native cause', async (t) => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const f = fixture(t);
  fs.unlinkSync(f.options.descriptor);
  await assert.rejects(f.worker.verify(f.options), (error) => {
    assert.equal(error.message, 'restore-rehearsal-failed-at-verify-pair');
    assert.equal(error.cause.code, 'ENOENT');
    assert.equal(error.cause.path, f.options.descriptor);
    return true;
  });
  assert.deepEqual(f.commands, []);
  assert.deepEqual(fs.readdirSync(f.work), []);
});

test('restore rehearsal reports a safe phase and retained workspace for each failed operation', async (t) => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const preflight = fixture(t, 'image-inspect');
  await assert.rejects(preflight.worker.verify(preflight.options), (error) => {
    assert.equal(error.message, 'restore-rehearsal-failed-at-verify-pair');
    assert.equal(error.cause, preflight.nativeFailure);
    return true;
  });
  assert.deepEqual(preflight.commands, ['image inspect']);
  assert.deepEqual(fs.readdirSync(preflight.work), []);
  for (const [mode, phase] of [
    ['copy', 'restore-files'],
    ['start', 'start-isolated-gitlab'],
    ['uncertain-readiness', 'wait-gitlab-readiness'],
    ['data', 'verify-restored-gitlab-data'],
  ]) {
    const f = fixture(t, mode);
    const progress = [];
    await assert.rejects(
      f.worker.verify(f.options, f.signal, (report) => progress.push(report)),
      (error) => {
        assert.equal(error.message, 'restore-rehearsal-failed-at-' + phase);
        assert.equal(error.cause, f.nativeFailure);
        assert.equal(error.uncertain, mode === 'uncertain-readiness');
        return true;
      },
    );
    assert.equal(f.signal.aborted, mode === 'uncertain-readiness');
    const entries = fs.readdirSync(f.work);
    assert.equal(entries.length, 1);
    const [workspace] = entries;
    assert.match(workspace, /^system-restore-check-[a-f0-9]{32}$/);
    assert(progress.includes('restore-rehearsal-workspace ' + workspace));
    assert(!progress.some((entry) => entry.includes(f.work)));
    assert.equal(fs.readFileSync(path.join(f.work, workspace, 'owner'), 'utf8'), workspace + '\n');
    if (mode === 'copy') {
      assert.deepEqual(f.commands, ['image inspect']);
    } else {
      assert(f.commands.includes('container rm'));
    }
  }
});

test('uncertain cleanup retains the workspace and the original restore rehearsal failure', async (t) => {
  if (process.getuid() !== 0) {
    t.skip('requires namespace root and numeric ownership');
    return;
  }
  const f = fixture(t, 'data-and-cleanup');
  await assert.rejects(f.worker.verify(f.options), (error) => {
    assert(error instanceof AggregateError);
    assert.equal(error.message, 'restore-rehearsal-cleanup-unconfirmed');
    assert.equal(error.cause, f.nativeFailure);
    assert.equal(error.uncertain, true);
    assert.equal(error.errors[0], f.nativeFailure);
    assert.equal(error.errors[1].message, 'restore-rehearsal-cleanup-unconfirmed');
    return true;
  });
  assert(f.commands.includes('container rm'));
  assert(f.commands.includes('container ls'));
  assert.equal(fs.readdirSync(f.work).length, 1);
});

test('portable restore rehearsal never resolves installed production selectors', async () => {
  const args = ['backup', 'verify-restore', '--help'];
  assert.deepEqual(
    await resolveHostArguments(args, () => assert.fail('live installation looked up')),
    args,
  );
});
