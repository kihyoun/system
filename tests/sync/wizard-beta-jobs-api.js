'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {mergeRequestEvidence, routes} = require('../shared/system-beta-evidence-fixture');
const base = '../../apps/bootstrapper/dist';
const {createSyncApplication} = require(base + '/api/bootstrap');
const {GitlabNativeApiService} = require(base + '/modules/gitlab-provision/nativeApi.service');
const {GitlabNativeContextService} = require(base + '/modules/gitlab-provision/nativeContext.service');
const {GitlabCredentialService} = require(base + '/modules/gitlab-provision/credential.service');
const {CanonicalSession} = require(base + '/modules/project-lifecycle/canonicalSession');
const {MergeRequestBetaRuntime} = require(base + '/modules/project-lifecycle/mergeRequestBetaRuntime');
const {verifySystemEvidence} = require(base + '/modules/project-lifecycle/systemEvidence');
const {textLogo} = require(base + '/common/configurationSignature').default;

const deployToken = 'ci-job-fixture-deploy';
const stopToken = 'ci-job-fixture-stop';
const otherToken = 'ci-job-fixture-other';
const controllerToken = 'controller-fixture-token';
const privateMessage = 'must-not-leak-registry-output';
const running = {state: 'running'};
const registry = 'registry.example.test';
const ref = 'refs/merge-requests/2/head';

function card(source, name, id) {
  const {input, baseline} = source;
  return {
    ...baseline[routes.job], id, name, ref, stage: 'deploy', tag: false,
    pipeline: {...baseline[routes.pipeline], project_id: input.binding.projectId},
  };
}

function fixture() {
  const source = mergeRequestEvidence();
  const {input, baseline} = source;
  const stop = card(source, 'stop:wizard-beta', 91);
  const foreign = card(source, 'deploy:wizard-beta', 92);
  foreign.pipeline.project_id = input.repository.id;
  const tokens = new Map([
    [deployToken, card(source, 'deploy:wizard-beta', 90)],
    [stopToken, stop],
    [otherToken, card(source, 'deploy:wizard-beta', 93)],
    ['ci-job-fixture-foreign', foreign],
  ]);
  baseline['projects/4/jobs/91'] = stop;
  baseline['projects/4/jobs/93'] = tokens.get(otherToken);
  const calls = [];
  const authority = {
    checkout: path.resolve(__dirname, '../..'),
    containerId: '4'.repeat(64),
  };
  const options = {manual: true, pausePull: undefined};
  const credentials = async () => ({context: authority, credential: {token: controllerToken}});
  const nativeChild = {
    async run(binary, args, request) {
      assert.equal(binary, 'docker');
      assert.equal(args[3], authority.containerId);
      assert(!args.some(value => [deployToken, stopToken, controllerToken].includes(value)));
      const url = new URL(args.at(-1));
      assert.equal(url.origin, 'http://127.0.0.1');
      const configuration = request.input.split('\n').filter(Boolean);
      const [kind, token] = JSON.parse(configuration[0].slice('header = '.length)).split(': ');
      const route = url.pathname + url.search;
      calls.push({kind, route});
      const reply = (status, value) => JSON.stringify(value) + '\nBOOTSTRAPPER_HTTP_STATUS:' + status;
      if (route === '/api/v4/job') {
        assert.equal(kind, 'JOB-TOKEN');
        return tokens.has(token) ? reply(200, tokens.get(token)) : reply(401, {message: privateMessage});
      }
      assert.equal(kind, 'PRIVATE-TOKEN');
      assert.equal(token, controllerToken);
      if (route === '/api/graphql') {
        const {variables} = JSON.parse(JSON.parse(configuration[2].slice('data-binary = '.length)));
        assert.equal(variables.path, input.binding.projectPath);
        assert.match(variables.id, /^gid:\/\/gitlab\/Ci::Build\/(90|91|93)$/);
        return reply(200, {data: {project: {job: {id: variables.id, manualJob: options.manual}}}});
      }
      const value = baseline[route.slice('/api/v4/'.length)];
      return value === undefined ? reply(404, {message: privateMessage}) : reply(200, value);
    },
  };
  return {source, nativeChild, calls, authority, credentials, options};
}

function runtimeFixture(state, directory) {
  const {source: {input, reader}, options} = state;
  const canonical = new CanonicalSession({configDirectory: directory, lookup: async () => [{address: '192.0.2.1'}]});
  const beta = input.environments.settings.beta;
  beta.ssl = '/ssl/beta/fullchain.pem';
  beta.sslKey = '/ssl/beta/privkey.pem';
  input.environments.settings.review = {enabled: false};
  const receipt = {
    defaultProject: true, template: 'wizard', state: 'complete',
    operation: 'a'.repeat(48), namespaceId: input.repository.namespaceId,
    repository: {...input.repository, ciPath: '.system-bootstrapper/ci.yml', systemProject: true},
    wizardWorkflow: {environments: input.environments},
  };
  fs.mkdirSync(path.dirname(canonical.file), {recursive: true});
  fs.writeFileSync(canonical.file, textLogo + '\n# BOOTSTRAPPER_PROJECT=' + Buffer.from(JSON.stringify(receipt)).toString('base64') + '\n');
  const mainFile = path.join(directory, '.docker.env');
  const writeMain = host => fs.writeFileSync(mainFile, textLogo + '\n' +
    'WIZARD_HOST="wizard.example.test"\nGITLAB_HOST="gitlab.example.test"\n' +
    'GITLAB_REGISTRY_HOST="' + host + '"\nGITLAB_REGISTRY_URL="https://' + host +
    '"\nGITLAB_REGISTRY_DOMAIN_MODE="2"\n');
  writeMain(registry);

  const dockerCalls = [];
  const containers = new Map([['system_bootstrapper_1', {
    image: input.environments.helperImage, running: true,
    labels: {'com.docker.compose.project': 'system', 'com.docker.compose.service': 'bootstrapper'},
  }]]);
  const networks = new Map();
  const labels = args => Object.fromEntries(args.flatMap((arg, index) => arg === '--label' ? [args[index + 1].split('=')] : []));
  const prototype = MergeRequestBetaRuntime.prototype;
  const command = prototype.command, readiness = prototype.readiness;
  prototype.readiness = async function () {
    // TLS/filesystem CA behavior is covered by the native guided platform acceptance.
    await this.canonical('dns');
  };
  prototype.command = async function (args, stdin = '') {
    this.root = path.join(directory, 'routes');
    dockerCalls.push(args);
    if (args[0] === 'exec' && args[2] === 'system_bootstrapper_1') {
      const data = JSON.parse(stdin);
      const result = 'action' in data
        ? await canonical.run(data.action, data.payload)
        : await verifySystemEvidence(reader, data.input, 'beta');
      return JSON.stringify(result);
    }
    if (args[0] === '--config' && args[2] === 'login') {
      assert.deepEqual(args.slice(2), ['login', '--username', 'gitlab-ci-token', '--password-stdin', registry]);
      assert.equal(stdin, deployToken);
      assert(fs.statSync(args[1]).isDirectory());
      await options.pausePull?.promise;
      return '';
    }
    if (args[0] === '--config' && args[2] === 'pull') {
      assert.equal(args[3], input.binding.wizardImageRef);
      assert.equal(stdin, '');
      return '';
    }
    assert.equal(stdin, '');
    if (args[0] === 'image' && args[1] === 'inspect') {
      assert.equal(args.at(-1), input.binding.wizardImageRef);
      return JSON.stringify([{
        Id: input.binding.wizardImageId,
        Config: {Labels: {
          'org.opencontainers.image.revision': input.binding.sourceCommit,
          'org.system-bootstrapper.source-revision': input.binding.sourceCommit,
          'org.system-bootstrapper.test-job': String(input.binding.candidateJobId),
        }},
      }]);
    }
    if (args[1] === 'ls') {
      const name = args[args.indexOf('--filter') + 1].replace(/^name=\^\/?|\$$/g, '');
      return (args[0] === 'container' ? containers : networks).has(name) ? name : '';
    }
    if (args[1] === 'inspect') {
      const value = (args[0] === 'container' ? containers : networks).get(args.at(-1));
      assert(value);
      return JSON.stringify(value);
    }
    if (args[0] === 'network' && args[1] === 'create') {
      networks.set(args.at(-1), {labels: labels(args), containers: {}});
      return '';
    }
    if (args[0] === 'run') {
      assert.equal(args.at(-1), input.binding.wizardImageRef);
      assert(!args.includes('--mount') && !args.includes('--privileged'));
      const name = args[args.indexOf('--name') + 1], network = args[args.indexOf('--network') + 1];
      containers.set(name, {labels: labels(args), networks: {[network]: {IPAddress: '172.28.0.2'}}, running: true});
      networks.get(network).containers[name] = {};
      return name;
    }
    if (args[0] === 'exec' && (args[2] === 'nginx' || args[2] === 'wget')) {
      return '';
    }
    if (args[0] === 'rm') {
      assert(containers.delete(args[2]));
      for (const network of networks.values()) delete network.containers[args[2]];
      return '';
    }
    if (args[0] === 'network' && args[1] === 'rm') {
      assert(networks.delete(args[2]));
      return '';
    }
    assert.fail('Unexpected simulated Docker command: ' + args[0]);
  };
  const restore = () => {
    if (command) prototype.command = command; else delete prototype.command;
    prototype.readiness = readiness;
  };
  return {writeMain, mainFile, beta, canonical, dockerCalls, containers, networks, restore};
}

async function exercise(state, runtime, request, requestBeta) {
  const {source: {input, baseline, read}, calls, options} = state;
  assert.notEqual(input.repository.namespaceId, input.binding.namespaceId);
  const lock = path.join(path.dirname(runtime.mainFile), '.storage-operation-lock');
  const production = fs.readFileSync(runtime.mainFile);
  const result = {url: 'https://' + runtime.beta.host, mrIid: 2, sourceCommit: input.binding.sourceCommit};
  async function complete(action, token, status) {
    for (let tries = 0; tries < 100; tries++) {
      const reply = await request(action, token);
      if (reply.status !== 202) {
        assert.equal(reply.status, status, reply.text);
        return reply;
      }
      await delay(10);
    }
    assert.fail('Wizard Beta never returned a terminal operation');
  }
  assert.equal((await request('deploy', undefined, 'POST')).status, 401);
  assert.equal((await request('deploy', 'ci-job-fixture-wrong', 'POST')).status, 403);
  assert.equal((await request('deploy', 'ci-job-fixture-foreign', 'POST')).status, 403);
  assert.equal((await request('deploy', stopToken, 'POST')).status, 403);
  assert.equal((await request('deploy', deployToken, 'POST', {projectId: 7})).status, 400);
  assert.equal((await request('other', deployToken, 'POST')).status, 404);
  assert.equal((await request('deploy', deployToken)).status, 404);

  const member = baseline[routes.member];
  delete baseline[routes.member];
  assert.equal((await request('deploy', deployToken, 'POST')).status, 403);
  baseline[routes.member] = member;
  member.state = 'blocked';
  assert.equal((await request('deploy', deployToken, 'POST')).status, 403);
  member.state = 'active';
  baseline[routes.member].access_level = 30;
  assert.equal((await request('deploy', deployToken, 'POST')).status, 403);
  baseline[routes.member].access_level = 40;
  options.manual = false;
  assert.equal((await request('deploy', deployToken, 'POST')).status, 403);
  options.manual = true;
  assert.deepEqual(runtime.dockerCalls, []);
  assert(calls.some(({route}) => route === '/api/v4/projects/4/members/all/16'));
  assert(!calls.some(({route}) => route.includes('/projects/7/')));

  options.pausePull = Promise.withResolvers();
  try {
    const first = await request('deploy', deployToken, 'POST');
    assert.equal(first.status, 202);
    assert.deepEqual(JSON.parse(first.text), running);
    assert.equal(first.cache, 'no-store');
    assert(fs.existsSync(lock));
    const progress = await request('deploy', deployToken);
    assert.equal(progress.status, 202, 'The same running job can GET during its storage lease');
    assert.deepEqual(JSON.parse(progress.text), running);
    assert.equal((await request('deploy', otherToken)).status, 404, 'A different job cannot read the deployment result');
  } finally {
    options.pausePull.resolve();
  }
  assert.deepEqual(JSON.parse((await complete('deploy', deployToken, 200)).text), result);
  assert.deepEqual(JSON.parse((await request('deploy', deployToken, 'POST')).text), result, 'The same job reuses its result');
  assert(!fs.existsSync(lock));
  const active = runtime.canonical.read().receipt.wizardWorkflow.environments.deployments.beta.active;
  assert.equal(active.systemBetaBinding.wizardImageRef, input.binding.wizardImageRef);
  assert.deepEqual(fs.readFileSync(runtime.mainFile), production);
  const credentials = runtime.dockerCalls.filter(args => args[0] === '--config');
  assert.equal(credentials.length, 2);
  assert.equal(credentials[0][1], credentials[1][1]);
  assert(!fs.existsSync(credentials[0][1]), 'Only the temporary registry client can hold the job token');
  for (const {route} of calls) assert(!route.includes('/projects/7/'));

  baseline[routes.jobs] = baseline[routes.jobs].map(job => job.id === 90 ? baseline['projects/4/jobs/93'] : job);
  runtime.writeMain('foreign-registry.example.test');
  const before = runtime.dockerCalls.length;
  const evidenceBefore = read.length;
  assert.equal((await request('deploy', otherToken, 'POST')).status, 202);
  await complete('deploy', otherToken, 409);
  assert(read.slice(evidenceBefore).includes(routes.release), 'Registry mismatch check follows accepted candidate lookup');
  assert(runtime.dockerCalls.slice(before).every(args => args[0] !== '--config'), 'Refuse before transmitting credentials to a foreign registry');
  assert.equal(runtime.canonical.read().receipt.wizardWorkflow.environments.deployments.beta.active.containerName, active.containerName);
  runtime.writeMain(registry);

  baseline[routes.mergeRequest].state = 'closed';
  delete baseline[routes.release];
  read.length = 0;
  calls.length = 0;
  assert.deepEqual(await requestBeta('stop', stopToken), result);
  assert.deepEqual(JSON.parse((await request('stop', stopToken)).text), result);
  assert(!read.some(route => route.includes('/artifacts/')));
  assert(!calls.some(({route}) => route.includes('/artifacts/')));
  assert(!runtime.containers.has(active.containerName));
  assert(runtime.containers.has('system_bootstrapper_1'));
  assert(!runtime.networks.has(active.networkName));
  assert.deepEqual(fs.readFileSync(runtime.mainFile), production);
}

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-beta-jobs-api-'));
  const previousDirectory = process.env.SYSTEM_CONFIG_DIR;
  process.env.SYSTEM_CONFIG_DIR = directory;
  const state = fixture();
  const runtime = runtimeFixture(state, directory);
  let app;
  try {
    app = await createSyncApplication();
    Object.assign(app.get(GitlabNativeContextService), {resolve: async () => state.authority});
    Object.assign(app.get(GitlabCredentialService), {existing: state.credentials});
    Object.assign(app.get(GitlabNativeApiService), {child: state.nativeChild});
    await app.listen(0, '127.0.0.1');
    const address = 'http://127.0.0.1:' + app.getHttpServer().address().port;
    const {requestWizardBeta} = await import(base + '/modules/project-lifecycle/wizardBetaClient.mjs');
    const syncOrigin = 'https://sync.example.test';
    const requestBeta = (action, token) => requestWizardBeta(action, {
      CI_PIPELINE_SOURCE: 'merge_request_event', CI_MERGE_REQUEST_EVENT_TYPE: 'detached',
      CI_MERGE_REQUEST_IID: '2', CI_COMMIT_SHA: state.source.input.binding.sourceCommit,
      SYSTEM_BETA_SYNC_URL: syncOrigin, CI_JOB_TOKEN: token,
    }, (url, options) => {
      assert.equal(url.origin, syncOrigin);
      return fetch(address + url.pathname, options);
    });
    const request = async (action, token, method = 'GET', body = {}) => {
      const response = await fetch(address + '/projects/wizard/beta-jobs/' + action, {
        method,
        headers: {...(token ? {'JOB-TOKEN': token} : {}), 'Content-Type': 'application/json'},
        body: method === 'POST' ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      for (const value of [controllerToken, deployToken, stopToken, privateMessage]) {
        assert(!text.includes(value));
      }
      return {status: response.status, text, cache: response.headers.get('cache-control')};
    };
    const normalRoute = await fetch(address + '/projects/wizard/preview-setup', {headers: {'JOB-TOKEN': deployToken}});
    assert.equal(normalRoute.status, 401, 'Wizard Beta credentials are scoped to their job endpoint');
    await exercise(state, runtime, request, requestBeta);
    console.log('Wizard Beta Sync API: authenticated Play, scoped polling, explicit source, trusted pull and artifact-free Stop passed.');
  } finally {
    if (app) await app.close();
    runtime.restore();
    if (previousDirectory === undefined) delete process.env.SYSTEM_CONFIG_DIR; else process.env.SYSTEM_CONFIG_DIR = previousDirectory;
    fs.rmSync(directory, {recursive: true, force: true});
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
