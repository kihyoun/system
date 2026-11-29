'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const runtime = '/opt/system-public-upgrade';
const maxPackageBytes = 128 * 1024 ** 2;
const bounded = (filename, limit) => {
  const stat = fs.lstatSync(filename);
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= limit);
  return fs.readFileSync(filename);
};

function packageInput(root, source, version, identity) {
  const {candidateCliArtifact} = require('../../apps/bootstrapper/dist/modules/release/candidateCliArtifact');
  return candidateCliArtifact(root, source, version, identity);
}

// This function runs with the unmodified released controller's Node and reader.
function layoutEvidenceKey(metadata) {
  return metadata.source.sourceLayout === 'system-monorepo-v2'
    ? 'releasedLayoutCompatible' : 'releasedLayoutRefused';
}

function releasedLayoutProbe(checkout, oldVersion, targetVersion, layoutKey) {
  const assert = require('node:assert/strict'), fs = require('node:fs');
  const {checkoutLayout, hasNestedSource, checkoutResource} = require('/system/dist/common/runtime/checkoutLayout');
  assert.equal(fs.readFileSync('/system/VERSION', 'utf8').trim(), oldVersion);
  assert.equal(fs.readFileSync(checkout + '/VERSION', 'utf8').trim(), targetVersion);
  assert.equal(checkoutLayout('/system'), 'native');
  if (layoutKey === 'releasedLayoutRefused') {
    assert.throws(() => checkoutLayout(checkout), {message: 'unsupported-checkout-layout-version'});
  } else {
    assert.equal(layoutKey, 'releasedLayoutCompatible');
    for (const root of ['/system', checkout]) {
      assert.equal(hasNestedSource(root), true);
      for (const [relative, expected] of [
        ['package.json', 'apps/bootstrapper/package.json'],
        ['config/releases/upgrade-paths.json', 'infrastructure/releases/upgrade-paths.json'],
      ]) {
        assert.equal(checkoutResource(root, relative), root + '/' + expected);
        assert(fs.statSync(root + '/' + expected).isFile());
      }
    }
  }
  process.stdout.write(layoutKey);
}

const digest = value => /^sha256:[a-f0-9]{64}$/.test(value || '');
const docker = ['--host=unix:///var/run/docker.sock'];

function imageFacts(rows, spec) {
  assert.equal(rows.length, 2);
  return Object.fromEntries(['controller', 'wizard'].map((role, index) => {
    const image = rows[index], selected = spec.images[role === 'controller' ? 'candidate' : role];
    assert(image.Id === selected.id && digest(selected.configDigest));
    const labels = image.Config.Labels;
    assert.equal(image.Os, 'linux');
    assert.equal(image.Architecture, 'amd64');
    assert.equal(labels['org.opencontainers.image.revision'], spec.sourceRevision);
    assert.equal(labels['org.system-bootstrapper.test-job'], String(spec.ciIdentity.candidateJobId));
    if (role === 'wizard') assert.equal(labels['org.system-bootstrapper.source-revision'], spec.sourceRevision);
    return [role, {
      Id: image.Id, Os: image.Os, Architecture: image.Architecture,
      Config: {Labels: Object.fromEntries(['org.opencontainers.image.revision',
        'org.system-bootstrapper.source-revision', 'org.system-bootstrapper.test-job']
        .filter(key => Object.hasOwn(labels, key)).map(key => [key, labels[key]]))},
      // A future B registry manifest does not exist yet. These fixture-only
      // references match the existing public-upgrade image transport.
      RepoDigests: ['docker.io/system-upgrade-fixture/' + role + '@' + image.Id],
      configDigest: selected.configDigest,
    }];
  }));
}

async function verify(native, runtimeVolumes) {
  const {candidate, fixture} = native, {spec} = candidate;
  const input = spec.prebuiltPackage;
  assert(input && input.receipt.pipelineId === spec.ciIdentity.pipelineId);
  const previous = spec.publicUpgrade.metadata;
  const pair = async () => JSON.parse(await candidate.inner(['inspect', 'system_bootstrapper_1', 'system_wizard_1']))
    .map((row, index) => {
      assert.equal(row.Image, previous.images[index === 0 ? 'controller' : 'wizard'].imageId);
      assert.equal(row.State.Running, true);
      return {id: row.Id, started: row.State.StartedAt};
    });
  const before = await pair();
  const checkout = fixture + '/source';
  const layoutKey = layoutEvidenceKey(previous);
  const old = await candidate.inner(['exec', 'system_bootstrapper_1', '/usr/local/bin/node', '-e',
    '(' + releasedLayoutProbe.toString() + ')(...process.argv.slice(1))', checkout, previous.version, input.receipt.version, layoutKey]);
  assert.equal(old, layoutKey);
  const rows = JSON.parse(await candidate.inner(['image', 'inspect', spec.images.candidate.id, spec.images.wizard.id]));
  const facts = imageFacts(rows, spec);
  const metadata = {
    format: 'system-accepted-release-v1', version: input.receipt.version, tag: 'v' + input.receipt.version,
    platform: 'linux/amd64',
    source: {repository: previous.source.repository, revision: spec.sourceRevision, tree: spec.sourceTree,
      sourceLayout: spec.sourceLayout, wizardSourceTree: spec.wizardSourceTree},
    quickstart: {cli: input.receipt},
    acceptance: {requiredChecksPassed: true, controllerWizardSameAttempt: true, candidateJobId: spec.ciIdentity.candidateJobId},
    images: Object.fromEntries(Object.entries(facts).map(([role, image]) => [role,
      {reference: image.RepoDigests[0], imageId: image.Id, configDigest: image.configDigest}])),
  };
  const archive = fixture + '/accepted-cli.tgz';
  await candidate.call(['exec', '-i', candidate.daemon, 'sh', '-ec', 'umask 077; set -C; cat > "$1"', 'sh', archive],
    {inputFile: input.archive});
  await native.write(fixture + '/accepted-release.json', JSON.stringify(metadata));
  await native.write(fixture + '/prebuilt-images.json', JSON.stringify(facts));
  // Use the already loaded pinned GitLab image for GNU tar and Git. Only the
  // verified B Node closure is mounted. This utility container has no socket.
  const output = await candidate.inner(['run', '--rm', '--network', 'none', '--memory', '768m', '--cpus', '1',
    '--entrypoint', runtime + '/node', '--env', 'PATH=/usr/bin:/bin:/opt/gitlab/embedded/bin',
    '--volume', fixture + ':' + fixture,
    ...runtimeVolumes(fixture).flatMap(value => ['--volume', value]), spec.images.gitlab.id,
    checkout + '/tests/e2e/prebuilt-layout.js', 'private-prebuilt-handoff', fixture], {timeout: 600000});
  const report = JSON.parse(output);
  assert.deepEqual(report, {freshSelectionVerified: true, checkoutHydrated: true, packageSha256: input.receipt.sha256});
  assert.deepEqual(await pair(), before, 'preparing the target runtime must preserve the running released pair');
  return {
    [layoutKey]: true, ...report, pipelineId: input.receipt.pipelineId,
    packageJobId: input.receipt.packageJobId, sourceRevision: input.receipt.sourceRevision,
  };
}

function nativeModule(packageRoot, filename) {
  return require(path.join(packageRoot, 'dist', filename));
}

// Execute the real fresh Quickstart source/artifact/selection logic with the
// fixture's pre-inspected image facts. Ubuntu package installation, daemon
// inventory, compose launch and HTTP responses are explicit test ports.
async function freshSelection(packageRoot, metadata, archive, source, images) {
  const {QuickstartService} = nativeModule(packageRoot, 'modules/host-bootstrap/quickstart.service');
  const {CliInstallationService, nativeCliInstallationPaths} = nativeModule(packageRoot, 'modules/host-bootstrap/cliInstallation.service');
  const {HostInstallService, initializationGuard} = nativeModule(packageRoot, 'modules/host/install');
  const {nativeProcess} = nativeModule(packageRoot, 'common/runtime/process');
  const {ManagedChildProcess} = nativeModule(packageRoot, 'common/runtime/managedChild');
  const {HostLifecycleService} = nativeModule(packageRoot, 'modules/host-lifecycle/lifecycle.service');
  const {HostPersistenceService} = nativeModule(packageRoot, 'modules/host-lifecycle/persistence.service');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prebuilt-fresh-selection-'));
  try {
    const checkout = path.join(work, 'source'), live = path.join(work, 'live'), selector = path.join(work, 'persistence.env');
    const expected = JSON.parse(bounded(metadata, 1024 ** 2));
    const env = {PATH: process.env.PATH, PERSISTENCE_MODE: 'local', PERSISTENT_MOUNT: '/', PERSISTENT_DIR: live,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1'};
    const commands = [], pulled = [];
    const abort = new AbortController();
    let startup, lifecycleChecked;
    const result = stdout => ({stdout, stderr: '', status: 0});
    const guard = () => initializationGuard(path.join(work, 'guard'));
    const installer = new HostInstallService({run(binary, args, options) {
      if (binary === 'git') return nativeProcess.run(binary, args, options);
      if (binary === 'docker') {
        assert.equal(args[0], docker[0]);
        const request = args.slice(1);
        if (['container', 'volume'].includes(request[0])) {
          assert.equal(request[1], 'ls');
          return result('');
        }
        const image = Object.values(images).find(row => row.RepoDigests[0] === request.at(-1));
        assert(image);
        if (request.length === 2 && request[0] === 'pull') {
          pulled.push(request[1]);
          return result('');
        }
        assert.deepEqual(request.slice(0, -1), ['image', 'inspect']);
        assert(pulled.includes(request.at(-1)));
        return result(JSON.stringify([image]));
      }
      assert.equal(binary, process.execPath);
      if (args[1] === 'persistence') {
        assert.deepEqual(args.slice(2), ['--checkout', checkout]);
        // Run the actual native CLI over the private disposable root.
        return nativeProcess.run(binary, args, options);
      }
      if (args[1] === 'firewall') {
        assert.deepEqual(args.slice(2), ['host-provision', '--checkout', checkout, '--state', path.join(live, 'configuration')]);
      } else {
        assert.deepEqual(args.slice(1), ['start', '--checkout', checkout]);
        assert.equal(options.env.SYSTEM_BOOTSTRAPPER_SKIP_BUILD, '1');
        startup = options.env;
      }
      return result('');
    }}, env, guard);
    const child = new ManagedChildProcess();
    const lifecycle = new HostLifecycleService(new HostPersistenceService(child), {
      async run(binary, args, options) {
        if (binary !== 'docker') return child.run(binary, args, options);
        assert.deepEqual(args, [...docker, 'compose', '--compatibility', '-p', 'system', '-f',
          path.join(checkout, 'infrastructure/system/docker-compose.yml'), 'up', '--no-build', '-d', 'bootstrapper']);
        assert.equal(options.env.BOOTSTRAPPER_IMAGE, images.controller.RepoDigests[0]);
        assert.equal(options.env.WIZARD_IMAGE, images.wizard.RepoDigests[0]);
        commands.push('no-build-start');
        return '';
      },
    });
    const service = new QuickstartService({
      run(binary, args, options) {
        assert.equal(binary, 'git');
        if (args.includes('clone')) {
          assert.deepEqual(args.slice(-2), [expected.source.repository, checkout]);
          return child.run(binary, [...args.slice(0, -2), source, checkout], options);
        }
        return child.run(binary, args, options);
      },
    }, {async install() { commands.push('os-bootstrap-port'); }},
    {install(input, target) {
      assert.equal(target, checkout);
      assert.equal(input.persistenceEnv, '/etc/system-bootstrapper/persistence.env');
      const installed = installer.install({...input, persistenceEnv: selector}, target);
      assert.equal(installed.status, 'startup-requested');
      assert.equal(installed.sourceLayout, 'system-monorepo-v2');
      assert.equal(installed.sourceCommit, expected.source.revision);
      assert.equal(installed.wizardSourceTree, expected.source.wizardSourceTree);
      assert.deepEqual(Object.values(installed.images).map(row => row.imageId), Object.values(images).map(row => row.Id));
    }}, packageRoot, async address => {
      try {
        assert(startup);
        lifecycleChecked ||= lifecycle.execute('start', checkout, startup, abort.signal);
        await lifecycleChecked;
        assert.equal(commands.at(-1), 'no-build-start');
        if (address === 'http://127.0.0.1/configuration') return new Response('<html>fixture</html>');
        assert.equal(address, 'http://127.0.0.1/sync/status');
        return new Response(null, {status: 401});
      } catch (error) {
        // A fixture contract error is terminal, not an HTTP readiness delay.
        abort.abort(error);
        throw error;
      }
    }, {async check() { assert(!fs.existsSync(live)); commands.push('os-preflight-port'); }},
    new CliInstallationService(installer, nativeCliInstallationPaths()));
    await service.install(checkout, metadata, env, abort.signal, archive);
    assert.deepEqual(commands, ['os-preflight-port', 'os-bootstrap-port', 'no-build-start']);
    assert.deepEqual(pulled, Object.values(images).map(row => row.RepoDigests[0]));
    assert(!fs.existsSync(path.join(live, 'configuration/.docker.env')));
    for (const relative of ['gitlab/config', 'gitlab/logs', 'gitlab/data']) {
      assert.deepEqual(fs.readdirSync(path.join(live, relative)), []);
    }
    assert.equal(fs.readFileSync(path.join(live, 'configuration/.release-images.env'), 'utf8'),
      'BOOTSTRAPPER_IMAGE=' + images.controller.RepoDigests[0] + '\nWIZARD_IMAGE=' + images.wizard.RepoDigests[0] + '\n');
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

function unpackAccepted(metadata, archive, destination) {
  const {HostInstallService} = nativeModule(runtime, 'modules/host/install');
  const {CliInstallationService, nativeCliInstallationPaths} = nativeModule(runtime, 'modules/host-bootstrap/cliInstallation.service');
  const verifier = new CliInstallationService(new HostInstallService(), nativeCliInstallationPaths());
  fs.mkdirSync(destination, {mode: 0o700});
  const receipt = JSON.parse(bounded(metadata, 1024 ** 2)).quickstart.cli;
  // Validate the package format and digests before executing any extracted JS.
  const {acceptedCliArtifact} = nativeModule(runtime, 'modules/release/githubCliArtifact');
  acceptedCliArtifact(receipt, bounded(archive, maxPackageBytes), receipt);
  const {run} = verifier.archive(archive);
  run(['--extract', '--gzip', '--no-same-owner', '--no-same-permissions', '--file', archive, '--directory', destination]);
  const packageRoot = path.join(destination, 'package');
  verifier.verifyArtifact(packageRoot, process.execPath, receipt, archive);
  return {packageRoot, receipt};
}

async function handoff(fixture) {
  assert(/^\/(?:candidate-data|recovered-data)\/platform\/public-upgrade-fixture-[a-f0-9]{24}$/.test(fixture));
  assert.equal(fs.realpathSync(fixture), fixture);
  const archive = path.join(fixture, 'accepted-cli.tgz'), metadata = path.join(fixture, 'accepted-release.json');
  const images = JSON.parse(bounded(path.join(fixture, 'prebuilt-images.json'), 16384));
  const {packageRoot, receipt} = unpackAccepted(metadata, archive, path.join(fixture, 'verified-package'));
  const source = path.join(fixture, 'source');
  await freshSelection(packageRoot, metadata, archive, source, images);
  execFileSync(process.execPath, [path.join(packageRoot, 'dist/cli/main.js'), 'host-bootstrap',
    'prepare-checkout-runtime', '--checkout', source, '--metadata', metadata, '--artifact', archive],
  {cwd: '/', timeout: 240000, stdio: 'pipe'});
  const {verifyPublicPayload} = nativeModule(packageRoot, 'common/publicPayload');
  verifyPublicPayload(path.join(source, 'apps/bootstrapper'));
  return {freshSelectionVerified: true, checkoutHydrated: true, packageSha256: receipt.sha256};
}

module.exports = {packageInput, imageFacts, verify, freshSelection, handoff, unpackAccepted, layoutEvidenceKey, releasedLayoutProbe};
if (require.main === module) {
  if (process.argv[2] !== 'private-prebuilt-handoff') {
    process.exitCode = 1;
  } else {
    process.umask(0o077);
    handoff(process.argv[3]).then(value => process.stdout.write(JSON.stringify(value))).catch(() => {
      console.error('prebuilt-layout-handoff-failed');
      process.exitCode = 1;
    });
  }
}
