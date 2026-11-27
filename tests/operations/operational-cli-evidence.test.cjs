'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Candidate, LABEL } = require('../shared/disposable-candidate');
const observation = require('../e2e/operational-cli');
const { requireOperationalCliEvidence, readOperationalCliEvidence } =
  require('../../apps/bootstrapper/dist/modules/release/operationalCliEvidence');

const roles = ['controller', 'wizard', 'web', 'sync', 'gitlab', 'runners'];
const names = ['bootstrapper', 'wizard', 'web', 'sync', 'gitlab', 'docker_1'];
const image = digit => 'sha256:' + digit.repeat(64);
const container = digit => digit.repeat(64);
const source = { sourceRevision: 'a'.repeat(40), sourceTree: 'b'.repeat(40),
  sourceLayout: 'system-monorepo-v2', wizardSourceTree: 'c'.repeat(40) };
const ci = { projectId: 4, pipelineId: 51, candidateJobId: 52 };
const run = '2'.repeat(24), restoredRun = '3'.repeat(24), version = '2.1.0';
const socket = '/var/run/docker.sock';
const mount = (source, destination) => ({ Type: 'bind', Source: source, Destination: destination });
const instances = ['controller', 'wizard', 'web', 'sync', 'gitlab', 'runner/1'];
const startup = { time: '2026-05-01T00:00:00.123Z', severity: 'info', message: 'Sync listener is ready.' };

function fixture({ invalidRole, missingStatus, unsafeLog, replaceContainer, wrongEngine, foreignDaemon, unexpectedSync } = {}) {
  const images = { candidate: { id: image('1') }, wizard: { id: image('2') }, nginx: { id: image('3') },
    gitlab: { id: image('4') }, runner: { id: image('5') } };
  const spec = { ...source, ciIdentity: ci, fullAcceptance: true, images, gitlabUpgradeAcceptance: true,
    buildMetadata: { controller: { version } }, daemonImage: 'docker@' + image('b'),
    supportImages: { previousGitlab: { id: image('6') }, previousRunner: { id: image('7') }, helper: { id: image('8') } } };
  const inspectedImages = ['1', '2', '3', '3', '6', '7'].map(image);
  const daemon = container('a'), network = container('b'), name = 'system-candidate-' + run;
  const calls = [];
  let scans = 0;
  function inspect() {
    scans++;
    return names.flatMap((service, index) => index === 3 ? [] : [JSON.stringify({
      id: container(replaceContainer && scans === 2 && index === 5 ? '8' : String(index + 1)),
      name: index === 5 ? '/runner_docker_1' : '/system_' + service + '_1', image: inspectedImages[index],
      project: index === 5 ? 'runner' : 'system', composeService: invalidRole && index === 2 ? 'foreign' : service,
      number: '1', oneOff: 'False', running: true, outOfMemory: false, restarts: 0, health: index === 4 ? 'healthy' : null,
      run: index === 0 ? run : '', mounts: index === 0 ? [mount(socket, socket)] : index === 5 ?
        [mount(socket, socket), mount('/candidate-data/platform/runners/runner/1/config', '/etc/gitlab-runner')] : [],
    })]).join('\n');
  }
  const candidate = {
    id: run, name, daemon, spec, evidence: {}, url: 'http://candidate.invalid',
    resources: [
      { kind: 'container', id: daemon, name },
      { kind: 'network', id: network, name },
      { kind: 'volume', id: name, name },
    ],
    async call(args, options) {
      assert.deepEqual(args, ['container', 'inspect', '--format', observation.daemonFormat, daemon]);
      assert(options.boundedTransport);
      return JSON.stringify({ id: daemon, name: '/' + name, reference: spec.daemonImage, run, running: true,
        command: ['dockerd', '--host=unix://' + socket], network, ports: {},
        mounts: [{ Type: 'volume', Name: name, Destination: '/var/lib/docker' },
          ...(foreignDaemon ? [mount(socket, socket)] : [])] });
    },
    async inner(args, options) {
      assert(options.boundedTransport);
      calls.push(args);
      if (args[0] === 'container') {
        if (args[1] === 'ls') {
          assert.deepEqual(args.slice(2), ['--all', '--filter', 'name=^/system[-_]sync[-_]1$', '--format', '{{.ID}}']);
          return unexpectedSync ? '123456abcdef' : '';
        }
        assert.deepEqual(args.slice(0, 4), ['container', 'inspect', '--format', observation.serviceFormat]);
        assert.deepEqual(args.slice(4), [...names.slice(0, 5).filter(service => service !== 'sync')
          .map(service => 'system_' + service + '_1'), 'runner_docker_1']);
        return inspect();
      }
      if (args[0] === 'info') return 'private-engine-id';
      const [verb, controller, binary, ...flags] = args;
      assert.equal(verb, 'exec');
      assert.equal(controller, container('1'));
      if (binary === 'docker') {
        assert.deepEqual(flags, ['--host=unix://' + socket, 'info', '--format', '{{.ID}}']);
        return wrongEngine ? 'unexpected-engine' : 'private-engine-id';
      }
      assert.equal(binary, '/usr/local/bin/system-bootstrapper');
      if (flags[0] === '--version') return version;
      if (flags.join(' ') === 'status runners') return 'runners runner/1  running  no health check  restarts 0';
      if (flags.join(' ') === 'status --json') return JSON.stringify({ services: roles.map((service, index) => ({
        service, presence: index === 3 ? 'absent' : 'present',
        instances: index === 3 || (missingStatus && index === 5) ? [] : [{ service,
          instance: instances[index], state: 'running', health: index === 4 ? 'healthy' : null,
          restartCount: 0, exitCode: null, outOfMemory: false }],
      })) });
      if (flags.join(' ') === 'logs controller --lines 120 --json') {
        return JSON.stringify({ service: 'controller', lines: 120, omittedInstances: 0,
          instances: [{ instance: 'controller', state: 'available', suppressed: 40,
            events: [startup, ...(unsafeLog ? [{ ...startup, message: 'private-fixture-secret' }] : [])] }] });
      }
      assert.deepEqual(flags, ['logs', 'controller', '--lines', '120']);
      return 'controller  available\n' + [startup.time, startup.severity, startup.message].join('  ') + '\nSuppressed lines 40';
    },
  };
  return { candidate, calls };
}

test('operational observation checks real-profile identities and both installed CLI formats without retaining output', async () => {
  const { candidate, calls } = fixture();
  const proof = await observation.verify(candidate);
  assert.deepEqual(proof, { format: 'system-operational-cli-observation-v1', version, runId: run, ...source, ...ci,
    controllerImageId: image('1'), roles, absentRoles: ['sync'],
    statusJson: true, statusText: true, logsJson: true, logsText: true });
  assert.equal(calls.filter(args => args[2] === '/usr/local/bin/system-bootstrapper').length, 5);
  assert(!JSON.stringify(proof).includes('Sync listener'));
  assert(!observation.selected({ ...candidate.spec, restore: {} }));
  assert(!observation.selected({ ...candidate.spec, buildMetadata: { controller: { version: '2.0.1' } } }));
  assert(!observation.selected({ ...candidate.spec, fullAcceptance: false }));
});

test('operational observation refuses other daemons, foreign roles, unstable IDs, and incomplete or private output', async () => {
  for (const [option, reason] of [
    ['foreignDaemon', /private-daemon-unverified/], ['wrongEngine', /private-daemon-unverified/],
    ['invalidRole', /service-identity-unverified/], ['replaceContainer', /service-identity-unverified/],
    ['unexpectedSync', /service-identity-unverified/],
    ['missingStatus', /status-invalid/], ['unsafeLog', /logs-invalid/],
  ]) {
    const { candidate, calls } = fixture({ [option]: true });
    await assert.rejects(observation.verify(candidate), reason);
    if (['foreignDaemon', 'wrongEngine', 'invalidRole', 'unexpectedSync'].includes(option)) {
      assert.equal(calls.filter(args => args[2] === '/usr/local/bin/system-bootstrapper').length, 0, option);
    }
  }
});

test('the original full candidate runs operational observation immediately after GitLab and runner readiness', async () => {
  const { candidate } = fixture();
  const commands = [];
  const stages = [];
  const originalInner = candidate.inner;
  candidate.inner = async (args, options) => {
    if (args[1] === 'system_gitlab_1' || args[1] === 'runner_docker_1') { commands.push(args); return ''; }
    return originalInner(args, options);
  };
  candidate.request = async () => ({ status: 200 });
  candidate.wait = async check => assert(await check());
  const stop = Error('fixture ends before the next stage');
  candidate.stage = async (name, action) => {
    if (name === 'runner-registration-idempotent') throw stop;
    stages.push(name);
    await action();
  };
  await assert.rejects(Candidate.prototype.platform.call(candidate), error => error === stop);
  assert.deepEqual(commands.map(args => args[2]), ['curl', 'gitlab-runner']);
  assert.deepEqual(stages, ['gitlab-and-runner-ready', observation.stage]);
  assert.deepEqual(candidate.evidence.operationalCliObservation.roles, roles);
});

test('known release requires one ordered passed original observation with same-source, job and Controller evidence', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'operational-cli-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'test-results/e2e', run);
  fs.mkdirSync(directory, { recursive: true });
  const evidence = await observation.verify(fixture().candidate);
  const original = { runId: run, ...source, ciIdentity: ci, fullAcceptance: true, images: { candidate: image('1') },
    results: [{ name: 'gitlab-and-runner-ready', status: 'passed' }, { name: observation.stage, status: 'passed' }],
    evidence: { gitlabUpgrade: {}, operationalCliObservation: evidence, recovery: { runId: restoredRun } } };
  const restored = { ...original, runId: restoredRun, results: [], evidence: {}, guidedPreviewReceipt: original };
  const verify = (first = original, final = restored, release = version) => {
    fs.writeFileSync(path.join(directory, 'results.json'), JSON.stringify(first));
    requireOperationalCliEvidence(root, source, ci, final, release);
  };
  verify();
  for (const patch of [{ results: [] }, { results: original.results.slice(1) },
    { results: [original.results[1], original.results[0]] },
    { results: [original.results[0], original.results[1], original.results[1]] },
    { results: [original.results[0], { name: observation.stage, status: 'failed' }] },
    { evidence: { gitlabUpgrade: {}, recovery: { runId: restoredRun } } },
    { ciIdentity: { ...ci, candidateJobId: 53 } }]) {
    assert.throws(() => verify({ ...original, ...patch }), /original candidate/);
  }
  for (const [key, value] of Object.entries({ runId: restoredRun, version: '2.0.1', sourceRevision: 'd'.repeat(40),
    sourceTree: 'd'.repeat(40), wizardSourceTree: 'd'.repeat(40), candidateJobId: 53, roles: roles.slice(1),
    controllerImageId: image('9'), absentRoles: [], logsText: false, statusJson: false })) {
    assert.throws(() => verify({ ...original, evidence: { ...original.evidence,
      operationalCliObservation: { ...evidence, [key]: value } } }), /original candidate/, key);
  }
  assert.throws(() => verify({ ...original, results: [original.results[0]] },
    { ...restored, results: original.results, evidence: original.evidence }), /original candidate/);
  assert.throws(() => verify(original, { ...restored, images: { candidate: image('9') } }), /original candidate/);
  verify({ ...original, results: [], evidence: {} }, restored, '2.0.1');
  assert.deepEqual(readOperationalCliEvidence({ ...evidence, rawLogs: 'private-fixture-secret' }), evidence);
});
