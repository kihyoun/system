'use strict';

const { LABEL } = require('../shared/disposable-candidate');
const { operationalCliTransportReasons: reasons } = require('../shared/stage-diagnostics');
const { operationalCliStage, readOperationalCliEvidence } =
  require('../../apps/bootstrapper/dist/modules/release/operationalCliEvidence');
const { isGuidedPublicUpgradeEdge } = require('../../apps/bootstrapper/dist/modules/release/publicUpgradeEvidence');
const { transitions } = require('../../infrastructure/releases/upgrade-paths.json');

const guidedTargets = new Set(transitions.filter(({from,to}) => isGuidedPublicUpgradeEdge(from,to)).map(({to}) => to));

const transport = { timeout: 30000, boundedTransport: true };
const preservedTransportReasons = new Set([
  'canceled-or-overall-timeout', 'candidate-overall-timeout', 'candidate-cleanup-timeout',
]);
const systemCodes = new Set(['ETIMEDOUT', 'ENOBUFS', 'ENOENT', 'EACCES']);
const cli = '/usr/local/bin/system-bootstrapper';
const socket = '/var/run/docker.sock';
const engine = /^[a-zA-Z0-9:-]{12,80}$/;
const id = /^[a-f0-9]{64}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const daemonInvalid = 'operational-cli-private-daemon-unverified';
const identityInvalid = 'operational-cli-service-identity-unverified';
const statusInvalid = 'operational-cli-status-invalid';
const logsInvalid = 'operational-cli-logs-invalid';

const format = (fields, labels) => '{' + [
  ...Object.entries(fields).map(([key, value]) => JSON.stringify(key) + ':{{json ' + value + '}}'),
  ...Object.entries(labels).map(([key, label]) => JSON.stringify(key) +
    ':{{with index .Config "Labels"}}{{json (index . ' + JSON.stringify(label) + ')}}{{else}}null{{end}}'),
].join(',') + '}';
const serviceFormat = format({
  id: '.Id', name: '.Name', image: '.Image', running: '.State.Running',
  outOfMemory: '.State.OOMKilled', restarts: '.RestartCount', mounts: '.Mounts',
}, {
  run: LABEL, project: 'com.docker.compose.project', composeService: 'com.docker.compose.service',
  number: 'com.docker.compose.container-number', oneOff: 'com.docker.compose.oneoff',
}).slice(0, -1) + ',"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}}';
const daemonFormat = format({
  id: '.Id', name: '.Name', reference: '.Config.Image',
  running: '.State.Running', command: '.Config.Cmd', network: '.HostConfig.NetworkMode',
  ports: '.HostConfig.PortBindings', mounts: '.Mounts',
}, { run: LABEL });
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, names) => isRecord(value) && Object.keys(value).length === names.length &&
  names.every(key => Object.hasOwn(value, key));
const assert = (condition, code) => { if (!condition) throw Error(code); };
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const json = (raw, code) => {
  assert(typeof raw === 'string' && Buffer.byteLength(raw) <= 32768, code);
  try { return JSON.parse(raw); } catch { throw Error(code); }
};
const lines = (raw, code) => {
  assert(typeof raw === 'string' && raw.length > 0 && Buffer.byteLength(raw) <= 32768, code);
  return raw.split('\n');
};
const bound = (rows, destination, source) => rows?.some(row =>
  row.Type === 'bind' && row.Destination === destination && row.Source === source);

async function observeTransport(reason, action) {
  try {
    return await action();
  } catch (error) {
    if (preservedTransportReasons.has(error?.message)) {
      throw error;
    }
    const { exitCode, systemCode, noRetry } = error ?? {};
    throw Object.assign(Error(reason, { cause: error }), {
      ...(Number.isInteger(exitCode) && exitCode > 0 && exitCode <= 255 ? { exitCode } : {}),
      ...(systemCodes.has(systemCode) ? { systemCode } : {}),
      ...(noRetry === true ? { noRetry } : {}),
    });
  }
}

function selected(spec) {
  return spec.fullAcceptance === true && !spec.restore && spec.sourceLayout === 'system-monorepo-v2' &&
    guidedTargets.has(spec.buildMetadata?.controller?.version);
}

async function verifyDaemon(candidate) {
  const { daemon, name, id: run, resources, spec } = candidate;
  const ownedContainer = resources?.find(resource => resource.kind === 'container');
  const ownedNetwork = resources?.find(resource => resource.kind === 'network');
  assert(name === 'system-candidate-' + run && ownedContainer?.name === name &&
    ownedContainer.id === daemon && id.test(daemon) && ownedNetwork?.name === name &&
    id.test(ownedNetwork.id) && resources.some(resource => resource.kind === 'volume' && resource.id === name),
  daemonInvalid);
  const output = await observeTransport(reasons.daemonInspect,
    () => candidate.call(['container', 'inspect', '--format', daemonFormat, daemon], transport));
  const row = json(output, daemonInvalid);
  assert(row?.id === daemon && row.name === '/' + name && row.reference === spec.daemonImage &&
    row.run === run && row.running === true && [ownedNetwork.id, name].includes(row.network) &&
    Object.keys(row.ports || {}).length === 0 && row.command?.includes('--host=unix://' + socket) &&
    row.mounts?.some(mount => mount.Type === 'volume' && mount.Name === name && mount.Destination === '/var/lib/docker') &&
    row.mounts.every(mount => mount.Type === 'volume' &&
      ((mount.Name === name && mount.Destination === '/var/lib/docker') ||
        (mount.Name === candidate.backupOwner?.name && mount.Destination === '/seed-device'))),
  daemonInvalid);
}

function profile(spec) {
  const { candidate, wizard, nginx, gitlab, runner } = spec.images;
  const previous = spec.gitlabUpgradeAcceptance === true;
  return [
    ['controller', 'controller', 'system_bootstrapper_1', 'system', 'bootstrapper', candidate?.id],
    ['wizard', 'wizard', 'system_wizard_1', 'system', 'wizard', wizard?.id],
    ['web', 'web', 'system_web_1', 'system', 'web', nginx?.id],
    // A configured platform serves the Sync API inside the Controller. The
    // separate proxy container belongs to unconfigured Quickstart first access.
    ['sync', 'sync'],
    ['gitlab', 'gitlab', 'system_gitlab_1', 'system', 'gitlab', previous ? spec.supportImages?.previousGitlab?.id : gitlab?.id],
    ['runners', 'runner/1', 'runner_docker_1', 'runner', 'docker_1', previous ? spec.supportImages?.previousRunner?.id : runner?.id],
  ];
}

async function inspectServices(candidate, expected, { syncReason, inspectReason }) {
  const present = expected.flatMap(row => row[2] ? [row[2]] : []);
  const sync = await observeTransport(syncReason, () => candidate.inner(['container', 'ls', '--all',
    '--filter', 'name=^/system[-_]sync[-_]1$', '--format', '{{.ID}}'], transport));
  assert(sync === '', identityInvalid);
  const raw = await observeTransport(inspectReason,
    () => candidate.inner(['container', 'inspect', '--format', serviceFormat, ...present], transport));
  const rows = lines(raw, identityInvalid).map(line => json(line, identityInvalid));
  assert(rows.length === present.length && new Set(rows.map(row => row?.id)).size === present.length, identityInvalid);
  return expected.map(([role, instance, name, project, composeService, image]) => {
    if (!name) {
      return { role, instance };
    }
    const row = rows.find(row => row?.name === '/' + name);
    assert(row && id.test(row.id) && digest.test(image) && row.image === image &&
      row.project === project && row.composeService === composeService && row.number === '1' &&
      ['', 'False', 'false'].includes(row.oneOff) && row.running === true && row.outOfMemory === false &&
      nonnegative(row.restarts) && [null, 'starting', 'healthy', 'unhealthy'].includes(row.health), identityInvalid);
    if (role === 'controller') {
      assert(row.run === candidate.id && bound(row.mounts, socket, socket), identityInvalid);
    }
    if (role === 'runners') {
      assert(bound(row.mounts, socket, socket) &&
        bound(row.mounts, '/etc/gitlab-runner', '/candidate-data/platform/runners/runner/1/config'), identityInvalid);
    }
    return { role, instance, id: row.id, health: row.health, restartCount: row.restarts };
  });
}

const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const severities = ['debug', 'info', 'warning', 'error'];
const startup = new Set(['Sync listener is ready.', 'Sync authentication is configured.']);
const safeMessages = new Set([
  ...startup, 'GitLab database already exists; initial root password was not changed.',
  'GitLab initial user: root (initial password is not a password reset).', 'Restarting System...',
  'The public Controller version is unavailable.', 'System Wizard registration failed.',
  'System Wizard registration activity.', 'GitLab runner setup or readiness failed.',
  'Runner registered.', 'Runner registration verified.', 'Startup is paused by an unfinished operation.',
  'An operation ran out of disk space or exceeded its disk quota.', 'A listen address or port is already in use.',
  'An operation was refused by host or filesystem permissions.', 'Certificate verification failed.',
  'A service connection failed or timed out.',
]);
const logLines = 120;

function verifyLogs(data, readable) {
  const result = json(data, logsInvalid);
  assert(hasKeys(result, ['service', 'lines', 'omittedInstances', 'instances']) &&
    result.service === 'controller' && result.lines === logLines && result.omittedInstances === 0 &&
    Array.isArray(result.instances) && result.instances.length === 1, logsInvalid);
  const item = result.instances[0];
  assert(hasKeys(item, ['instance', 'state', 'events', 'suppressed']) &&
    item.instance === 'controller' && item.state === 'available' &&
    nonnegative(item.suppressed) && item.suppressed > 0 && Array.isArray(item.events) &&
    item.events.length <= logLines && item.events.every(event =>
      hasKeys(event, ['time', 'severity', 'message']) && typeof event.time === 'string' &&
      timestamp.test(event.time) && severities.includes(event.severity) && safeMessages.has(event.message)) &&
    item.events.some(event => startup.has(event.message)), logsInvalid);

  const rows = lines(readable, logsInvalid);
  const readableEvents = rows.slice(1, -1).map(row => row.split('  '));
  assert(rows[0] === 'controller  available' && /^Suppressed lines [1-9][0-9]{0,3}$/.test(rows.at(-1)) &&
    readableEvents.length <= logLines && readableEvents.every(row => row.length === 3 &&
      timestamp.test(row[0]) && severities.includes(row[1]) && safeMessages.has(row[2])) &&
    readableEvents.some(row => startup.has(row[2])), logsInvalid);
}

function verifyStatus(data, readable, before, after) {
  const result = json(data, statusInvalid);
  assert(hasKeys(result, ['services']) && Array.isArray(result.services) &&
    result.services.length === before.length, statusInvalid);
  for (const [index, expected] of before.entries()) {
    const next = after[index], group = result.services[index];
    assert(next.id === expected.id && next.restartCount === expected.restartCount, identityInvalid);
    assert(hasKeys(group, ['service', 'presence', 'instances']) && group.service === expected.role &&
      group.presence === (expected.id ? 'present' : 'absent') &&
      Array.isArray(group.instances) && group.instances.length === (expected.id ? 1 : 0), statusInvalid);
    if (!expected.id) {
      continue;
    }
    const row = group.instances[0];
    assert(hasKeys(row, ['service', 'instance', 'state', 'health', 'restartCount', 'exitCode', 'outOfMemory']) &&
      row.service === expected.role && row.instance === expected.instance && row.state === 'running' &&
      [expected.health, next.health].includes(row.health) && row.restartCount === expected.restartCount &&
      row.exitCode === null && row.outOfMemory === false, statusInvalid);
  }
  const runner = before.at(-1), current = after.at(-1);
  const expected = [runner.health, current.health].map(health =>
    'runners runner/1  running  ' + (health ?? 'no health check') + '  restarts ' + runner.restartCount);
  assert(expected.includes(readable), statusInvalid);
}

async function verify(candidate) {
  const { spec } = candidate;
  assert(selected(spec), daemonInvalid);
  const version = spec.buildMetadata.controller.version;
  const evidence = readOperationalCliEvidence({
    format: 'system-operational-cli-observation-v1', runId: candidate.id, version,
    sourceRevision: spec.sourceRevision, sourceTree: spec.sourceTree, sourceLayout: spec.sourceLayout,
    wizardSourceTree: spec.wizardSourceTree, ...spec.ciIdentity, controllerImageId: spec.images.candidate.id,
    roles: profile(spec).map(row => row[0]), absentRoles: ['sync'],
    statusJson: true, statusText: true, logsJson: true, logsText: true,
  });
  assert(evidence, identityInvalid);
  await verifyDaemon(candidate);
  const expected = profile(spec);
  const before = await inspectServices(candidate, expected, {
    syncReason: reasons.syncBefore, inspectReason: reasons.servicesBefore,
  });
  const execute = (reason, ...args) =>
    observeTransport(reason, () => candidate.inner(['exec', before[0].id, ...args], transport));
  const innerEngine = await observeTransport(reasons.engineInner,
    () => candidate.inner(['info', '--format', '{{.ID}}'], transport));
  const controllerEngine = await execute(reasons.engineController,
    'docker', '--host=unix://' + socket, 'info', '--format', '{{.ID}}');
  assert(engine.test(innerEngine) && innerEngine === controllerEngine, daemonInvalid);
  assert(await execute(reasons.cliVersion, cli, '--version') === version, identityInvalid);
  const statusJson = await execute(reasons.statusJson, cli, 'status', '--json');
  const statusText = await execute(reasons.statusText, cli, 'status', 'runners');
  const logsArgs = ['logs', 'controller', '--lines', String(logLines)];
  const logsJson = await execute(reasons.logsJson, cli, ...logsArgs, '--json');
  const logsText = await execute(reasons.logsText, cli, ...logsArgs);
  const after = await inspectServices(candidate, expected, {
    syncReason: reasons.syncAfter, inspectReason: reasons.servicesAfter,
  });
  verifyStatus(statusJson, statusText, before, after);
  verifyLogs(logsJson, logsText);
  return evidence;
}

module.exports = { selected, verify, stage: operationalCliStage, daemonFormat, serviceFormat };
