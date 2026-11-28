'use strict';
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { ServiceObservationService } = require('../../apps/bootstrapper/dist/modules/service-observation/serviceObservation.service');
const { safeLogSnapshot } = require('../../apps/bootstrapper/dist/modules/service-observation/serviceLogs');
const { ManagedChildFailure } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');

const cli = path.resolve(__dirname, '../../apps/bootstrapper/dist/cli/main.js');
const rows = {
  controller: { id: 'a'.repeat(64), name: '/system_bootstrapper_1', project: 'system', composeService: 'bootstrapper', number: '1' },
  gitlab: { id: 'b'.repeat(64), name: '/system-gitlab-1', project: 'system', composeService: 'gitlab', number: '1' },
  runner: { id: 'c'.repeat(64), name: '/app_runner_docker_1', project: 'app_runner', composeService: 'docker_1', number: '1',
    dockerBind: true, runnerConfig: '/private/state/runners/app_runner/1/config' },
  legacy: { id: 'd'.repeat(64), name: '/runner_docker_3', project: 'runner', composeService: 'docker', number: '3', dockerBind: true },
  foreign: { id: 'e'.repeat(64), name: '/system_web_1', project: 'other', composeService: 'web', number: '1' },
};
const timestamp = '2026-01-02T03:04:05';
const ready = timestamp + '.000000001Z server listening on https://private.example.test\n';
const denied = timestamp + '.000000002Z level=warning permission denied for token=glrt-private\n';
const internal = timestamp + '.000000003Z Authorization: Bearer internal-token\n';
const record = row => ({ state: 'running', health: null, restarts: 0, exitCode: 0, outOfMemory: false, oneOff: 'False', ...row });

function observer(t, initial, settings = {}) {
  const calls = [];
  let scopes = 0, entries = initial;
  const run = async (binary, args, options) => {
    assert.equal(binary, 'docker');
    assert.equal(args[0], '--host=unix:///var/run/docker.sock');
    for (const name of ['DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) {
      assert.equal(options.env[name], undefined);
    }
    assert(options.signal);
    calls.push(args);
    if (args[2] === 'ls') {
      scopes++;
      if (scopes > 1 && settings.next) entries = settings.next;
      return entries.map(row => row.id).join('\n');
    }
    if (args[2] === 'inspect') {
      assert(args[4].includes('com.docker.compose.project'));
      assert(!/\.Config\.Env|\.State\.Health\.Log/.test(args[4]));
      assert.deepEqual(args.slice(5), entries.map(row => row.id));
      return entries.map(row => JSON.stringify(record(row))).join('\n');
    }
    assert.equal(args[2], 'logs');
    assert.equal(args[3], '--timestamps');
    assert.equal(args[4], '--tail');
    assert(entries.some(row => row.id === args.at(-1)));
    if (settings.logError) throw settings.logError;
    options.output(Buffer.from(ready.slice(0, 35)), 'stdout');
    options.output(Buffer.from(denied), 'stderr');
    options.output(Buffer.from(ready.slice(35) + internal), 'stdout');
    return ready + internal;
  };
  return { service: new ServiceObservationService({ run }), signal: new AbortController().signal, calls };
}

test('status observes only verified managed roles and shows health, stopped and absent states', async t => {
  const baseline = [
    rows.controller, { ...rows.gitlab, health: 'starting', state: 'restarting', restarts: 2 },
    rows.runner, { ...rows.legacy, oneOff: '', state: 'exited', exitCode: 137, outOfMemory: true }, rows.foreign,
    { id: 'f'.repeat(64), name: '/system-wizard-1', project: '', composeService: '', number: '', oneOff: '' },
  ];
  const { service, signal, calls } = observer(t, baseline);
  const { services } = await service.status(undefined, signal);
  const format = calls.find(args => args[2] === 'inspect')[4];
  assert.match(format, /{{\$labels := index \.Config "Labels"}}/);
  assert.match(format, /"oneOff":{{json \(or \(and \$labels \(index \$labels "com\.docker\.compose\.oneoff"\)\) ""\)}}/);
  assert.match(format, /"health":{{with index \.State "Health"}}{{json \.Status}}{{else}}null{{end}}/);
  assert.deepEqual(services.map(group => group.presence), ['present', 'absent', 'absent', 'absent', 'present', 'present']);
  assert.equal(services[0].instances[0].health, null);
  assert.deepEqual(services[4].instances[0], {
    service: 'gitlab', instance: 'gitlab', state: 'restarting', health: 'starting', restartCount: 2, exitCode: null, outOfMemory: false,
  });
  assert.deepEqual(services[5].instances.map(row => [row.instance, row.health, row.exitCode, row.outOfMemory]), [
    ['app_runner/1', null, null, false], ['runner/3', null, 137, true],
  ]);
  assert(!JSON.stringify(services).includes('/private/state'));
  assert(!JSON.stringify(services).includes(rows.controller.id));
});

test('logs preserve chronological events and counts while suppressing raw addresses, tokens and unknown lines', async t => {
  const { service, signal, calls } = observer(t, [rows.controller, rows.foreign]);
  const result = await service.logs('controller', 60, signal);
  assert.deepEqual(result.instances[0], { instance: 'controller', state: 'available', suppressed: 1, events: [
    { time: timestamp + '.000000001Z', severity: 'info', message: 'Sync listener is ready.' },
    { time: timestamp + '.000000002Z', severity: 'warning', message: 'An operation was refused by host or filesystem permissions.' },
  ] });
  assert.equal(calls.filter(args => args[2] === 'logs').at(0).at(-1), rows.controller.id);
  assert(!JSON.stringify(result).includes('private'));
  assert(!JSON.stringify(result).includes('Authorization'));
});

test('unavailable log, replacement, unowned names and an empty platform have distinct outcomes', async t => {
  const empty = observer(t, []);
  assert.deepEqual(await empty.service.logs('controller', 60, empty.signal),
    { service: 'controller', lines: 60, omittedInstances: 0, instances: [] });
  assert.equal(empty.calls.length, 1);
  const foreign = observer(t, [rows.foreign]);
  assert.deepEqual((await foreign.service.logs('web', 60, foreign.signal)).instances, []);
  assert(!foreign.calls.some(args => args[2] === 'logs'));
  const replaced = observer(t, [rows.controller], { next: [{ ...rows.controller, id: 'f'.repeat(64) }] });
  assert.deepEqual((await replaced.service.logs('controller', 60, replaced.signal)).instances[0],
    { instance: 'controller', state: 'changed', events: [], suppressed: 0 });
  const limit = observer(t, [rows.controller], {
    logError: new ManagedChildFailure('docker', null, 'SIGTERM', true, undefined, 'output-limit', []),
  });
  assert.equal((await limit.service.logs('controller', 60, limit.signal)).instances[0].state, 'output-limit');
  const ambiguous = observer(t, [rows.controller, { ...rows.controller, id: 'b'.repeat(64), name: '/system-bootstrapper-1' }]);
  await assert.rejects(ambiguous.service.logs('controller', 60, ambiguous.signal), /service-inventory-ambiguous/);
  assert(!ambiguous.calls.some(args => args[2] === 'logs'));
});

test('NGINX events retain only status and trustworthy timestamps', () => {
  const snapshot = safeLogSnapshot('web', { stderr: [], stdout: [
    Buffer.from(timestamp + 'Z 192.0.2.8 - - [date] "GET /private?token=secret HTTP/1.1" 502 10 "-" "-"\n' +
      '2026-02-31T03:04:05Z ' + 'a fixture certificate has expired\n' +
      timestamp + '.1Z [notice] start worker processes\n'),
  ] }, 2);
  assert.deepEqual(snapshot, { suppressed: 1, events: [
    { time: timestamp + 'Z', severity: 'error', message: 'NGINX returned HTTP 502.' },
    { time: timestamp + '.1Z', severity: 'info', message: 'NGINX started a worker.' },
  ] });
});

function cliFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'service-observation-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const started = path.join(directory, 'started');
  fs.writeFileSync(path.join(directory, 'docker'), '#!' + process.execPath + '\n' +
    'const fs=require("node:fs");const args=process.argv.slice(2);' +
    'if(args[0]!=="--host=unix:///var/run/docker.sock"||args[2]!=="ls")process.exit(90);' +
    'if(process.env.STALL){fs.writeFileSync(process.env.STARTED,String(process.pid));setInterval(()=>{},1000);}' +
    'if(process.env.FAIL){process.stderr.write("secret error detail");process.exit(1);}', { mode: 0o755 });
  return { started, env: { ...process.env, PATH: directory + ':/usr/bin:/bin', STARTED: started } };
}

test('actual CLI parses before invoking Docker, reports empty snapshots and suppresses daemon errors', t => {
  const { env } = cliFixture(t);
  const execute = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 5000 });
  assert.match(execute('--help').stdout, /logs SERVICE/);
  assert.equal(execute('logs', '--help').status, 0);
  assert.equal(execute('logs', '--lines', '201', 'controller').status, 2);
  assert.equal(execute('logs', '/system_bootstrapper_1').status, 2);
  assert.deepEqual(JSON.parse(execute('status', 'gitlab', '--json').stdout),
    { services: [{ service: 'gitlab', presence: 'absent', instances: [] }] });
  assert.match(execute('logs', 'controller').stdout, /controller  absent/);
  const failed = spawnSync(process.execPath, [cli, 'status'], { env: { ...env, FAIL: '1' }, encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /local Docker daemon/);
  assert(!failed.stderr.includes('secret error detail'));
});

test('interrupting the real CLI cancels and reaps its Docker observation', async t => {
  const { env, started } = cliFixture(t);
  const child = spawn(process.execPath, [cli, 'status'], { env: { ...env, STALL: '1' }, stdio: ['ignore', 'ignore', 'ignore'] });
  const end = once(child, 'exit');
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  for (let attempt = 0; attempt < 60 && !fs.existsSync(started); attempt++) await delay(25);
  const pid = Number(fs.readFileSync(started, 'utf8'));
  child.kill('SIGINT');
  assert.deepEqual(await end, [130, null]);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
