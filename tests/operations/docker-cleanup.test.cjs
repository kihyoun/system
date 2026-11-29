'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cleanupAuthority } = require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const { DockerCleanupBackend } = require('../../apps/bootstrapper/dist/modules/cleanup/dockerCleanup');
const { createRunnerCacheEligibility } = require('../../apps/bootstrapper/dist/modules/cleanup/dockerRunnerCache');

const env = { CI_SERVER_URL: 'https://gitlab.example.test' };
const projectId = '19';
const jobId = '53';
const created = '2024-05-01T00:00:00.000Z';
const imageId = 'sha256:' + 'a'.repeat(64);
const fullContainerId = 'b'.repeat(64);
const networkId = 'c'.repeat(64);
const opaqueRunId = 'd'.repeat(24);
const candidateName = 'system-candidate-' + opaqueRunId;
const jobContainerName = 'system-tests-' + projectId + '-' + jobId;
const jobImageName = 'system-component-tests:ci-' + projectId + '-' + jobId;
const cacheName = 'runner-' + '9'.repeat(32) + '-cache-3c3f060a0374fc8bc39395164f415a70';
const ctx = { env, projectId, root: process.cwd(), phase: 'pre', retentionHours: 24, now: Date.now() };
const jobLabels = {
  'org.system-bootstrapper.cleanup-authority': cleanupAuthority(env),
  'org.system-bootstrapper.test-job': jobId,
  'org.system-bootstrapper.test-project': projectId,
  'org.system-bootstrapper.test-kind': 'isolated',
};
const candidateLabels = {
  ...jobLabels,
  'org.system-bootstrapper.test-kind': 'platform-daemon',
  'com.system-bootstrapper.test-run': opaqueRunId,
};
const runnerPrefix = 'com.gitlab.gitlab-runner.';
const managerId = 's_123456abcdef';
const jobUrl = env.CI_SERVER_URL + '/space/system/-/jobs/' + jobId;
const cacheLabels = Object.fromEntries(Object.entries({
  'project.id': projectId,
  'job.id': jobId,
  'job.url': jobUrl,
  'runner.system_id': managerId,
  'runner.id': 'secret-runner-prefix',
  'managed': 'true',
  'type': 'cache',
  'destination': '/cache',
  'protected': 'false',
  'reusable': 'true',
}).map(([key, value]) => [runnerPrefix + key, value]));

function container(overrides = {}) {
  return {
    id: fullContainerId, name: '/' + jobContainerName, created, labels: jobLabels, image: imageId,
    imageReference: imageId, configuredMounts: null,
    status: 'exited', running: false, paused: false, restarting: false, mounts: [], networks: {},
    networkMode: 'none', pidMode: '', ipcMode: 'private', volumesFrom: null, links: null, ports: {},
    privileged: false, restartPolicy: '', ...overrides,
  };
}

function image(overrides = {}) {
  return { id: imageId, created, labels: jobLabels, tags: [jobImageName], digests: [], size: 123, ...overrides };
}

function volume(name = candidateName, labels = candidateLabels, overrides = {}) {
  return {
    name, created, labels, driver: 'local', scope: 'local',
    mountpoint: '/var/lib/docker/volumes/' + name + '/_data', options: null, ...overrides,
  };
}

function network(overrides = {}) {
  return {
    id: networkId, name: candidateName, created, labels: candidateLabels, endpoints: {},
    driver: 'bridge', scope: 'local', ingress: false, attachable: false, ...overrides,
  };
}

function fixture(initial = {}, hook, eligible) {
  const resources = { container: [], image: [], network: [], volume: [], ...initial };
  const calls = [];
  const process = {
    async run(binary, args, options) {
      assert.equal(binary, 'docker');
      assert.ok(options.timeout > 0 && options.maxBuffer > 0);
      assert.ok(!args.includes('--force'));
      assert.ok(!args.includes('prune'));
      calls.push(args);
      const [kind, action, ...rest] = args;
      const intercepted = hook?.(args, resources);
      if (intercepted !== undefined) return intercepted;
      if (action === 'ls') {
        return resources[kind].flatMap((item) => {
          if (kind === 'volume') return item.name;
          if (kind === 'image') return item.tags.map((tag) => item.id + '\t' + tag);
          if (kind === 'network') return item.id + '\t' + item.name;
          return item.id;
        }).join('\n');
      }
      if (action === 'inspect') {
        assert.equal(rest[0], '--format');
        return rest.slice(2).map((selector) => {
          const item = resources[kind].find((resource) => (resource.id || resource.name) === selector);
          assert.ok(item, 'Exact inspect selector expected');
          return JSON.stringify(item);
        }).join('\n');
      }
      const selector = rest.at(-1);
      const item = resources[kind].find((resource) => (resource.id || resource.name) === selector);
      assert.ok(item, 'Exact destructive selector expected');
      if (action === 'stop') {
        item.running = false;
        item.status = 'exited';
        return item.id;
      }
      assert.equal(action, 'rm');
      resources[kind] = resources[kind].filter((resource) => resource !== item);
      return selector;
    },
  };
  return { resources, calls, backend: new DockerCleanupBackend(process, eligible) };
}

test('candidate resources are recognized by exact CI instance, name and matching ownership', async () => {
  const unrelated = container({id: 'f'.repeat(64), name: '/production', privileged: true});
  const foreign = container({id: '7'.repeat(64), name: '/system-tests-19-77', labels: jobLabels});
  const priorRecipe = container({
    id: '8'.repeat(64), name: '/system-codeql-19-88',
    labels: { 'org.system-bootstrapper.codeql-job': '19:88' },
  });
  const wrongInstance = container({
    id: '6'.repeat(64), name: '/system-documentation-19-66',
    labels: {
      'org.system-bootstrapper.documentation-job': '19:66',
      'org.system-bootstrapper.cleanup-authority': cleanupAuthority({CI_SERVER_URL: 'https://other.example.test'}),
    },
  });
  const production = volume(candidateName, {...candidateLabels, 'com.docker.compose.project': 'production'});
  const {backend, calls} = fixture({
    container: [container(), unrelated, foreign, priorRecipe, wrongInstance], volume: [production],
    network: [network()],
  });
  const inventory = await backend.inventory(ctx);
  const jobs = Object.fromEntries(inventory.map((item) => [item.name + ':' + item.scope, item]));
  assert.equal(jobs[jobContainerName + ':containers'].protectedReason, undefined);
  assert.equal(jobs['system-tests-19-77:containers'].protectedReason, 'docker-ownership-unverified');
  assert.equal(jobs['system-codeql-19-88:containers'].protectedReason, 'docker-ownership-unverified');
  assert.equal(jobs['system-documentation-19-66:containers'].protectedReason, 'docker-ownership-unverified');
  assert.equal(jobs[candidateName + ':volumes'].protectedReason, 'docker-protected-labels');
  assert.equal(jobs[candidateName + ':networks'].protectedReason, undefined);
  assert.equal(inventory.some((item) => item.name === 'production'), false);
  assert.equal(calls.some((args) => args[1] === 'rm'), false);
  await assert.rejects(backend.remove(jobs[candidateName + ':volumes'], ctx), /ineligible/);
});

test('removing a stopped container unlocks only its unshared image', async () => {
  const {backend, calls} = fixture({container: [container()], image: [image()]});
  const [blocked] = await backend.inventory(ctx, ['images']);
  assert.equal(blocked.protectedReason, 'docker-image-in-use');
  const [own] = await backend.inventory(ctx, ['containers']);
  await backend.remove(own, ctx);
  const [ready] = await backend.inventory(ctx, ['images']);
  assert.equal(ready.estimatedBytes, 123);
  await backend.remove(ready, ctx);
  assert.deepEqual(calls.filter((args) => args[1] === 'rm'), [
    ['container', 'rm', fullContainerId], ['image', 'rm', '--no-prune', imageId],
  ]);
});

test('racing aliases, registry digests and replacement image IDs block removal', async () => {
  for (const update of [
    (item) => item.tags.push('production:current'),
    (item) => { item.tags = ['production:current']; },
    (item) => item.digests.push('registry.example.test/supported@' + imageId),
    (item) => { item.id = 'sha256:' + '7'.repeat(64); },
  ]) {
    const {backend, resources, calls} = fixture({image: [image()]});
    const [planned] = await backend.inventory(ctx, ['images']);
    update(resources.image[0]);
    await assert.rejects(backend.remove(planned, ctx), /resource-changed/);
    assert.equal(calls.some((args) => args[1] === 'rm'), false);
  }
});

test('volume and network teardown sees active and stopped daemon-wide dependencies', async () => {
  const data = volume();
  const production = {
    id: 'e'.repeat(64), name: '/production', mounts: [
      {Type: 'bind', Source: data.mountpoint + '/seed', Destination: '/persistent'},
    ], networkMode: networkId,
  };
  const {backend} = fixture({container: [container(production)], volume: [data], network: [network()]});
  const [blockedVolume] = await backend.inventory(ctx, ['volumes']);
  const [blockedNetwork] = await backend.inventory(ctx, ['networks']);
  assert.equal(blockedVolume.protectedReason, 'docker-volume-in-use');
  assert.equal(blockedNetwork.protectedReason, 'docker-network-in-use');
});

test('exact owned abandoned daemon stops gracefully and blocked state remains untouched', async () => {
  const daemon = container({
    name: '/' + candidateName, labels: candidateLabels, privileged: true, status: 'running', running: true,
    networkMode: networkId, networks: { [candidateName]: { NetworkID: networkId } },
    mounts: [{Type: 'volume', Name: candidateName, Source: volume().mountpoint, Destination: '/var/lib/docker'}],
  });
  const production = container({
    id: 'e'.repeat(64), name: '/production', networkMode: 'container:' + fullContainerId,
  });
  const {backend, resources, calls} = fixture({container: [daemon, production], volume: [volume()], network: [network()]});
  const [blocked] = await backend.inventory(ctx, ['containers']);
  assert.equal(blocked.protectedReason, 'docker-container-shared-dependency');
  resources.container.pop();
  const [owned] = await backend.inventory(ctx, ['containers']);
  assert.equal(owned.protectedReason, undefined);
  await backend.remove(owned, ctx);
  assert.deepEqual(calls.filter((args) => ['stop', 'rm'].includes(args[1])), [
    ['container', 'stop', '--signal', 'SIGTERM', '--timeout', '-1', fullContainerId],
    ['container', 'rm', fullContainerId],
  ]);
});

test('changed after graceful stop or native removal failure preserves the exact object', async () => {
  const stopped = fixture({container: [container({running: true, status: 'running'})]}, (args, resources) => {
    if (args[1] === 'stop') {
      resources.container[0].name = '/other-resource';
      resources.container[0].status = 'exited';
      resources.container[0].running = false;
      return '';
    }
    return undefined;
  });
  const [owned] = await stopped.backend.inventory(ctx, ['containers']);
  await assert.rejects(stopped.backend.remove(owned, ctx), /resource-changed/);
  assert.equal(stopped.calls.some((args) => args[1] === 'rm'), false);
  const inUse = fixture({volume: [volume()]}, (args) => {
    if (args[1] === 'rm') throw Error('native-volume-in-use');
    return undefined;
  });
  const [plan] = await inUse.backend.inventory(ctx, ['volumes']);
  await assert.rejects(inUse.backend.remove(plan, ctx), /native-volume-in-use/);
  assert.equal(inUse.resources.volume.length, 1);
});

test('legacy runner data is redacted and modern cache requires its exact idle generation', async () => {
  const legacy = 'runner-secret-prefix-project-19-concurrent-0-cache-' + '1'.repeat(32);
  let phase = 'paused';
  const reader = {
    async readProject(context, route) {
      assert.equal(route, '/jobs/' + jobId);
      return {
        id: Number(jobId), web_url: jobUrl, status: 'success',
        runner: {id: 74}, runner_manager: {system_id: managerId},
      };
    },
    async readRunner(context, id, route) {
      assert.equal(id, jobId);
      if (phase === 'offline') throw Error('api-offline');
      if (route === '/runners/74') return { id: 74, paused: phase === 'paused' || phase === 'busy' };
      if (route === '/runners/74/managers?per_page=100') return [{ system_id: managerId, status: 'offline' }];
      assert.ok(route.startsWith('/runners/74/jobs?system_id=' + managerId));
      return phase === 'busy' && route.includes('status=canceling') ? [{id: 78}] : [];
    },
  };
  const mock = fixture(
    {volume: [volume(cacheName, cacheLabels), volume(legacy, {})]},
    undefined, createRunnerCacheEligibility(reader),
  );
  const [modern, redacted] = await mock.backend.inventory(ctx, ['runner-cache']);
  assert.equal(modern.protectedReason, undefined);
  assert.equal(modern.jobId, jobId);
  assert.equal(redacted.protectedReason, 'docker-runner-cache-legacy');
  assert.doesNotMatch(JSON.stringify([modern, redacted]), /secret-prefix|secret-runner-prefix/);
  for (const next of ['busy', 'online', 'offline']) {
    phase = next;
    await assert.rejects(mock.backend.remove(modern, ctx), /resource-changed/);
  }
  phase = 'online';
  const retired = { ...ctx, env: { ...env, SYSTEM_CLEANUP_RETIRED_RUNNER_CACHES: '74:' + managerId + ':' + cacheName } };
  const [approved] = await mock.backend.inventory(retired, ['runner-cache']);
  assert.equal(approved.protectedReason, undefined);
  await mock.backend.remove(approved, retired);
  assert.deepEqual(mock.calls.find((args) => args[1] === 'rm'), ['volume', 'rm', cacheName]);
});

test('runner volume is rechecked after activity evidence and before deletion', async () => {
  let proofs = 0;
  const data = volume(cacheName, cacheLabels);
  const mock = fixture({volume: [data]}, undefined, async () => {
    if (++proofs === 2) {
      mock.resources.container.push(container({
        id: '5'.repeat(64), name: '/parallel-runner',
        mounts: [{Type: 'volume', Name: cacheName, Source: data.mountpoint, Destination: '/cache'}],
      }));
    }
    return true;
  });
  const [plan] = await mock.backend.inventory(ctx, ['runner-cache']);
  await assert.rejects(mock.backend.remove(plan, ctx), /resource-changed/);
  assert.equal(mock.calls.some((args) => args[1] === 'rm'), false);
});

test('malformed daemon evidence is sanitized and never becomes an empty inventory', async () => {
  const {backend, calls} = fixture({container: [container()]}, (args) =>
    args[1] === 'inspect' ? '{"secret-marker" broke' : undefined);
  await assert.rejects(backend.inventory(ctx, ['containers']), { message: 'docker-cleanup-inventory-invalid' });
  assert.equal(calls.some((args) => args[1] === 'rm'), false);
});

test('an image mount in any container and a last-moment foreign alias both refuse removal', async () => {
  const otherImage = 'sha256:' + '8'.repeat(64);
  const mounted = fixture({
    image: [image()],
    container: [container({
      image: otherImage, imageReference: otherImage, configuredMounts: [{Type: 'image', Source: jobImageName}],
    })],
  });
  const [protectedImage] = await mounted.backend.inventory(ctx, ['images']);
  assert.equal(protectedImage.protectedReason, 'docker-image-in-use');
  let inspectedContainers = 0;
  const raced = fixture({
    image: [image()],
    container: [container({image: otherImage, imageReference: otherImage})],
  }, (args, resources) => {
    if (args[0] === 'container' && args[1] === 'inspect' && ++inspectedContainers === 2) {
      resources.image[0].tags = ['foreign:current'];
    }
    return undefined;
  });
  const [owned] = await raced.backend.inventory(ctx, ['images']);
  await assert.rejects(raced.backend.remove(owned, ctx), /resource-changed/);
  assert.equal(raced.calls.some((args) => args[1] === 'rm'), false);
});

test('a same-named volume with different immutable creation facts is never removed', async () => {
  const {backend, resources, calls} = fixture({volume: [volume()]});
  const [plan] = await backend.inventory(ctx, ['volumes']);
  resources.volume[0].created = '2024-06-01T00:00:00.000Z';
  await assert.rejects(backend.remove(plan, ctx), /resource-changed/);
  assert.equal(calls.some((args) => args[1] === 'rm'), false);
});

test('candidate creation stamps only the exact CI execution and preserves its journal', async () => {
  const {Candidate} = require('../shared/disposable-candidate');
  const previous = process.env;
  const calls = [];
  const fake = {
    spec: {ciIdentity: {projectId: 19, candidateJobId: 53, pipelineId: 78}},
    cleanupKind: 'platform-seed-fixture', name: candidateName, resources: [], checkpoint() {},
    async call(args) { calls.push(args); return candidateName; },
  };
  try {
    process.env = {...env, CI_PROJECT_ID: projectId, CI_JOB_ID: jobId, CI_PIPELINE_ID: '78'};
    const args = ['volume', 'create', '--label', 'com.system-bootstrapper.test-run=' + opaqueRunId, candidateName];
    await Candidate.prototype.create.call(fake, 'volume', args);
    process.env.CI_JOB_ID = '60';
    await Candidate.prototype.create.call(fake, 'volume', args);
    assert.equal(fake.resources[0].id, candidateName);
    assert.ok(calls[0].includes('org.system-bootstrapper.cleanup-authority=' + cleanupAuthority(env)));
    assert.ok(calls[0].includes('org.system-bootstrapper.test-kind=platform-seed-fixture'));
    assert.ok(calls[0].includes('org.system-bootstrapper.test-job=' + jobId));
    assert.deepEqual(calls[1], args);
  } finally {
    process.env = previous;
  }
});

test('containerd synthetic digest permits an exact single-tag image cleanup', async () => {
  const synthetic = jobImageName.split(':')[0] + '@' + imageId;
  const {backend, calls} = fixture({image: [image({digests: [synthetic]})]});
  const [owned] = await backend.inventory(ctx, ['images']);
  assert.equal(owned.protectedReason, undefined);
  await backend.remove(owned, ctx);
  assert.deepEqual(calls.find((args) => args[1] === 'rm'), ['image', 'rm', '--no-prune', imageId]);
});

test('a disappearing container restarts the complete read-only inventory, while a stable failed lookup remains an error',async()=>{
  const transient=container({id:'e'.repeat(64),name:'/transient'});
  let changed=false;
  const f=fixture({container:[container(),transient]},(args,resources)=>{
    if(!changed&&args[0]==='container'&&args[1]==='inspect'){
      changed=true;
      resources.container.pop();
      throw Error('object disappeared during inspect');
    }
  });
  const result=await f.backend.inventory(ctx,['containers']);
  assert.deepEqual(result.map(row=>row.id),[fullContainerId]);
  assert(!f.calls.some(args=>args.includes('rm')));
  const stable=fixture({container:[container()]},args=>{
    if(args[1]==='inspect')throw Error('stable inspection failure');
  });
  await assert.rejects(stable.backend.inventory(ctx,['containers']),/stable inspection failure/);
});
