'use strict';
// Extend the existing restored-data candidate; no second platform is allocated.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const graph = require('../../infrastructure/releases/upgrade-paths.json');
const {createPublicationRuntime} = require('../../apps/bootstrapper/dist/modules/release/publicationRuntime');
const {readSourceIdentity, wizardTreeEntry} = require('../../apps/bootstrapper/dist/modules/release/sourceIdentity');
const {sourceWizardPaths} = require('../../apps/bootstrapper/dist/common/runtime/sourceLayout');
const {candidateBuildMetadata, verifyCandidateBuildLabels} = require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');
const recovery = require('./recovery');
const {isGuidedPublicUpgradeEdge} = require('../../apps/bootstrapper/dist/modules/release/publicUpgradeEvidence');
const {terminalContainerState} = require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/policy');
const {fixtureRuntime,runtimeVolumes} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeTransport.service');
const diagnostics = require('./public-upgrade-diagnostics.json');
const security = require('../../infrastructure/gitlab/security-release.json');
const {manifest} = createPublicationRuntime(security).images;
const hash = raw => crypto.createHash('sha256').update(raw).digest('hex');
const required = (value, code) => { if (!value) throw Error(code); };
const root = path.resolve(__dirname, '../..');
const digest = value => /^[a-f0-9]{64}$/.test(value || '');

function guidedFixtureEdge(edge) {
  return isGuidedPublicUpgradeEdge(edge.from, edge.to) &&
    edge.kind === 'controller-wizard' && edge.databaseMigration === false;
}

function publishedSource(metadata) {
  const source = metadata?.source;
  try {
    return readSourceIdentity({
      sourceRevision: source.revision, sourceTree: source.tree,
      sourceLayout: source.sourceLayout, wizardRevision: source.wizardRevision,
      wizardSourceTree: source.wizardSourceTree,
    });
  } catch {
    throw Error('previous-public-release-identity-invalid');
  }
}

function sanitizeGitlabFailure(value) {
  if(!value||!['running','completed','unavailable'].includes(value.phase))return undefined;
  if(value.phase==='completed')return Number.isInteger(value.exitCode)&&value.exitCode>=0&&value.exitCode<=255?
    {phase:'completed',exitCode:value.exitCode}:undefined;
  return {phase:value.phase};
}

async function download(repository, version, request = fetch) {
  required(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repository) &&
    repository.split('/').every(part => !['.', '..'].includes(part)), 'public-upgrade-repository-invalid');
  let url = 'https://github.com/' + repository + '/releases/download/v' + version + '/system-release-v' + version + '.json';
  for (let redirects = 0; redirects < 5; redirects++) {
    const response = await request(url, {redirect: 'manual', signal: AbortSignal.timeout(30000)});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = new URL(response.headers.get('location'), url);
      required(next.protocol === 'https:' && !next.username && !next.password && !next.port &&
        ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname), 'public-upgrade-download-redirect');
      url = next.href; continue;
    }
    required(response.ok, 'previous-public-release-unavailable');
    const bytes = Buffer.from(await response.arrayBuffer());
    required(bytes.length <= 1024 ** 2, 'previous-public-metadata-too-large');
    const metadata = JSON.parse(bytes);
    publishedSource(metadata);
    required(metadata.format === 'system-accepted-release-v1' && metadata.version === version && metadata.tag === 'v' + version &&
      metadata.platform === 'linux/amd64' && metadata.source.repository === 'https://github.com/' + repository + '.git' &&
      metadata.acceptance?.requiredChecksPassed === true && metadata.acceptance?.controllerWizardSameAttempt === true &&
      Number.isSafeInteger(metadata.acceptance.candidateJobId) && metadata.acceptance.candidateJobId > 0,
    'previous-public-release-identity-invalid');
    return metadata;
  }
  throw Error('public-upgrade-download-redirect-limit');
}
async function prepare(output, env = process.env, execute = execFileSync, request = fetch, inspectManifest = manifest) {
  const version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  const incoming = graph.transitions.filter(row => row.to === version);
  required(incoming.length === 1, 'one-explicit-previous-public-upgrade-fixture-required');
  const edge = incoming[0];
  const metadata = await download(env.SYSTEM_TEST_PUBLIC_RELEASE_REPOSITORY || 'kihyoun/system', edge.from, request);
  const source = publishedSource(metadata);
  const images = {};
  let buildMetadata;
  for (const role of ['controller', 'wizard']) {
    const row = metadata.images[role];
    required(/^(?:docker\.io\/)?[a-z0-9_-]+\/[a-z0-9._-]+@sha256:[a-f0-9]{64}$/.test(row.reference || '') &&
      /^sha256:[a-f0-9]{64}$/.test(row.imageId || '') && /^sha256:[a-f0-9]{64}$/.test(row.configDigest || ''), 'previous-public-image-reference-invalid');
    const [repository, digest] = row.reference.replace(/^docker.io\//, '').split('@');
    let published;
    try { published = await inspectManifest(repository, digest, request); }
    catch { throw Error('previous-public-manifest-verification-failed'); }
    required(published?.digest === digest && published.configDigest === row.configDigest,
      'previous-public-manifest-identity-mismatch');
    execute('docker', ['pull', row.reference], {stdio: 'inherit', timeout: 600000});
    const image = JSON.parse(execute('docker', ['image', 'inspect', row.reference], {encoding: 'utf8'}))[0];
    // Docker's classic store reports the config ID; containerd may report the
    // manifest ID. The publisher records its accepted local ID independently.
    required(image.Id === row.imageId && image.Os === 'linux' && image.Architecture === 'amd64' &&
      (image.RepoDigests || []).map(value => value.replace(/^docker.io\//, '')).includes(row.reference.replace(/^docker.io\//, '')) &&
      image.Config?.Labels?.['org.opencontainers.image.revision'] ===
        (role === 'controller' || source.sourceLayout ? source.sourceRevision : source.wizardRevision) &&
      image.Config?.Labels?.['org.system-bootstrapper.test-job'] === String(metadata.acceptance.candidateJobId) &&
      (role !== 'wizard' || image.Config?.Labels?.['org.system-bootstrapper.source-revision'] === metadata.source.revision),
    'previous-public-image-identity-mismatch');
    if (source.sourceLayout === 'system-monorepo-v2') {
      try {
        const labels = image.Config.Labels;
        const expected = buildMetadata?.controller ?? candidateBuildMetadata(metadata.version, source.sourceRevision, {
          CI_JOB_ID: String(metadata.acceptance.candidateJobId),
          CI_JOB_STARTED_AT: labels['org.opencontainers.image.created'],
        });
        verifyCandidateBuildLabels(labels, expected);
        buildMetadata ??= {controller: expected, wizard: expected};
      } catch {
        throw Error('previous-public-build-metadata-mismatch');
      }
    }
    const archive = path.join(output, 'previous-public-' + role + '.tar');
    execute('docker', ['image', 'save', '--output', archive, row.reference], {stdio: 'inherit', timeout: 600000});
    images[role === 'controller' ? 'previousController' : 'previousWizard'] = {id: image.Id, archive};
  }
  return {metadata, edge, images, ...(buildMetadata ? {buildMetadata} : {})};
}
function archiveConfigDigest(archive, execute = execFileSync) {
  // Reuse the saved candidate archive, since its future public manifest does
  // not exist yet. Docker save emits this compatibility manifest in both stores.
  try {
    const read = filename => execute('tar', ['-xOf', archive, filename],
      {timeout: 120000, maxBuffer: 8 * 1024 ** 2});
    const rows = JSON.parse(read('manifest.json'));
    required(Array.isArray(rows) && rows.length === 1 &&
      /^(?:[a-f0-9]{64}\.json|blobs\/sha256\/[a-f0-9]{64})$/.test(rows[0].Config || ''), 'invalid-config');
    const digest = 'sha256:' + hash(read(rows[0].Config));
    required(rows[0].Config.replace(/^blobs\/sha256\//, '').replace(/\.json$/, '') === digest.slice(7), 'invalid-config');
    return digest;
  } catch { throw Error('public-upgrade-candidate-archive-config-invalid'); }
}
function readConfiguration(state, bindingRequired) {
  const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
  const projects = path.join(state, '.projects.env');
  const names = fs.readdirSync(projects).filter(name => /^\.[A-Za-z0-9_.-]+\.env$/.test(name)).sort();
  const files = Object.fromEntries(['.docker.env', ...names.map(name => '.projects.env/' + name)]
    .map(name => [name, fs.readFileSync(path.join(state, name), 'utf8')]));
  const binding = path.join(projects, '.wizard.env.system-beta.json');
  const stat = fs.lstatSync(binding, {throwIfNoEntry: false});
  if (stat) {
    if (!stat.isFile()) throw Error('public-upgrade-configuration-changed');
    files.systemBetaBindingSha256 = crypto.createHash('sha256').update(fs.readFileSync(binding)).digest('hex');
  } else if (bindingRequired) {
    throw Error('public-upgrade-configuration-changed');
  }
  return files;
}
async function configuration(candidate) {
  const bindingRequired = candidate.guidedBindingRestored === true && candidate.spec?.sourceLayout === 'system-monorepo-v2';
  const script = 'try { process.stdout.write(JSON.stringify((' + readConfiguration.toString() +
    ')("/state",' + JSON.stringify(bindingRequired) + '))); } catch (error) {' +
    ' console.error(error.message === "public-upgrade-configuration-changed" ? "Upgrade configuration changed" : "Upgrade configuration unreadable"); process.exitCode=1; }';
  const failureCodes = {'Upgrade configuration changed': 'public-upgrade-configuration-changed',
    'Upgrade configuration unreadable': 'public-upgrade-configuration-unreadable'};
  return JSON.parse(await candidate.inner(['exec', 'system_bootstrapper_1', 'node', '-e', script], {failureCodes}));
}
function preserved(files) {
  return hash(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, raw]) => [name,
    name === '.docker.env' ? raw.replace(/^(?:export )?(?:BOOTSTRAPPER_IMAGE|WIZARD_IMAGE)=.*(?:\n|$)/gm, '') : raw]))));
}
function prepareSource(output, previous, env = process.env, execute = execFileSync) {
  const identity = publishedSource(previous);
  required(/^[a-f0-9]{40}$/.test(env.CI_COMMIT_SHA || ''), 'public-upgrade-exact-source-required');
  const temporary = fs.mkdtempSync(path.join(output, '.public-upgrade-source-'));
  const source = path.join(temporary, 'source');
  const archive = path.join(output, 'public-upgrade-source.tar.gz');
  const staged = path.join(temporary, 'source.tar.gz');
  const git = args => execute('git', args, {stdio: 'pipe', timeout: 120000,
    env: {...env, GIT_TERMINAL_PROMPT: '0'}, maxBuffer: 1024 * 1024});
  // This short-lived checkout is archived with its Git objects. A detached repack can outlive fetch.
  const fetchRevision = (repository, revision) =>
    git(['-C', source, 'fetch', '--no-auto-maintenance', '--depth=1', repository, revision]);
  let failed = false;
  try {
    git(['init', source]);
    fs.chmodSync(path.join(source, '.git'), 0o700);
    fetchRevision(root, env.CI_COMMIT_SHA);
    git(['-C', source, 'checkout', '--detach', env.CI_COMMIT_SHA]);
    fetchRevision(previous.source.repository, previous.source.revision);
    required(String(git(['-C', source, 'rev-parse', previous.source.revision + '^{tree}'])).trim() === previous.source.tree &&
      String(git(['-C', source, 'ls-tree', previous.source.revision, ...sourceWizardPaths])).trim() ===
      wizardTreeEntry(identity), 'previous-public-source-identity-mismatch');
    try {
      execute('tar', ['-czf', staged, '-C', source, '.'], {stdio: 'pipe', timeout: 120000});
      fs.chmodSync(staged, 0o600);
      const sha256 = recovery.hashFile(staged);
      fs.renameSync(staged, archive);
      return {archive, sha256};
    } catch (cause) {
      throw new Error('public-upgrade-source-archive-failed', {cause});
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      fs.rmSync(temporary, {recursive: true, force: true});
    } catch (cause) {
      if (!failed) throw new Error('public-upgrade-source-cleanup-failed', {cause});
      console.error('Public upgrade source cleanup failed.');
    }
  }
}
async function replaceController(candidate, baseline, image, fixture) {
  const labels = Object.fromEntries(Object.entries(baseline.Config.Labels || {})
    .filter(([key]) => key.startsWith('com.docker.compose.') && key !== 'com.docker.compose.image'));
  // The restored controller was created manually. Compose discovers only
  // containers with a config-hash label; this fixture marker makes its native
  // configuration differ so Compose recreates the controller with real labels.
  labels['com.docker.compose.config-hash'] ||= hash(JSON.stringify({fixture: 'public-upgrade-controller', image}));
  Object.assign(labels, {'com.docker.compose.project': 'system', 'com.docker.compose.service': 'bootstrapper',
    'com.docker.compose.container-number': '1', 'com.docker.compose.oneoff': 'False'});
  const args = ['create', '--name', 'system_bootstrapper_1', '--restart', baseline.HostConfig.RestartPolicy.Name];
  for (const [key, value] of Object.entries(labels)) args.push('--label', key + '=' + value);
  for (const value of baseline.Config.Env) args.push('--env', value);
  for (const value of baseline.HostConfig.ExtraHosts || []) args.push('--add-host', value);
  for (const mount of baseline.Mounts) {
    required(['bind', 'volume'].includes(mount.Type), 'public-upgrade-unexpected-candidate-mount');
    const source = mount.Type === 'volume' ? mount.Name : mount.Source;
    // Match the native Compose short syntax for named volumes and the Docker
    // socket. Its long bind syntax for runners and host-letsencrypt uses --mount.
    // Paired recovery compares the actual retained Mounts, including Mode.
    if (fixture && (mount.Type === 'volume' || mount.Destination === '/var/run/docker.sock')) {
      args.push('--volume', source + ':' + mount.Destination + ':' + (mount.RW ? 'rw' : 'ro'));
    } else {
      args.push('--mount', 'type=' + mount.Type + ',src=' + source + ',dst=' + mount.Destination + (mount.RW ? '' : ',readonly'));
    }
  }
  if (fixture) args.push('--env', 'SYSTEM_PUBLIC_UPGRADE_FIXTURE=' + fixture,
    '--volume', fixture + ':' + fixture + ':ro',
    '--volume', fixture + '/source/tests/e2e/public-upgrade-docker.js:/usr/bin/docker:ro',
    '--volume', fixture + '/source/tests/e2e/public-upgrade-docker.js:/usr/bin/docker-compose:ro',
    ...runtimeVolumes(fixture).flatMap(value => ['--volume', value]));
  await candidate.inner(['stop', '--time', '30', 'system_bootstrapper_1']);
  await candidate.inner(['rm', 'system_bootstrapper_1']);
  await candidate.inner([...args, image]);
  await candidate.inner(['start', 'system_bootstrapper_1']);
}

function controllerFixture(baseline, fixture) {
  // Keep only the disposable platform's adapters. The native Compose file
  // must continue to select release images, storage and staged startup.
  const inherited = Object.fromEntries(baseline.Config.Env.map(value => [value.slice(0, value.indexOf('=')), value.slice(value.indexOf('=') + 1)]));
  const environment = Object.fromEntries(['GITLAB_OMNIBUS_CONFIG', 'GITLAB_RUNNER_HELPER_IMAGE',
    'SYSTEM_WIZARD_ENVIRONMENT_IMAGE'].filter(key => Object.hasOwn(inherited, key)).map(key => [key, inherited[key]]));
  environment.SYSTEM_PUBLIC_UPGRADE_FIXTURE = fixture;
  const volumes = [fixture + ':' + fixture + ':ro',
    fixture + '/source/tests/e2e/public-upgrade-docker.js:/usr/bin/docker:ro',
    fixture + '/source/tests/e2e/public-upgrade-docker.js:/usr/bin/docker-compose:ro', ...runtimeVolumes(fixture)];
  return {services: {bootstrapper: {environment, volumes, network_mode: 'bridge',
    extra_hosts: baseline.HostConfig.ExtraHosts || []}}};
}

async function webReconciliation(candidate, selectedImages) {
  required(/^sha256:[a-f0-9]{64}$/.test(selectedImages.system_bootstrapper_1 || '') &&
    /^sha256:[a-f0-9]{64}$/.test(selectedImages.system_wizard_1 || '') &&
    /^sha256:[a-f0-9]{64}$/.test(candidate.spec.images.nginx?.id || ''), 'public-upgrade-selected-images-differ');
  const rows = JSON.parse(await candidate.inner(['inspect', 'system_web_1']));
  required(Array.isArray(rows) && rows.length === 1, 'public-upgrade-selected-images-differ');
  const web = rows[0];
  required(web?.Name === '/system_web_1' && /^[a-f0-9]{64}$/.test(web.Id || '') &&
    web.Image === candidate.spec.images.nginx.id && web.State?.Status === 'running' &&
    web.State.Running === true && web.State.OOMKilled === false && web.State.Dead === false &&
    !['Paused', 'Restarting'].some(key => web.State[key]) &&
    (!web.State.Health || web.State.Health.Status === 'healthy'), 'public-upgrade-selected-images-differ');
  return {previousId: web.Id, imageId: web.Image, controllerImageId: selectedImages.system_bootstrapper_1};
}

async function replaceControllerAndWait(candidate, baseline, image, wizard, fixture) {
  const selectedImages = {system_bootstrapper_1: image, system_wizard_1: wizard};
  const web = await webReconciliation(candidate, selectedImages);
  await replaceController(candidate, baseline, image, fixture);
  await waitForServices(candidate, 600000, selectedImages, web);
}

async function waitForServices(candidate, milliseconds = 600000, selectedImages = {}, web) {
  const names = ['system_bootstrapper_1', 'system_web_1', 'system_gitlab_1', 'system_wizard_1', 'runner_docker_1'];
  required(Object.entries(selectedImages).every(([name, image]) =>
    names.includes(name) && /^sha256:[a-f0-9]{64}$/.test(image)), 'public-upgrade-selected-images-differ');

  if (web !== undefined) {
    required(web && /^[a-f0-9]{64}$/.test(web.previousId || '') &&
      /^sha256:[a-f0-9]{64}$/.test(web.imageId || '') &&
      /^sha256:[a-f0-9]{64}$/.test(web.controllerImageId || '') &&
      selectedImages.system_bootstrapper_1 === web.controllerImageId &&
      /^sha256:[a-f0-9]{64}$/.test(selectedImages.system_wizard_1 || ''), 'public-upgrade-selected-images-differ');
  }

  await candidate.wait(async () => {
    const rows = JSON.parse(await candidate.inner(['inspect', ...names]));
    const controller = rows.find(row => row.Name === '/system_bootstrapper_1');
    const reconciling = web && controller?.Image === web.controllerImageId &&
      controller.State?.Status === 'running' && controller.State.Running === true &&
      controller.State.OOMKilled === false && controller.State.Dead === false &&
      !['Paused', 'Restarting'].some(key => controller.State[key]);
    for (const row of rows) {
      const reconcilingWeb = web && row.Name === '/system_web_1';

      if (reconcilingWeb) {
        if (!/^[a-f0-9]{64}$/.test(row.Id || '') || row.Image !== web.imageId) {
          throw Object.assign(Error('public-upgrade-selected-images-differ'), {noRetry: true});
        }

        // Explicit native controller startup recreates this exact previous proxy.
        // Its clean exit is pending replacement, never evidence of readiness.
        if (reconciling && row.Id === web.previousId && row.State?.Status === 'exited' &&
          row.State.Running === false && row.State.ExitCode === 0 &&
          row.State.OOMKilled === false && row.State.Dead === false &&
          row.State.Paused !== true && row.State.Restarting !== true) {
          continue;
        }
      }

      const terminal = terminalContainerState(row) ||
        (reconcilingWeb && row.Id !== web.previousId && row.State?.Dead === true ? 'dead' : undefined);
      if (terminal) throw Object.assign(Error('public-upgrade-service-' + terminal), {noRetry: true,
        ...(Number.isInteger(row.State.ExitCode) && row.State.ExitCode >= 0 && row.State.ExitCode <= 255 ? {exitCode: row.State.ExitCode} : {})});
    }
    return rows.length === names.length && new Set(rows.map(row => row.Name)).size === names.length &&
      rows.every(row => {
        const name = row.Name?.replace(/^\//, '');
        return names.includes(name) && row.State?.Running === true &&
          row.State.Status !== 'removing' &&
          (!Object.hasOwn(selectedImages, name) || row.Image === selectedImages[name]) &&
          (!web || name !== 'system_web_1' || (row.Id !== web.previousId &&
            row.State.Status === 'running' && row.State.OOMKilled === false && row.State.Dead === false)) &&
          !['Paused', 'Restarting', 'Dead'].some(key => row.State[key]) &&
          (!row.State.Health || row.State.Health.Status === 'healthy');
      });
  }, milliseconds);
}

class NativeCLI {
  constructor(candidate) {
    this.candidate = candidate;
    this.live = candidate.spec.restore.base;
    this.fixture = this.live + '/public-upgrade-fixture-' + candidate.id;
    this.planDir = this.live + '/recovery/public-upgrades/candidate-' + candidate.id;
    this.guidedPlanDir = this.live + '/recovery/guided-upgrades/candidate-' + candidate.id;
    this.storage = this.live + '/public-upgrade-storage.env';
  }

  async write(filename, input) {
    await this.candidate.inner(['run', '--rm', '-i', '--network', 'none', '--memory', '128m', '--cpus', '0.25',
      '--entrypoint', '/usr/local/bin/node', '--volume', this.live + ':' + this.live,
      this.candidate.spec.images.candidate.id, '/system/dist/modules/testing/publicUpgradeEntry.js',
      'write', filename], {input});
  }

  verificationCredentialName() {
    required(/^[a-f0-9]{24}$/.test(this.candidate.id), 'public-upgrade-native-operation-invalid');
    return 'disposable-public-upgrade-' + this.candidate.id;
  }

  async createCredential() {
    if (this.token) return;
    const name = this.verificationCredentialName();
    const scope = guidedFixtureEdge(this.candidate.spec.publicUpgrade.edge) ? 'read_api' : 'api';
    this.credentialRequested = true;
    const token = await this.candidate.rails("require 'json';u=User.find_by_username('root');t=u.personal_access_tokens.create!(name:'" +
      name + "',scopes:['" + scope + "'],expires_at:Date.current + 2);puts JSON.generate(token:t.token,root_id:u.id)");
    required(typeof token?.token === 'string' && token.token.length > 0 &&
      Number.isSafeInteger(token.root_id) && token.root_id > 0, 'public-upgrade-fixture-credential-unverified');
    this.token = token;
  }

  async initialize(baseline, expected, beforeMigration = false) {
    const candidate = this.candidate, storage = require('./local-storage'), prepared = candidate.spec.publicUpgrade.source;
    required(beforeMigration ? !candidate.evidence.gitlabUpgrade?.migrationVerified : candidate.evidence.gitlabUpgrade?.registryVerified === true, 'existing-candidate-registry-ci-proof-required');
    required(prepared && recovery.hashFile(prepared.archive) === prepared.sha256, 'public-upgrade-source-archive-required');
    await candidate.call(['exec', candidate.daemon, 'mkdir', '-p', this.fixture + '/source', this.fixture + '/bin']);
    await candidate.call(['exec', '-i', candidate.daemon, 'tar', '-xzf', '-', '-C', this.fixture + '/source'], {inputFile: prepared.archive});
    await candidate.inner(['run', '--rm', '--network', 'none', '--memory', '256m', '--cpus', '0.25',
      '--entrypoint', '/usr/local/bin/node', '--volume', this.fixture + ':' + this.fixture,
      candidate.spec.images.candidate.id, '/system/dist/modules/testing/publicUpgradeEntry.js',
      'prepare', this.fixture]);
    const previous = candidate.spec.publicUpgrade.metadata;
    // Prove the copied interpreter and bundled modules load in the candidate
    // helper and historical controller before changing the running controller.
    // Offline tests cannot prove this Alpine/glibc boundary; these probes belong to the real candidate gate.
    for (const image of [candidate.spec.images.candidate.id, previous.images.controller.imageId]) {
      const output = await candidate.inner(['run', '--rm', '--network', 'none', '--memory', '128m', '--cpus', '0.25',
        '--entrypoint', fixtureRuntime + '/node', ...runtimeVolumes(this.fixture).flatMap(value => ['--volume', value]),
        image, '-e', "require('/opt/system-public-upgrade/dist/modules/testing/publicUpgradeHostEntry.js');process.stdout.write('runtime-ready')"]);
      required(output.trim() === 'runtime-ready', 'public-upgrade-runtime-unavailable');
    }

    await this.write(this.fixture + '/fixture.json', JSON.stringify({runId: candidate.id, live: this.live, previous, edge:candidate.spec.publicUpgrade.edge,
      spec: {sourceRevision: candidate.spec.sourceRevision, sourceTree: candidate.spec.sourceTree,
        sourceLayout:candidate.spec.sourceLayout,wizardSourceTree:candidate.spec.wizardSourceTree,
        wizardSourceRevision: candidate.spec.wizardSourceRevision, ciIdentity: candidate.spec.ciIdentity, images: candidate.spec.images},
      selectedRestore: candidate.evidence.selectedRestore, workloadBeforeRollback: candidate.futurePublicationWorkload,
      gitlabUpgrade: beforeMigration ? this.securityIdentity() : candidate.evidence.gitlabUpgrade,
      ...(beforeMigration ? {publicationMode:'future-release-before-prerequisite-v1'} : {}),guidedOrigin:candidate.guidedFixtureOrigin}));
    const mappings = [];
    for (const role of ['controller', 'wizard']) {
      mappings.push(previous.images[role].reference.replace(/^docker.io\//, '') + '\t' + previous.images[role].imageId + '\tprevious');
      mappings.push('system-upgrade-fixture/' + role + '@' + candidate.spec.images[role === 'controller' ? 'candidate' : 'wizard'].id +
        '\t' + candidate.spec.images[role === 'controller' ? 'candidate' : 'wizard'].id + '\ttarget');
    }
    for (const [reference,image] of Object.entries(require('./gitlab-upgrade').prepared(candidate).imageIds))
      mappings.push(reference.replace(/^docker.io\//,'')+'\t'+image+'\tsupport');
    await this.write(this.fixture + '/images.tsv', mappings.join('\n') + '\n');
    await this.write(this.fixture + '/compose.yml', JSON.stringify(controllerFixture(baseline, this.fixture)));
    await this.write(this.storage, "export PERSISTENCE_MODE='local'\nexport PERSISTENT_MOUNT='/'\nexport PERSISTENT_DIR='" + this.live +
      "'\nexport PERSISTENT_UUID=''\nexport SEED_DIR='" + storage.SEED + "'\nexport SEED_MOUNT='" + storage.MOUNT + "'\nexport SEED_UUID=''\n");
    await candidate.call(['exec', candidate.daemon, 'cp', '/run/system-bootstrapper/guided-preview-ca.pem', this.fixture + '/ca.pem']);
    await this.createCredential();
    // Refresh this head again after registry CI when entering the paired phase.
    const branch = await candidate.api('/projects/' + expected.projectId + '/repository/branches/' + encodeURIComponent(expected.branch), this.token.token);
    required(/^[a-f0-9]{40}$/.test(branch.commit?.id || ''), 'public-upgrade-existing-head-required');
    this.baselineHead = branch.commit.id;
    const guided = guidedFixtureEdge(candidate.spec.publicUpgrade.edge);
    if (!guided) await this.write(this.fixture + '/token', this.token.token);
    await this.invoke(['initialize']);
    if (beforeMigration) {
      await this.invoke(['gitlab-previous-selectors']);
      await this.invoke(['freeze-publication']);
    }
    // The previous controller reconciles its services asynchronously. Healthy
    // containers from the restored candidate are not the selected public pair.
    await replaceControllerAndWait(candidate, baseline, previous.images.controller.imageId,
      previous.images.wizard.imageId, this.fixture);
    if (guided) {
      try {
        this.layoutHandoff = await require('./prebuilt-layout').verify(this, runtimeVolumes);
      } catch {
        throw Error('prebuilt-layout-handoff-failed');
      }
      required((await this.invoke(['guided-credential-ready'])).ready === true,
        'public-upgrade-guided-credential-bootstrap-unverified');
    }
  }

  async invoke(args) {
    const candidate = this.candidate, storage = require('./local-storage');
    const command = ['run', '--rm', '-i', '--pid', 'host', '--network', 'host', '--memory', '512m', '--cpus', '1',
      '--entrypoint', fixtureRuntime + '/node',
      '--env', 'SYSTEM_PUBLIC_UPGRADE_FIXTURE=' + this.fixture, '--env', 'SYSTEM_PUBLIC_UPGRADE_LIVE=' + this.live,
      '--env', 'PATH=' + this.fixture + '/bin:' + fixtureRuntime + ':/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      '--env', 'GIT_OPTIONAL_LOCKS=0',
      '--env', 'SSL_CERT_FILE=' + this.fixture + '/ca.pem',
      '--env', 'NODE_EXTRA_CA_CERTS=' + this.fixture + '/ca.pem', '--env', 'DOCKER_CONFIG=/tmp/public-upgrade-docker',
      '--volume', this.live + ':' + this.live,
      '--volume', this.fixture + '/source:' + this.fixture + '/source:ro',
      '--volume', '/var/lib/docker:/var/lib/docker:ro', '--volume', '/var/run/docker.sock:/var/run/docker.sock',
      ...runtimeVolumes(this.fixture).flatMap(value => ['--volume', value])];
    const hooks = ['initialize', 'restore-original', 'freeze-publication', 'gitlab-previous-selectors',
      'save-migrated-public-selection', 'candidate-pair-selectors', 'restore-migrated-public-selection',
      'guided-credential-ready'];
    const guided = args[0] === 'guided', gitlab = args[0] === 'gitlab';
    const requested = guided || gitlab ? args[args.indexOf('--operation') + 1] : args[0] === '--operation' ? args[1] : args[0];
    const allowed = guided ? ['plan', 'apply', 'status', 'backup', 'recover-paired', 'recover-credential']
      : gitlab ? ['prepare', 'plan', 'promote', 'status', 'abort', 'rollback'] : [...hooks, 'plan', 'apply', 'status', 'recover'];
    required(allowed.includes(requested), 'public-upgrade-native-operation-invalid');
    if ((guided || args[0] === '--operation') && ['plan', 'apply', 'backup'].includes(requested)) {
      command.push('--mount', 'type=bind,src=' + storage.MOUNT + ',dst=' + storage.MOUNT);
    }
    for (const host of ['gitlab', 'registry', 'sync', 'wizard']) command.push('--add-host', host + '.candidate.test:127.0.0.1');
    const operation = guided ? 'guided-' + requested : gitlab ? 'gitlab-' + requested :
      hooks.includes(requested) && !['restore-original', 'guided-credential-ready'].includes(requested) ? 'initialize' : requested;
    const storageFailures=Object.entries(diagnostics.storageErrors).map(([code,value])=>
      ['Seed operation failed: '+code+'.','public-upgrade-native-'+operation+'-'+value]);
    const storageWrapper=([message])=>['seed-helper-command-failed','seed-helper-operation-failed','seed-operation-failed']
      .some(code=>message==='Seed operation failed: '+code+'.');
    const failureCodes = Object.fromEntries([...storageFailures.filter(row=>!storageWrapper(row)), ...[...new Set([
      ...Object.values(diagnostics.errors), ...Object.values(diagnostics.dockerOperations),
      ...Object.values(diagnostics.exceptionTypes), ...Object.values(diagnostics.planSteps), diagnostics.fallback
    ])].map(code => [diagnostics.marker + code, 'public-upgrade-native-' + operation + '-' + code]),
    ...storageFailures.filter(storageWrapper)]);
    try {
      const entry = this.layoutHandoff?.checkoutHydrated
        ? this.fixture + '/source/apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry.js'
        : this.fixture + '/source/tests/e2e/public-upgrade-host.js';
      const raw = await candidate.inner([...command, candidate.spec.images.candidate.id, entry, ...args], {timeout: 1200000, failureCodes});
      return JSON.parse(raw.split('\n').at(-1));
    } catch (error) {
      if (['canceled-or-overall-timeout', 'readiness-timeout', 'candidate-overall-timeout', 'candidate-cleanup-timeout'].includes(error.message)) throw error;
      if (Object.values(failureCodes).includes(error.message)) throw error;
      const failure = Error('public-upgrade-native-' + operation + '-failed');
      if (Number.isInteger(error.exitCode)) failure.exitCode = error.exitCode;
      if (['ETIMEDOUT', 'ENOBUFS', 'ENOENT', 'EACCES'].includes(error.systemCode)) failure.systemCode = error.systemCode;
      if (error.uncertain === true) failure.uncertain = true;
      if (error.noRetry === true) failure.noRetry = true;
      throw failure;
    }
  }

  cli(operation, confirmation, directory = this.planDir) {
    const repository = this.candidate.spec.publicUpgrade.metadata.source.repository.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, '');
    return this.invoke(['--operation', operation, '--checkout', this.fixture + '/source', '--persistence-env', this.storage, '--plan-dir', directory,
      '--repository', repository, '--target', this.candidate.spec.publicUpgrade.edge.to,
      '--backup-file', require('./local-storage').MOUNT + '/public-upgrade-' + this.candidate.id + '.zip',
      ...(this.candidate.spec.publicUpgrade.edge.databaseMigration ? ['--gitlab-checkpoint', this.gitlabCheckpointDir || this.candidate.spec.restore.base + '/configuration/gitlab-upgrades/candidate-' + this.candidate.id] : []),
      '--token-file', this.fixture + '/token', '--timeout', '600', '--backup-timeout', '900',
      ...(confirmation ? ['--confirm-plan', confirmation] : [])]);
  }

  backupFile(kind) {
    return require('./local-storage').MOUNT + '/public-upgrade-' + this.candidate.id +
      (kind === 'after' ? '-after' : '') + '.zip';
  }

  guided(operation, confirmation, filename) {
    const fixture = this.candidate.spec.publicUpgrade;
    const repository = fixture.metadata.source.repository.replace(/^https:\/\/github.com\//, '').replace(/\.git$/, '');
    if (operation === 'plan') this.guidedStarted = true;
    return this.invoke(['guided', '--operation', operation, '--checkout', this.fixture + '/source',
      '--persistence-env', this.storage, '--plan-dir', this.guidedPlanDir, '--repository', repository,
      '--timeout', '600', '--backup-timeout', '900',
      ...(operation === 'plan' ? ['--target', fixture.edge.to, '--backup-file', this.backupFile('before')] : []),
      ...(filename ? ['--post-backup-file', filename] : []),
      ...(confirmation ? ['--confirm-plan', confirmation] : [])]);
  }

  async settleGuidedCredential() {
    if (!this.guidedStarted) return;
    const status = await this.guided('status');
    if (status.credential === 'unused' || status.credential === 'revoked') return;
    await this.guided('recover-credential', status.planSha256);
    required((await this.guided('status')).credential === 'revoked', 'public-upgrade-guided-credential-revocation-unverified');
  }

  securityIdentity() {
    const ids=require('./gitlab-upgrade').prepared(this.candidate).imageIds;
    return {fromImage:security.fromImage,toImage:security.toImage,fromImageId:ids[security.fromImage],toImageId:ids[security.toImage],
      runnerImage:security.runner.toImage,runnerImageId:ids[security.runner.toImage],fromRunnerImageId:ids[security.runner.fromImage],
      helperImage:security.runner.helperImage,helperImageId:ids[security.runner.helperImage],fromHelperImageId:ids[security.runner.fromHelperImage],
      runnerVersion:security.runner.toVersion,jobCaBundleSha256:security.jobCaBundleSha256};
  }

  gitlab(operation, confirmation) {
    const repository=this.candidate.spec.publicUpgrade.metadata.source.repository.replace(/^https:\/\/github.com\//,'').replace(/\.git$/,'');
    return this.invoke(['gitlab','--operation',operation,'--checkout',this.fixture+'/source','--persistence-env',this.storage,
      '--directory',this.live+'/configuration/gitlab-prerequisites/candidate-'+this.candidate.id,
      '--repository',repository,'--target',this.candidate.spec.publicUpgrade.edge.to,'--timeout','900',
      ...(confirmation?[operation==='rollback'?'--confirm-checkpoint':'--confirm-plan',confirmation]:[]),
      ...(operation==='rollback'&&this.pairedCheckpoint?['--paired-checkpoint',this.pairedCheckpoint]:[])]);
  }

  async migrate() {
    const prepared=await this.gitlab('prepare');
    required(prepared.status==='prepared' && typeof prepared.checkpointDir==='string' && prepared.checkpointDir.startsWith(this.live+'/configuration/gitlab-upgrades/'),'public-upgrade-native-GitLab-prerequisite-missing');
    this.gitlabCheckpointDir=prepared.checkpointDir;
    const plan=await this.gitlab('plan');
    required(/^[a-f0-9]{64}$/.test(plan.planSha256||''),'public-upgrade-native-plan-invalid');
    let result;
    try {result=await this.gitlab('promote',plan.planSha256);}
    catch(error) {
      this.candidate.evidence ||= {};
      this.candidate.evidence.gitlabUpgradeFailure=await this.captureGitlabFailure();
      throw error;
    }
    required(result.status==='promoted' && result.toImage===security.toImage && /^[a-f0-9]{64}$/.test(result.checkpointSha256||''),'upgrade-checkpoint-proof-invalid');
    await this.invoke(['save-migrated-public-selection']);
    await this.invoke(['candidate-pair-selectors']);
    await replaceControllerAndWait(this.candidate, this.originalBaseline, this.originalBaseline.Image,
      this.candidate.spec.images.wizard.id, this.fixture);
    return result;
  }

  async captureGitlabFailure() {
    try {
      // Read the existing owned journal before normal cleanup, without another
      // database/readiness probe or any process/lease mutation.
      const script="process.stdout.write(JSON.stringify(require('/opt/system-public-upgrade/dist/modules/gitlab-upgrade/status').upgradeChildOutcome('/state')));";
      const output=await this.candidate.inner(['exec','system_bootstrapper_1','node','-e',script],{timeout:5000,boundedTransport:true});
      return sanitizeGitlabFailure(JSON.parse(output)) || {phase:'unavailable'};
    } catch {return {phase:'unavailable'};}
  }

  async selectMigratedPublic(expected) {
    required(this.preparedMigration && this.gitlabCheckpointDir,'public-upgrade-native-GitLab-prerequisite-missing');
    const branch=await this.candidate.api('/projects/'+expected.projectId+'/repository/branches/'+encodeURIComponent(expected.branch),this.token.token);
    required(/^[a-f0-9]{40}$/.test(branch.commit?.id||''),'public-upgrade-existing-head-required');this.baselineHead=branch.commit.id;
    await this.invoke(['restore-migrated-public-selection']);
    const previous = this.candidate.spec.publicUpgrade.metadata.images;
    await replaceControllerAndWait(this.candidate, this.originalBaseline, previous.controller.imageId,
      previous.wizard.imageId, this.fixture);
  }

  rollback(checkpoint) {return this.gitlab('rollback',checkpoint);}

  async restoreAfterRollback() {
    await this.restoreOriginal(this.originalFiles);
    await this.finish(this.originalFiles,this.originalBaseline);
    await this.candidate.wait(async()=>{const value=await recovery.syncFetch(this.candidate);return !!value.main?.data;},600000);
  }

  async offline() {
    await this.write(this.fixture + '/offline-recovery', 'previous-public-transport-disabled\n');
    const previous = this.candidate.spec.publicUpgrade.metadata.images;
    const ids = ['controller', 'wizard'].map(role => previous[role].imageId);
    for (const id of ids) await this.candidate.inner(['image', 'rm', '--force', id]);
    const inventory = await this.candidate.inner(['image', 'ls', '--all', '--quiet', '--no-trunc']);
    required(typeof inventory === 'string', 'previous-public-image-inventory-invalid');
    const rows = inventory === '' ? [] : inventory.split(/\r?\n/);
    required(rows.every(row => /^(?:sha256:)?[a-f0-9]{64}$/.test(row)), 'previous-public-image-inventory-invalid');
    const present = new Set(rows.map(row => row.startsWith('sha256:') ? row : 'sha256:' + row));
    required(ids.every(id => !present.has(id)), 'previous-public-image-not-absent-before-recovery');
  }

  async waitForRecoveryReadiness() {
    const {candidate} = this;
    const {token, root_id: userId} = this.token || {};
    required(typeof token === 'string' && token.length > 0 && token.length < 4096 && !/[\r\n\0]/.test(token) &&
      Number.isSafeInteger(userId) && userId > 0, 'public-upgrade-fixture-credential-unverified');

    let outcome;
    await candidate.wait(async () => {
      try {
        const response = await candidate.request('https://gitlab.candidate.test/api/v4/user', {
          method: 'GET', headers: {'PRIVATE-TOKEN': token},
        });
        if ([502, 503, 504].includes(response?.status)) return false;
        outcome = {response};
      } catch (error) {
        // An unrelated TLS, transport or cancellation error cannot establish readiness.
        outcome = {error};
      }
      return true;
    }, Math.min(candidate.spec.readinessMilliseconds || 600000, 600000));

    if (Object.hasOwn(outcome, 'error')) throw outcome.error;
    required(outcome.response?.status === 200, 'gitlab-api-request-failed');
    let account;
    try { account = JSON.parse(outcome.response.body); } catch { /* Reject before arming recovery. */ }
    required(account?.id === userId && account.state === 'active', 'public-upgrade-fixture-credential-unverified');
  }

  interruptRecovery() { return this.write(this.fixture + '/fail-recovery-once', 'one-shot\n'); }

  pairedRecoveryStatus() {
    const directory = this.live + '/recovery/public-upgrades/guided-' + path.basename(this.guidedPlanDir);
    return this.cli('status', undefined, directory);
  }

  async recoveryFaultObserved(guided) {
    const checkpoint = this.live + '/recovery/controller-updates/' +
      (guided ? 'guided-' + path.basename(this.guidedPlanDir) : path.basename(this.planDir));
    const script = 'try { if ((' + recoveryFaultReadback.toString() +
      ')(JSON.parse(process.argv[1]))) process.stdout.write("fired"); } catch { process.exitCode = 1; }';
    const reply = await this.candidate.inner(['run', '--rm', '--read-only', '--network', 'none', '--memory', '128m',
      '--cpus', '0.25', '--entrypoint', '/usr/local/bin/node', '--volume', this.live + ':' + this.live + ':ro',
      this.candidate.spec.images.candidate.id, '-e', script,
      JSON.stringify({fixture: this.fixture, live: this.live, checkpoint})],
    {timeout: 30000, boundedTransport: true});
    return reply === 'fired';
  }

  async restoreOriginal(files) {
    await this.write(this.live + '/configuration/.docker.env', files['.docker.env']);
    await this.invoke(['restore-original']);
  }

  async finish(_files, baseline) {
    await replaceControllerAndWait(this.candidate, baseline, baseline.Image,
      this.candidate.spec.images.wizard.id);
  }

  async revokeCredential() {
    if (!this.token && !this.credentialRequested) return;
    const name = this.verificationCredentialName();
    let revoked = false;
    if (this.token) {
      try {
        await this.candidate.api('/personal_access_tokens/self', this.token.token, 'DELETE');
        revoked = true;
      } catch {
        // A lost API reply can be reconciled by the exact fixture-owned name.
      } finally {
        this.token = undefined;
      }
    }
    if (!revoked) {
      await this.candidate.rails("rows=User.find_by_username('root').personal_access_tokens.where(name:'" +
        name + "',revoked:false);rows.find_each(&:revoke!);raise if rows.exists?;puts '{}'");
    }
    this.credentialRequested = false;
  }
}
async function verifyGuidedBackup(native, operate, applied, status, confirmation) {
  const offered = value => value.phase === 'verified' && value.upgrade === 'verified' &&
    value.credential === 'revoked' && value.postBackup?.state === 'available-on-request';
  required(offered(applied) && offered(status), 'public-upgrade-guided-backup-offer-missing');

  let refused = false;
  try { await operate('backup', confirmation, native.backupFile('before')); } catch (error) {
    if (error.message !== 'public-upgrade-native-guided-backup-guided-upgrade-backup-filenames-must-differ') throw error;
    refused = true;
  }
  required(refused && offered(await operate('status')), 'public-upgrade-guided-backup-refusal-changed-upgrade');
  const filename = native.backupFile('after');
  const completed = await operate('backup', confirmation, filename);
  const receipt = completed.postBackup;
  required(completed.upgrade === 'verified' && completed.credential === 'revoked' &&
    receipt?.state === 'verified' && receipt.file === filename && /^[a-f0-9]{32}$/.test(receipt.operation) &&
    digest(receipt.receiptSha256), 'public-upgrade-guided-backup-unverified');
  const restored = await operate('status');
  required(restored.upgrade === 'verified' && JSON.stringify(restored.postBackup) === JSON.stringify(receipt),
    'public-upgrade-guided-backup-status-not-durable');
}

function recoveryFaultReadback({fixture, live, checkpoint}) {
  const fs = require('node:fs'), path = require('node:path');
  if (fs.lstatSync(path.join(fixture, 'fail-recovery-once'), {throwIfNoEntry: false})) return false;
  const read = filename => {
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 ||
        stat.uid !== process.getuid() || stat.size < 1 || stat.size > 65536) return;
      const bytes = Buffer.alloc(stat.size + 1);
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (length === stat.size) return JSON.parse(bytes.subarray(0, length).toString('utf8'));
    } finally { fs.closeSync(fd); }
  };
  const lock = path.join(live, 'configuration/.gitlab-upgrade-lock');
  if (!fs.lstatSync(lock).isDirectory() || !fs.lstatSync(checkpoint).isDirectory()) return false;
  const owner = read(path.join(lock, 'controller-owner.json'));
  const child = read(path.join(lock, 'host-child.json'));
  const state = read(path.join(checkpoint, 'operation.json'));
  const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  return owner?.format === 'system-controller-operation-v1' && /^[a-f0-9]{32}$/.test(owner.operation) &&
    owner.bootId === boot && child?.format === 'system-host-child-v1' && child.bootId === boot &&
    child.operation === owner.operation && child.phase === 'completed' && child.exitCode === 88 &&
    state?.format === 'system-public-controller-update-v1' && state.leaseOperation === owner.operation;
}

async function interruptedRecovery(native, operate, confirmation, guided) {
  await native.interruptRecovery();
  const recover = guided ? 'recover-paired' : 'recover';
  let initial;
  try { await operate(recover, confirmation); } catch (error) { initial = error; }
  required(initial, 'public-upgrade-interrupted-recovery-not-refused');
  const expected = 'public-upgrade-native-' + (guided ? 'guided-' : '') + recover + '-' +
    diagnostics.dockerOperations['compose-up'];
  if (initial.message !== expected || initial.exitCode !== 1 || initial.systemCode || initial.signal ||
    initial.uncertain === true || initial.noRetry === true) throw initial;
  // A confirmed Compose failure can be unrelated. Only the consumed owned
  // hook and settled guardian exit identify the deliberate interruption.
  let fired = false;
  try { fired = await native.recoveryFaultObserved(guided); } catch { /* Keep the first failure. */ }
  if (fired !== true) throw initial;

  const status = await operate('status');
  if (guided) required(status?.phase === 'paired-recovery-started', 'public-upgrade-interrupted-recovery-not-journaled');
  const nativeStatus = guided ? await native.pairedRecoveryStatus() : status;
  required(nativeStatus?.controller === 'rollback-started', 'public-upgrade-interrupted-recovery-native-status-incomplete');
  return operate(recover, confirmation);
}

async function run(candidate, expected, dependencies = {}) {
  const fixture = candidate.spec.publicUpgrade;
  required(fixture && fixture.edge.to === fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim() &&
    fixture.metadata.version === fixture.edge.from, 'prepared-public-upgrade-required');
  const read = dependencies.configuration || configuration;
  let currentExpected = expected;
  let verificationAuth;
  const verify = dependencies.verify || (async (web, selectedImages = {}) => {
    await waitForServices(candidate, 600000, selectedImages, web);
    await candidate.wait(async () => { const value = await recovery.syncFetch(candidate); return !!value.main?.data; }, 600000);
    // This includes the exact existing registry tag/digest. Reuse the native
    // registry job immediately before this stage; do not create more commits
    // or jobs while checking a frozen data sample.
    await recovery.verifyServiceIdentity(candidate, currentExpected, verificationAuth);
    await candidate.inner(['exec', 'runner_docker_1', 'gitlab-runner', 'verify']);
  });
  await candidate.stage(fixture.edge.requiredStage, async () => {
    const files = await read(candidate), before = preserved(files);
    const native = dependencies.native || candidate.publicUpgradeNative || new NativeCLI(candidate), storage = dependencies.storage || require('./local-storage');
    const guided = guidedFixtureEdge(fixture.edge);
    let evidence, failure;
    const routedObservations = [];
    try {
      await native.createCredential();
      verificationAuth = native.token;
      const sample = dependencies.dataSample || (() => require('./public-upgrade-data').sample(candidate, verificationAuth));
      let dataBefore = guided ? undefined : await sample();
      const baseline = dependencies.baseline || JSON.parse(await candidate.inner(['inspect', 'system_bootstrapper_1']))[0];
      const oldController = fixture.metadata.images.controller.imageId, oldWizard = fixture.metadata.images.wizard.imageId;
      const targetController = candidate.spec.images.candidate.id, targetWizard = candidate.spec.images.wizard.id;
      const routedBuild = require('./routed-build-metadata');
      const routed = dependencies.routedMetadata || routedBuild;
      const readPair = dependencies.imageIds || (() => routedBuild.selectedPair(candidate));
      const observe = async (phase, controllerImageId, wizardImageId) => {
        if (guided) {
          const historical = wizardImageId === oldWizard;
          const metadata = historical
            ? await routed.verifyPredecessorRoutes(candidate)
            : await routed.verifyRoutedBuild(candidate);
          routedObservations.push({ phase, sourceRevision: historical ? fixture.metadata.source.revision : candidate.spec.sourceRevision,
            controllerImageId, wizardImageId, ...metadata });
        }
      };
      await storage.attach(candidate);
      if(native.preparedMigration) await native.selectMigratedPublic(expected);
      else await native.initialize(baseline, expected);
      verificationAuth = native.token;
      if (guided) dataBefore = await sample();
      currentExpected = {...expected, head: native.baselineHead || expected.head};
      const check = async (phase, controller, wizard, web) => {
        await verify(web, web ? {system_bootstrapper_1: controller, system_wizard_1: wizard} : undefined);
        required(JSON.stringify(await sample()) === JSON.stringify(dataBefore), 'public-upgrade-data-sample-changed');
        required(preserved(await read(candidate)) === before, 'public-upgrade-configuration-changed');
        const actual = await readPair();
        required(actual.length === 2 && actual[0] === controller && actual[1] === wizard, 'public-upgrade-selected-images-differ');
        await observe(phase, ...actual);
      };
      await check('predecessor', oldController, oldWizard);
      const operate = guided ? native.guided.bind(native) : native.cli.bind(native);
      const plan = await operate('plan');
      const confirmation = plan.confirmPlanSha256;
      required(digest(confirmation) && (guided ?
        plan.edge?.from === fixture.edge.from && plan.edge?.to === fixture.edge.to &&
          plan.edge.kind === fixture.edge.kind && plan.edge.databaseMigration === false &&
          digest(plan.initialPairedPlanSha256) :
        plan.installedVersion === fixture.edge.from && plan.targetVersion === fixture.edge.to),
      'public-upgrade-native-plan-invalid');
      if (fixture.edge.databaseMigration) required(plan.gitlabPrerequisite?.fromVersion === '19.5.3' && plan.gitlabPrerequisite?.toVersion === '19.6.1' && digest(plan.gitlabPrerequisite?.checkpointSha256), 'public-upgrade-native-GitLab-prerequisite-missing');
      let refused = false;
      try { await operate('apply', '0'.repeat(64)); } catch (error) {
        if (guided && error.message !== 'public-upgrade-native-guided-apply-guided-upgrade-approved-plan-mismatch') throw error;
        refused = true;
      }
      required(refused, 'public-upgrade-unconfirmed-plan-not-refused');
      const applied = await operate('apply', confirmation);
      required(guided ? applied.phase === 'verified' && applied.upgrade === 'verified' && applied.credential === 'revoked' :
        applied.phase === 'completed' && applied.dataSampleVerified === true, 'public-upgrade-native-apply-incomplete');
      await check('successor', targetController, targetWizard);
      const status = await operate('status');
      if (guided) await verifyGuidedBackup(native, operate, applied, status, confirmation);
      else required(status.operation.phase === 'completed', 'public-upgrade-native-status-incomplete');
      await storage.detach(candidate);
      await native.offline();
      // Post-upgrade Harvest settles the container start before GitLab's API is ready.
      if (guided) await native.waitForRecoveryReadiness();
      const restored = await interruptedRecovery(native, operate, confirmation, guided);
      required(guided ? restored.phase === 'paired-rolled-back' && restored.credential === 'revoked' :
        restored.operation.phase === 'rolled-back' && restored.operation.recoveryImageSelectors === true &&
          restored.controller === 'rolled-back', 'public-upgrade-native-recovery-incomplete');
      await check('paired-rollback', oldController, oldWizard);
      const recovered = await read(candidate);
      required(['BOOTSTRAPPER_IMAGE', 'WIZARD_IMAGE'].every(key =>
        new RegExp('^export ' + key + "='system-bootstrapper-recovery:[a-f0-9]{64}'$", 'm').test(recovered['.docker.env'])),
      'public-upgrade-recovery-selectors-not-persistent');
      // A separate process restart must re-source the durable recovery aliases.
      const restartedWeb = await webReconciliation(candidate, {
        system_bootstrapper_1: oldController, system_wizard_1: oldWizard
      });
      await candidate.inner(['restart', 'system_bootstrapper_1']);
      await check('restarted', oldController, oldWizard, restartedWeb);
      const recoveredStatus = await operate('status');
      required((guided ? recoveredStatus.phase === 'paired-rolled-back' :
        recoveredStatus.operation.phase === 'rolled-back'), 'public-upgrade-recovery-status-not-durable');
      if (native.preparedMigration) {
        native.pairedCheckpoint = native.live + '/recovery/controller-updates/' + path.basename(native.planDir);
      } else {
        await native.restoreOriginal(files);
        // Start the normal controller after detaching the backup filesystem.
        await native.finish(files, baseline);
        await verify();
        if (guided) {
          const actual = await readPair();
          required(actual.length === 2 && actual[0] === targetController && actual[1] === targetWizard,
            'public-upgrade-selected-images-differ');
          await observe('recovered', ...actual);
        }
        required(JSON.stringify(await read(candidate)) === JSON.stringify(files), 'public-upgrade-original-configuration-not-restored');
      }
      if (guided) {
        const key = require('./prebuilt-layout').layoutEvidenceKey(fixture.metadata);
        required(native.layoutHandoff?.checkoutHydrated === true && native.layoutHandoff?.freshSelectionVerified === true &&
          native.layoutHandoff?.[key] === true, 'prebuilt-layout-handoff-failed');
      }
      evidence = {fromVersion: fixture.edge.from, toVersion: fixture.edge.to,
        fromSourceRevision: fixture.metadata.source.revision, fromControllerImageId: oldController, fromWizardImageId: oldWizard,
        configurationPreserved: true, dataPreserved: true, runnerRegistryVerified: true, rollbackVerified: true,
        ...(guided && fixture.metadata.source.sourceLayout === 'system-monorepo-v2' ? {
          fromCandidateJobId: fixture.metadata.acceptance.candidateJobId,
          fromImageCreatedAt: fixture.buildMetadata.wizard.createdAt,
        } : {}),
        ...(guided ? {guidedPlanVerified: true, guidedCredentialRevoked: true,
          guidedPostBackupVerified: true, guidedPostBackupFailureSeparated: true} : {}),
        ...(fixture.edge.databaseMigration ? {gitlabPrerequisiteVerified:true,gitlabCheckpointSha256:plan.gitlabPrerequisite.checkpointSha256,gitlabFromVersion:plan.gitlabPrerequisite.fromVersion,gitlabToVersion:plan.gitlabPrerequisite.toVersion} : {})};
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      // Keep the independent credential only for the legacy combined GitLab rollback.
      try {
        try {
          if (guided) await native.settleGuidedCredential();
        } finally {
          if (!native.preparedMigration) await native.revokeCredential();
        }
      } catch (error) {
        if (!failure) throw error;
      }
    }
    candidate.evidence.publicUpgrade = evidence;
    if (guided) {
      candidate.evidence.prebuiltLayout = native.layoutHandoff;
      candidate.evidence.routedMetadata = require('./routed-build-metadata').receipt(candidate, routedObservations);
    }
  });
}
async function prepareGitlabMigration(candidate,expected) {
  const native=new NativeCLI(candidate);
  native.originalFiles=await configuration(candidate);
  native.originalBaseline=JSON.parse(await candidate.inner(['inspect','system_bootstrapper_1']))[0];
  try {
    await native.initialize(native.originalBaseline,expected,true);
  } catch (error) {
    try { await native.revokeCredential(); } catch { /* the owned candidate is torn down by its caller */ }
    throw error;
  }
  native.preparedMigration=true;
  candidate.publicUpgradeNative=native;
  return native;
}
module.exports = {sanitizeGitlabFailure, prepareGitlabMigration, publishedSource, download, prepare, archiveConfigDigest, prepareSource, readConfiguration, configuration, preserved, replaceController, replaceControllerAndWait, webReconciliation, controllerFixture, waitForServices, NativeCLI, recoveryFaultReadback, interruptedRecovery, run};
