'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {imageFacts, unpackAccepted} = require('./prebuilt-layout');

const port = 15678;
const registry = '127.0.0.1:' + port;
const mirror = 'http://' + registry;
const runtime = '/opt/system-public-upgrade';
const roles = ['controller', 'wizard'];
const volumes = {
  configuration: 'configuration', templates: 'templates', synctemplates: 'synctemplates',
  wizardPublic: 'wizard-public', ssl: 'ssl', gitlabConfig: 'gitlab/config',
  gitlabLogs: 'gitlab/logs', gitlabData: 'gitlab/data',
};
const services = new Set(['bootstrapper', 'wizard', 'sync']);
const ownerLabel = 'org.system-bootstrapper.quickstart-owner';
const imageId = value => /^sha256:[a-f0-9]{64}$/.test(value || '');
const dockerId = value => /^[a-f0-9]{64}$/.test(value || '');
const phases = ['boundary', 'manifest', 'package', 'install', 'register-command', 'running-images', 'http'];
// Exact stable errors from the installed Quickstart and HostInstall services.
const installErrors = {
  'Accepted same-source CLI and monorepo release required.': 'accepted-release',
  'private-file-must-be-regular': 'private-file-validation',
  'private-file-must-be-root-owned-mode-0600': 'private-file-validation',
  'checkout-runtime-artifact-verification-failed': 'artifact-verification',
  'Fresh absolute checkout required.': 'source-checkout',
  'Exact absolute checkout required.': 'source-checkout',
  'Accepted source tree mismatch.': 'source-checkout',
  'Owner-controlled Git directory required.': 'source-checkout',
  'checkout-runtime-clean-checkout-required': 'source-checkout',
  'checkout-runtime-checkout-package-mismatch': 'source-checkout',
  'checkout-runtime-shared-filesystem-and-ownership-required': 'checkout-runtime',
  'checkout-runtime-compiled-directory-required': 'checkout-runtime',
  'checkout-runtime-destination-conflict': 'checkout-runtime',
  'checkout-runtime-destination-changed': 'checkout-runtime',
  'storage-selector-must-not-be-symlink': 'storage-selection',
  'unsafe-live-data-path': 'storage-selection',
  'unsafe-storage-selector-directory': 'storage-selection',
  'release-pulled-repository-digest-mismatch': 'image-identity',
  'release-image-source-mismatch': 'image-identity',
  'wizard-release-system-source-mismatch': 'image-identity',
  'pulled-images-differ-from-accepted-public-attempt': 'image-identity',
  'Wizard/Sync readiness timed out; preserve installed state and inspect native Docker logs.': 'first-access-readiness',
};
const installCommands = {
  docker: {'container ls': 'existing-services', 'volume ls': 'existing-services',
    pull: 'pull-image', 'image inspect': 'inspect-image'},
  node: {persistence: 'prepare-storage', start: 'start-platform'},
};
const installOperations = new Set(Object.values(installCommands).flatMap(commands => Object.values(commands)));
const installPhases = [...new Set([...Object.values(installErrors), ...installOperations])].map(operation => 'install-' + operation);
const failureLine = phase => 'Fresh Quickstart phase failed: ' + phase;
const failureCodes = Object.fromEntries([...phases, ...installPhases].map(phase =>
  [failureLine(phase), 'fresh-quickstart-' + phase + '-failed']));
const outerFailureCodes = Object.freeze([
  'owner-validation', 'setup-inputs', 'workspace-setup', 'source-extraction', 'runtime-preparation',
  'image-inspection', 'registry-start', 'registry-readiness', 'controller-push', 'wizard-push',
  'release-metadata', 'media-mount', 'pre-carrier-cache', 'carrier-invocation', 'final-evidence',
].map(phase => 'fresh-quickstart-' + phase + '-failed'));
const preservedFailures = new Set([
  ...Object.values(failureCodes),
  'canceled-or-overall-timeout', 'candidate-overall-timeout', 'candidate-cleanup-timeout',
]);

function selected(spec) {
  return spec.fullAcceptance === true && spec.sourceLayout === 'system-monorepo-v2' && !spec.restore;
}

function paths(id) {
  assert.match(id, /^[a-f0-9]{24}$/);
  const fixture = '/candidate-quickstart-' + id;
  return {fixture, media: fixture + '/media', live: fixture + '/media/live',
    mirrorName: 'quickstart-registry-' + id, helperName: 'quickstart-host-' + id,
    repository: 'system-quickstart-' + id, nginx: 'system-quickstart-support/nginx:' + id};
}

const read = filename => JSON.parse(fs.readFileSync(filename, 'utf8'));
const sorted = values => [...values].sort();
const bareReference = value => value.replace(/^docker\.io\//, '');

async function list(candidate, kind, flags, field) {
  const output = await candidate.inner([kind, 'ls', ...flags, '--format', field], {boundedTransport: true});
  return sorted(output.split('\n').filter(Boolean));
}

async function inventory(candidate) {
  return {
    containers: await list(candidate, 'container', ['--all', '--no-trunc'], '{{.ID}}'),
    volumes: await list(candidate, 'volume', [], '{{.Name}}'),
    networks: await list(candidate, 'network', ['--no-trunc'], '{{.ID}}'),
    images: [...new Set(await list(candidate, 'image', ['--all', '--no-trunc'], '{{.ID}}'))],
    imageReferences: await list(candidate, 'image', ['--all', '--no-trunc', '--digests'], '{{.Repository}} {{.Tag}} {{.Digest}} {{.ID}}'),
  };
}

async function settleRemoval(remove, absent) {
  let failure;
  try { await remove(); } catch (error) { failure = error; }
  if (!await absent()) throw failure || Error('quickstart-removal-unverified');
}

async function tagOwned(candidate, journal, ref, id, pushRepository) {
  // The engine can settle a tag while the client loses its reply. A push can
  // also add a local repo digest before returning the manifest descriptor.
  journal.push({ref, id, pushRepository});
  await candidate.inner(['image', 'tag', id, ref]);
}

function installFailurePhase(error, failedCommand) {
  // Follow the primary cause only, without recursing into cleanup errors.
  for (let depth = 0; error instanceof Error && depth < 4; depth++, error = error.cause) {
    if (Object.hasOwn(installErrors, error.message)) return 'install-' + installErrors[error.message];
    if (failedCommand && Object.hasOwn(installCommands, failedCommand.name) &&
        Object.values(installCommands[failedCommand.name]).includes(failedCommand.operation) &&
        error.message === 'command-failed:' + failedCommand.name) {
      return 'install-' + failedCommand.operation;
    }
  }
  return 'install';
}

function stageFailure(primary, cleanup, phase) {
  if (!primary) return cleanup ? Error('fresh-quickstart-cleanup-unverified', {cause: cleanup}) : undefined;
  const outer = 'fresh-quickstart-' + phase + '-failed';
  const message = primary.message;
  const code = preservedFailures.has(message) ? message
    : outerFailureCodes.includes(outer) ? outer : 'fresh-quickstart-native-failed';
  return Object.assign(Error(code, {cause: primary}), {
    exitCode: primary.exitCode, systemCode: primary.systemCode,
    ...(cleanup ? {fixtureCleanup: 'unverified'} : {}),
  });
}

async function ownedDaemon(candidate) {
  const resource = candidate.resources.find(item => item.kind === 'container' && item.id === candidate.daemon);
  assert(resource && resource.name === candidate.name && dockerId(resource.id));
  const [daemon] = JSON.parse(await candidate.call(['inspect', resource.id], {boundedTransport: true}));
  assert.equal(daemon.Id, resource.id);
  assert.equal(daemon.Name, '/' + resource.name);
  assert.equal(daemon.Config.Labels['com.system-bootstrapper.test-run'], candidate.id);
  assert.equal(daemon.State.Running, true);
}

async function buildCache(candidate) {
  const raw = await candidate.inner(['system', 'df', '--format', '{{json .}}'], {boundedTransport: true});
  const records = raw.split('\n').filter(Boolean).map(value => JSON.parse(value));
  const cache = records.filter(value => value.Type === 'Build Cache');
  assert.equal(cache.length, 1);
  return {count: cache[0].TotalCount, active: cache[0].Active, size: cache[0].Size};
}

function added(before, after, kind) {
  return after[kind].filter(value => !before[kind].includes(value));
}

async function mountedMedia(candidate, {media}) {
  const output = await candidate.call(['exec', candidate.daemon, 'cat', '/proc/self/mountinfo'], {boundedTransport: true});
  const recorded = output.split('\n').filter(line => {
    const target = line.split(' ')[4];
    return target === media || target?.startsWith(media + '/');
  });
  if (!recorded.length) return false;
  assert.equal(recorded.length, 1);
  const [description, filesystem] = recorded[0].split(' - ');
  const fields = description.split(' ');
  assert.equal(fields[3], '/');
  assert.equal(fields[4], media);
  assert(filesystem.startsWith('tmpfs tmpfs '));
  return true;
}

async function cleanup(candidate, before, owned, aliases, mediaRequested) {
  const current = await inventory(candidate);
  const inspect = async (kind, id) => {
    const rows = JSON.parse(await candidate.inner([kind, 'inspect', id], {boundedTransport: true}));
    assert.equal(rows.length, 1);
    return rows[0];
  };

  const ownedContainers = [];
  for (const id of added(before, current, 'containers')) {
    const row = await inspect('container', id);
    assert.equal(row.Id, id);
    const labels = row.Config.Labels;
    if (labels?.[ownerLabel] === candidate.id) {
      assert([owned.mirrorName, owned.helperName].some(name => row.Name === '/' + name));
    } else {
      const service = labels?.['com.docker.compose.service'];
      assert(labels?.['com.docker.compose.project'] === 'system' && services.has(service));
      assert.equal(row.Name, '/system_' + service + '_1');
      if (service === 'bootstrapper') {
        assert(row.Mounts.some(value => value.Destination === '/state' && value.Name === 'system_configuration'));
        assert(row.Mounts.some(value => value.Type === 'bind' && value.Source === owned.live + '/runners'));
      }
      if (service === 'wizard') {
        assert(row.Mounts.some(value => value.Name === 'system_wizardPublic'));
      }
      if (service === 'sync') {
        assert(row.Mounts.some(value => value.Name === 'system_synctemplates'));
      }
    }

    ownedContainers.push(row);
  }
  const priority = [owned.helperName, 'system_bootstrapper_1', 'system_wizard_1', 'system_sync_1', owned.mirrorName];
  ownedContainers.sort((left, right) => priority.indexOf(left.Name.slice(1)) - priority.indexOf(right.Name.slice(1)));
  for (const row of ownedContainers) {
    await settleRemoval(
      () => candidate.inner(['container', 'rm', '--force', row.Id], {boundedTransport: true}),
      async () => !(await list(candidate, 'container', ['--all', '--no-trunc'], '{{.ID}}')).includes(row.Id),
    );
  }
  for (const name of added(before, current, 'volumes')) {
    const row = await inspect('volume', name);
    // The registry and utility carrier choose explicit --mount targets for
    // every image-declared GitLab volume, so no anonymous volume may leak.
    const relative = name.startsWith('system_') && volumes[name.slice('system_'.length)];
    assert(relative && row.Name === name && row.Driver === 'local');
    assert.equal(row.Labels?.['com.docker.compose.project'], 'system');
    assert.equal(row.Options?.device, owned.live + '/' + relative);
    await settleRemoval(
      () => candidate.inner(['volume', 'rm', name], {boundedTransport: true}),
      async () => !(await list(candidate, 'volume', [], '{{.Name}}')).includes(name),
    );
  }
  for (const id of added(before, current, 'networks')) {
    const row = await inspect('network', id);
    assert.equal(row.Id, id);
    assert(['system_default', 'system_gitlab'].includes(row.Name));
    assert.equal(row.Labels?.['com.docker.compose.project'], 'system');
    assert.equal(Object.keys(row.Containers || {}).length, 0);
    await settleRemoval(
      () => candidate.inner(['network', 'rm', id], {boundedTransport: true}),
      async () => !(await list(candidate, 'network', ['--no-trunc'], '{{.ID}}')).includes(id),
    );
  }
  for (const {ref, id, pushRepository} of aliases) {
    const references = async () => {
      const row = await inspect('image', id);
      assert.equal(row.Id, id);
      return [...(row.RepoTags || []), ...(row.RepoDigests || [])].map(bareReference);
    };
    const exact = bareReference(ref);
    const observed = await references();
    const created = observed.filter(name => name === exact ||
      (pushRepository && name.startsWith(pushRepository + '@') && imageId(name.split('@')[1])));
    for (const name of created) {
      if (!(await references()).includes(name)) continue;
      await settleRemoval(
        () => candidate.inner(['image', 'rm', name], {boundedTransport: true}),
        async () => !(await references()).includes(name),
      );
    }
  }

  assert.deepEqual(await inventory(candidate), before);
  if (await mountedMedia(candidate, owned)) {
    assert(mediaRequested);
    await settleRemoval(
      () => candidate.call(['exec', candidate.daemon, 'umount', owned.media], {boundedTransport: true}),
      async () => !(await mountedMedia(candidate, owned)),
    );
  }
  // Keep the owner marker until every other entry is proven absent. Read back
  // a lost acknowledgment without trying a second mutation.
  const verifyOwner = 'test -d "$1" && test ! -L "$1" && test -f "$1/owner" && test ! -L "$1/owner" && ' +
    'test "$(cat "$1/owner")" = "$2" && test "$(ls -A -- "$1")" = owner';
  const tree = script => candidate.call(['exec', candidate.daemon, 'sh', '-ec', script, 'sh', owned.fixture, candidate.id],
    {boundedTransport: true});
  await settleRemoval(
    () => candidate.inner(['run', '--rm', '--network', 'none', '--entrypoint', '/usr/local/bin/node',
      '--mount', 'type=bind,src=' + owned.fixture + ',dst=' + owned.fixture, candidate.spec.images.candidate.id, '-e',
      "const fs=require('node:fs'),root=process.argv[1],id=process.argv[2],marker=root+'/owner'; if(fs.realpathSync(root)!==root||root!=='/candidate-quickstart-'+id||!fs.lstatSync(marker).isFile()||fs.readFileSync(marker,'utf8')!==id)throw Error(); for(const entry of fs.readdirSync(root))if(entry!=='owner')fs.rmSync(root+'/'+entry,{recursive:true,force:true});",
      owned.fixture, candidate.id], {boundedTransport: true}),
    async () => await tree(verifyOwner + ' && printf verified') === 'verified',
  );
  await settleRemoval(
    () => tree(verifyOwner + ' && rm -- "$1/owner" && rmdir -- "$1"'),
    async () => await tree('test ! -e "$1" && test ! -L "$1" && printf absent') === 'absent',
  );
  assert.deepEqual(await inventory(candidate), before);
}

function gitlabVolumes(owned) {
  return ['/etc/gitlab', '/var/log/gitlab', '/var/opt/gitlab'].flatMap((target, index) =>
    ['--mount', 'type=bind,src=' + owned.fixture + '/carrier-' + index + ',dst=' + target]);
}

async function run(candidate) {
  const spec = candidate.spec, aliases = [];
  let owned, before, result, failure;
  let phase = 'owner-validation', cleanupReady = false;
  let mediaRequested = false;
  try {
    assert(selected(spec));
    await ownedDaemon(candidate);
    phase = 'setup-inputs';
    owned = paths(candidate.id);
    const {fixture} = owned;
    assert(spec.publicUpgrade?.source && spec.prebuiltPackage && spec.buildMetadata);
    assert.equal(spec.prebuiltPackage.receipt.pipelineId, spec.ciIdentity.pipelineId);
    assert.notEqual(spec.prebuiltPackage.receipt.packageJobId, spec.ciIdentity.candidateJobId);
    const configuredMirrors = JSON.parse(await candidate.inner(['info', '--format', '{{json .RegistryConfig.Mirrors}}'],
      {boundedTransport: true}));
    assert.deepEqual(configuredMirrors.map(value => value.replace(/\/$/, '')), [mirror]);
    before = await inventory(candidate);
    for (const line of before.imageReferences) {
      const [repo, tag] = line.split(' ');
      assert(!roles.some(role => [owned.repository, registry + '/' + owned.repository]
        .some(prefix => bareReference(repo) === prefix + '/' + role)));
      assert.notEqual(bareReference(repo) + ':' + tag, owned.nginx);
    }
    const image = spec.images.gitlab.id;
    const write = (name, text) => candidate.call(['exec', '-i', candidate.daemon, 'sh', '-ec',
      'umask 077; set -C; cat > "$1"', 'sh', fixture + '/' + name], {input: text, boundedTransport: true});
    phase = 'workspace-setup';
    await candidate.call(['exec', candidate.daemon, 'mkdir', '-m', '700', fixture], {boundedTransport: true});
    await write('owner', candidate.id);
    // Cleanup requires the same confirmed workspace and ownership marker as setup.
    cleanupReady = true;
    await candidate.call(['exec', candidate.daemon, 'mkdir', '-m', '700', ...['source','bin','media','registry-store',
      'carrier-0','carrier-1','carrier-2'].map(name => fixture + '/' + name)]);
    phase = 'source-extraction';
    const prepared = spec.publicUpgrade.source;
    assert.equal(require('./recovery').hashFile(prepared.archive), prepared.sha256);
    await candidate.call(['exec', '-i', candidate.daemon, 'tar', '-xzf', '-', '-C', fixture + '/source'], {inputFile: prepared.archive});
    await candidate.call(['exec', '-i', candidate.daemon, 'sh', '-ec', 'umask 077; set -C; cat > "$1"', 'sh',
      fixture + '/accepted-cli.tgz'], {inputFile: spec.prebuiltPackage.archive});
    phase = 'runtime-preparation';
    await candidate.inner(['run', '--rm', '--network', 'none', '--memory', '256m', '--cpus', '0.25',
      '--entrypoint', '/usr/local/bin/node', '--volume', fixture + ':' + fixture,
      spec.images.candidate.id, '/system/dist/modules/testing/publicUpgradeEntry.js', 'prepare', fixture]);

    phase = 'image-inspection';
    const loaded = JSON.parse(await candidate.inner(['image', 'inspect', spec.images.candidate.id, spec.images.wizard.id]));
    const facts = imageFacts(loaded, spec);
    phase = 'registry-start';
    await write('registry.yml', 'version: 0.1\nlog:\n  level: error\ndatabase:\n  enabled: false\nstorage:\n  filesystem:\n    rootdirectory: ' +
      fixture + '/registry-store\nhttp:\n  addr: ' + registry + '\n');
    await candidate.inner(['run', '--detach', '--name', owned.mirrorName, '--label', ownerLabel + '=' + candidate.id,
      '--network', 'host', '--user', '0:0', '--memory', '256m', '--cpus', '0.5',
      '--volume', fixture + ':' + fixture, ...gitlabVolumes(owned),
      '--entrypoint', '/opt/gitlab/embedded/bin/registry', image, 'serve', fixture + '/registry.yml']);
    phase = 'registry-readiness';
    await candidate.wait(async () => {
      const output = await candidate.call(['exec', candidate.daemon, 'wget', '-qO-', mirror + '/v2/'], {boundedTransport: true});
      return output === '{}' || output === '';
    }, 30000);

    const images = {};
    for (const role of roles) {
      phase = role + '-push';
      const row = facts[role], pushRepository = registry + '/' + owned.repository + '/' + role;
      const tag = pushRepository + ':candidate';
      await tagOwned(candidate, aliases, tag, row.Id, pushRepository);
      const pushed = await candidate.inner(['image', 'push', '--platform', 'linux/amd64', tag]);
      const digests = Array.from(pushed.matchAll(/digest: (sha256:[a-f0-9]{64}) size: [0-9]+/g));
      assert.equal(digests.length, 1);
      const reference = 'docker.io/' + owned.repository + '/' + role + '@' + digests[0][1];
      images[role] = {reference, configDigest: row.configDigest, imageId: row.Id};
      aliases.push({ref: reference, id: row.Id});
    }
    phase = 'release-metadata';
    const receipt = spec.prebuiltPackage.receipt;
    const metadata = {format: 'system-accepted-release-v1', version: receipt.version, tag: 'v' + receipt.version,
      platform: 'linux/amd64', source: {repository: spec.publicUpgrade.metadata.source.repository,
        revision: spec.sourceRevision, tree: spec.sourceTree, sourceLayout: spec.sourceLayout, wizardSourceTree: spec.wizardSourceTree},
      quickstart: {cli: receipt}, acceptance: {candidateJobId: spec.ciIdentity.candidateJobId,
        requiredChecksPassed: true, controllerWizardSameAttempt: true}, images};
    await write('accepted-release.json', JSON.stringify(metadata));
    await write('expected-wizard.json', JSON.stringify(spec.buildMetadata.wizard));
    await tagOwned(candidate, aliases, owned.nginx, spec.images.nginx.id);
    phase = 'media-mount';
    assert.equal(await mountedMedia(candidate, owned), false);
    mediaRequested = true;
    await candidate.call(['exec', candidate.daemon, 'mount', '-t', 'tmpfs', '-o', 'size=2g,mode=0700',
      'tmpfs', owned.media], {boundedTransport: true});
    assert.equal(await mountedMedia(candidate, owned), true);
    phase = 'pre-carrier-cache';
    const cache = await buildCache(candidate);

    phase = 'carrier-invocation';
    const {runtimeVolumes} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeTransport.service');
    // Mount the private media exactly once even though it sits beneath the workspace.
    const command = ['run', '--rm', '--name', owned.helperName, '--label', ownerLabel + '=' + candidate.id,
      '--network', 'host', '--user', '0:0', '--memory', '768m', '--cpus', '1', '--entrypoint', runtime + '/node',
      '--mount', 'type=bind,src=' + fixture + ',dst=' + fixture + ',bind-recursive=disabled',
      '--mount', 'type=bind,src=' + owned.media + ',dst=' + owned.media,
      '--volume', '/var/run/docker.sock:/var/run/docker.sock', ...gitlabVolumes(owned),
      ...runtimeVolumes(fixture).flatMap(value => ['--volume', value]), image,
      fixture + '/source/tests/e2e/fresh-quickstart.js', 'private-fresh-quickstart', candidate.id];
    const output = await candidate.inner(command, {timeout: 480000, boundedTransport: true, failureCodes});
    phase = 'final-evidence';
    const observed = JSON.parse(output.split('\n').at(-1));
    assert.deepEqual(observed, {freshFirstAccess: true, version: receipt.version, packageSha256: receipt.sha256});
    assert.deepEqual(await buildCache(candidate), cache);
    assert.deepEqual((await inventory(candidate)).images, before.images);
    result = {format: 'system-quickstart-native-v1', runId: candidate.id, version: receipt.version,
      sourceRevision: spec.sourceRevision, sourceTree: spec.sourceTree, sourceLayout: spec.sourceLayout,
      wizardSourceTree: spec.wizardSourceTree, pipelineId: spec.ciIdentity.pipelineId,
      candidateJobId: spec.ciIdentity.candidateJobId, packageSha256: receipt.sha256, packageJobId: receipt.packageJobId,
      controllerImageId: images.controller.imageId, wizardImageId: images.wizard.imageId,
      controllerManifestDigest: images.controller.reference.split('@')[1], wizardManifestDigest: images.wizard.reference.split('@')[1],
      firstAccess: true, noBuild: true, isolatedRegistry: true, storageSelected: true};
  } catch (error) {
    if (!cleanupReady) throw stageFailure(error, undefined, phase);
    failure = error;
  }

  const previousCleanup = candidate.cleanupDeadline;
  candidate.cleanupDeadline = candidate.now() + 180000;
  let cleanupFailure;
  try {
    await ownedDaemon(candidate);
    await cleanup(candidate, before, owned, aliases, mediaRequested);
  } catch (error) {
    cleanupFailure = error;
  } finally {
    candidate.cleanupDeadline = previousCleanup;
  }
  const outcome = stageFailure(failure, cleanupFailure, phase);
  if (outcome) throw outcome;
  return {...result, cleanupVerified: true};
}

async function registryManifest(images, repository) {
  for (const role of roles) {
    const {reference, configDigest} = images[role];
    const digest = reference.split('@')[1];
    assert.equal(reference, 'docker.io/' + repository + '/' + role + '@' + digest);
    assert(imageId(digest) && imageId(configDigest));
    const response = await fetch(mirror + '/v2/' + repository + '/' + role + '/manifests/' + digest, {
      redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {accept: 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json'},
    });
    assert.equal(response.status, 200);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      assert(bytes <= 1024 * 1024);
      chunks.push(chunk);
    }
    const manifest = Buffer.concat(chunks);
    assert.equal('sha256:' + crypto.createHash('sha256').update(manifest).digest('hex'), digest);
    const data = JSON.parse(manifest);
    assert.equal(data.schemaVersion, 2);
    assert.equal(data.config.digest, configDigest);
  }
}

async function nativeInstall(id, phase) {
  const owned = paths(id), {fixture} = owned;
  assert(process.geteuid() === 0 && process.platform === 'linux' && process.arch === 'x64');
  assert.equal(fs.realpathSync(fixture), fixture);
  assert.equal(fs.readFileSync(fixture + '/owner', 'utf8'), id);
  const checkout = '/opt/system-bootstrapper', selector = '/etc/system-bootstrapper/persistence.env';
  const bootstrapRuntime = '/opt/system-bootstrapper-runtime';
  for (const target of [checkout, selector, owned.live, bootstrapRuntime]) {
    assert.equal(fs.lstatSync(target, {throwIfNoEntry: false}), undefined);
  }
  assert.notEqual(fs.statSync(owned.media).dev, fs.statSync(fixture).dev);
  assert.deepEqual(fs.readdirSync(owned.media), []);
  assert(fs.statSync('/var/run/docker.sock').isSocket());
  const environment = {
    PATH: '/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/gitlab/embedded/bin', HOME: '/root',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    PERSISTENCE_MODE: 'volume', PERSISTENT_MOUNT: owned.media, PERSISTENT_DIR: owned.live,
    PERSISTENT_UUID: '', NGINX_IMAGE: owned.nginx,
  };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, environment);
  fs.symlinkSync(fixture + '/docker.native', '/usr/local/bin/docker');
  fs.mkdirSync('/usr/local/lib/docker/cli-plugins', {recursive: true});
  fs.symlinkSync(fixture + '/docker-compose.native', '/usr/local/lib/docker/cli-plugins/docker-compose');

  phase('manifest');
  const metadata = fixture + '/accepted-release.json', archive = fixture + '/accepted-cli.tgz';
  const accepted = read(metadata);
  await registryManifest(accepted.images, owned.repository);
  Object.assign(process.env, {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file://' + fixture + '/source.insteadOf',
    GIT_CONFIG_VALUE_0: accepted.source.repository});

  phase('package');
  fs.mkdirSync(bootstrapRuntime, {mode: 0o700});
  const unpacked = unpackAccepted(metadata, archive, bootstrapRuntime + '/staging');
  const location = bootstrapRuntime + '/cli/node_modules/@systembootstrapper';
  fs.mkdirSync(location, {recursive: true, mode: 0o755});
  const cli = location + '/cli';
  fs.renameSync(unpacked.packageRoot, cli);
  fs.writeFileSync(bootstrapRuntime + '/node-executable', process.execPath + '\n', {mode: 0o600});
  fs.copyFileSync(metadata, bootstrapRuntime + '/accepted-release.json', fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(archive, bootstrapRuntime + '/accepted-cli.tgz', fs.constants.COPYFILE_EXCL);
  const receipt = unpacked.receipt;
  const compiled = name => require(cli + '/dist/' + name);
  const {HostInstallService} = compiled('modules/host/install');
  const {HostBootstrapModule} = compiled('modules/host-bootstrap/hostBootstrap.module');
  const {QuickstartPreflightService} = compiled('modules/host-bootstrap/quickstartPreflight.service');
  const {UbuntuHostService} = compiled('modules/host-bootstrap/ubuntu.service');
  const {nativeProcess} = compiled('common/runtime/process');
  const {verifyWizardBuildOutput} = compiled('common/runtime/buildMetadata');
  const {environmentAssignments} = compiled('common/runtime/environmentAssignments');
  const {MODULE_METADATA} = require(cli + '/node_modules/@nestjs/common/constants');
  const docker = args => nativeProcess.run('docker', args, {env: process.env, timeout: 30000}).stdout.trim();

  // The carrier has no booted systemd or APT provisioning. Only these Ubuntu
  // operations are substituted, in this process and without a production switch.
  const substrate = [];
  let failedCommand;
  const runner = {run(binary, args, options) {
    if (binary === process.execPath && args[1] === 'firewall') {
      assert.equal(args[0], cli + '/dist/cli/main.js');
      assert.deepEqual(args.slice(1), ['firewall', 'host-provision', '--checkout', checkout,
        '--state', owned.live + '/configuration']);
      substrate.push('firewall');
      return {stdout: ''};
    }
    try {
      return nativeProcess.run(binary, args, options);
    } catch (error) {
      // HostInstallService reduces native failures to command-failed:<binary>.
      // Remember only fixed verbs from this invocation of its real runner.
      const name = binary === process.execPath ? 'node' : binary === 'docker' ? 'docker' : undefined;
      let operation;
      if (name === 'docker' && args[0] === '--host=unix:///var/run/docker.sock') {
        const [, verb, subcommand] = args;
        const command = verb === 'pull' ? verb : verb + ' ' + subcommand;
        operation = installCommands.docker[command];
      } else if (name === 'node') {
        operation = installCommands.node[args[1]];
      }
      failedCommand = installOperations.has(operation) ? {name, operation} : undefined;
      throw error;
    }
  }};
  const substitutions = new Map([
    [HostInstallService, new HostInstallService(runner)],
    [QuickstartPreflightService, {async check(env) {
      assert.equal(env.PERSISTENT_MOUNT, owned.media);
      assert.equal(env.PERSISTENT_DIR, owned.live);
      assert.match(docker(['version', '--format', '{{.Server.Version}}']), /^\d+\.\d+\.\d+/);
      assert.match(docker(['compose', 'version', '--short']), /^v?\d+\.\d+\.\d+/);
      substrate.push('preflight');
    }}],
    [UbuntuHostService, {async install() { substrate.push('ubuntu'); }}],
  ]);
  const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, HostBootstrapModule);
  assert(providers && [...substitutions.keys()].every(token => providers.filter(item => item.provide === token).length === 1));
  Reflect.defineMetadata(MODULE_METADATA.PROVIDERS, providers.map(item => substitutions.has(item.provide) ?
    {provide: item.provide, useValue: substitutions.get(item.provide)} : item), HostBootstrapModule);

  phase('install');
  const {main} = compiled('cli/main');
  const retainedArchive = bootstrapRuntime + '/accepted-cli.tgz';
  const retainedMetadata = bootstrapRuntime + '/accepted-release.json';
  try {
    await main(['host-bootstrap', 'quickstart', '--checkout', checkout, '--metadata', metadata, '--artifact', retainedArchive]);
  } catch (error) {
    phase(installFailurePhase(error, failedCommand));
    throw error;
  }
  assert.deepEqual(substrate, ['preflight', 'ubuntu', 'firewall']);
  phase('register-command');
  await main(['cli-install', '--runtime', bootstrapRuntime, '--release-metadata', retainedMetadata,
    '--artifact', retainedArchive, '--checkout', checkout]);
  assert.match(execFileSync('/usr/local/bin/system-bootstrapper', ['--version'], {encoding: 'utf8', timeout: 30000}),
    new RegExp('^' + receipt.version.replaceAll('.', '\\.') + '\\s*$'));

  phase('running-images');
  const runtimeReceipt = read(owned.live + '/configuration/.release-images.json');
  assert.equal(runtimeReceipt.status, 'startup-requested');
  assert.equal(runtimeReceipt.productRelease.version, receipt.version);
  assert.equal(runtimeReceipt.sourceCommit, accepted.source.revision);
  assert.equal(runtimeReceipt.sourceTree, accepted.source.tree);
  assert.equal(runtimeReceipt.sourceLayout, accepted.source.sourceLayout);
  assert.equal(runtimeReceipt.wizardSourceTree, accepted.source.wizardSourceTree);
  const settings = environmentAssignments(fs.readFileSync(selector, 'utf8'));
  assert.equal(settings.PERSISTENCE_MODE, 'volume');
  assert.equal(settings.PERSISTENT_MOUNT, owned.media);
  assert.equal(settings.PERSISTENT_DIR, owned.live);
  for (const [index, row] of JSON.parse(docker(['container', 'inspect', 'system_bootstrapper_1', 'system_wizard_1'])).entries()) {
    const role = roles[index];
    assert.equal(row.State.Running, true);
    assert.equal(row.Image, accepted.images[role].imageId);
    assert.equal(row.Config.Image, accepted.images[role].reference);
    assert.equal(runtimeReceipt.images[role].imageId, row.Image);
    assert.equal(runtimeReceipt.images[role].candidateJobId, accepted.acceptance.candidateJobId);
    if (role === 'controller') assert.equal(docker(['exec', row.Id, 'cat', '/system/VERSION']), receipt.version);
  }
  const running = docker(['container', 'ls', '--all', '--filter', 'label=com.docker.compose.project=system', '--format', '{{.Names}}']);
  assert.deepEqual(sorted(running.split('\n')), ['system_bootstrapper_1', 'system_sync_1', 'system_wizard_1']);

  phase('http');
  const request = (route, options) => fetch('http://127.0.0.1' + route, {
    redirect: 'error', ...options, signal: AbortSignal.timeout(10000),
  });
  const homepage = await request('/configuration');
  assert(homepage.status === 200 && /<html/i.test(await homepage.text()));
  const wizardBuild = await request('/wizard-build.json');
  assert.equal(wizardBuild.status, 200);
  verifyWizardBuildOutput(await wizardBuild.json(), read(fixture + '/expected-wizard.json'));
  const controllerVersion = await request('/controller-runtime.json');
  assert.equal(controllerVersion.status, 200);
  assert.deepEqual(await controllerVersion.json(), {version: receipt.version});
  const status = await request('/sync/status');
  assert.equal(status.status, 401);
  await status.body?.cancel();
  const auth = owned.live + '/configuration/sync-auth.env';
  const stat = fs.lstatSync(auth);
  assert(stat.isFile() && stat.uid === 0 && (stat.mode & 0o777) === 0o600);
  const credentials = environmentAssignments(fs.readFileSync(auth, 'utf8'));
  assert(credentials.SYNC_USER && credentials.SYNC_PASS);
  const login = await request('/sync/login', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({username: credentials.SYNC_USER, password: credentials.SYNC_PASS})});
  assert.equal(login.status, 200);
  const {accessToken} = await login.json();
  assert(typeof accessToken === 'string' && accessToken.length > 0);
  const headers = {authorization: 'Bearer ' + accessToken};
  const config = await request('/sync/config/main', {headers});
  assert.equal(config.status, 404);
  await config.body?.cancel();
  const suggestions = await request('/sync/config/suggestions', {headers});
  assert.equal(suggestions.status, 200);
  const initial = await suggestions.json();
  assert(initial.source === 'derived' && initial.config?.syncEnable === 'true');
  assert(!fs.existsSync(owned.live + '/configuration/.docker.env'));
  return {freshFirstAccess: true, version: receipt.version, packageSha256: receipt.sha256};
}

function sanitize(value) {
  const gitIds = ['sourceRevision', 'sourceTree', 'wizardSourceTree'];
  const jobIds = ['pipelineId', 'candidateJobId', 'packageJobId'];
  const imageIds = ['controllerImageId', 'wizardImageId', 'controllerManifestDigest', 'wizardManifestDigest'];
  const facts = ['firstAccess', 'noBuild', 'isolatedRegistry', 'storageSelected', 'cleanupVerified'];
  if (value?.format !== 'system-quickstart-native-v1' || value.sourceLayout !== 'system-monorepo-v2' ||
    !/^[a-f0-9]{24}$/.test(value.runId || '') || !/^\d+\.\d+\.\d+$/.test(value.version || '') ||
    !/^[a-f0-9]{64}$/.test(value.packageSha256 || '') || value.packageJobId === value.candidateJobId ||
    !gitIds.every(key => /^[a-f0-9]{40}$/.test(value[key] || '')) ||
    !jobIds.every(key => Number.isSafeInteger(value[key]) && value[key] > 0) ||
    !imageIds.every(key => imageId(value[key])) || !facts.every(key => value[key] === true)) return undefined;
  const keys = ['format', 'sourceLayout', 'runId', 'version', 'packageSha256', ...gitIds, ...jobIds, ...imageIds, ...facts];
  return Object.fromEntries(keys.map(key => [key, value[key]]));
}

module.exports = {mirror, selected, run, sanitize, failureCodes, outerFailureCodes, cleanup, paths, tagOwned, stageFailure,
  installFailurePhase};
if (require.main === module) {
  let active = 'boundary';
  const fail = () => { console.error(failureLine(active)); process.exitCode = 1; };
  if (process.argv[2] !== 'private-fresh-quickstart' || process.argv.length !== 4) fail();
  else nativeInstall(process.argv[3], phase => { active = phase; }).then(value => console.log(JSON.stringify(value)), fail);
}
