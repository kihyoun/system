'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: pause } = require('node:timers/promises');

const checkout = path.resolve(__dirname, '../..');
const dist = path.join(checkout, 'apps/bootstrapper/dist');
const cli = path.join(dist, 'cli/main.js');
const activation = `
import os, socket, sys
os.umask(0o077)
listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
listener.bind(sys.argv[1])
os.chmod(sys.argv[1], 0o600)
listener.listen(8)
os.dup2(listener.fileno(), 3)
os.set_inheritable(3, True)
os.environ.update(LISTEN_PID=str(os.getpid()), LISTEN_FDS='1')
os.execv(sys.argv[2], sys.argv[2:])
`;

// Only the existing firewall OS port is substituted. The actual service,
// policy validation, state locking and Unix socket protocol run unchanged.
function isolateFirewallHost(dist, state, applications) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const { FirewallModule } = require(dist + '/modules/firewall/firewall.module');
  const { firewallTable } = require(dist + '/modules/firewall/rules');
  const register = FirewallModule.register.bind(FirewallModule);
  const exact = (args, expected) => args.length === expected.length && args.every((value, index) => value === expected[index]);
  FirewallModule.register = selected => {
    assert.equal(selected, state);
    return register(selected, { run(binary, args, options) {
      let stdout = '';
      if (binary === 'nft' && exact(args, ['-j', 'list', 'tables'])) {
        stdout = '{"nftables":[]}';
      } else if (binary === 'nft' && (exact(args, ['-c', '-f', '-']) || exact(args, ['-f', '-']))) {
        assert(typeof options?.input === 'string' && options.input.length < 65536 &&
          options.input.startsWith('create table inet ' + firewallTable + ' '));
        fs.appendFileSync(applications, (args[0] === '-c' ? 'check' : 'apply') + '\n');
      } else if (binary === 'ip' && [['-j','-4','route','show','default'], ['-j','-6','route','show','default'],
        ['-j','-d','address','show']].some(expected => exact(args, expected))) {
        stdout = '[]';
      } else if (binary === 'ufw' && exact(args, ['status'])) {
        stdout = 'Status: inactive\n';
      } else {
        assert(binary === 'systemctl' && exact(args, ['list-units', '--no-legend', '--no-pager',
          '--state=active,activating,reloading', 'firewalld.service']), 'unexpected firewall OS command');
      }
      return { stdout, stderr: '', status: 0 };
    }});
  };
}

async function stopControl(child, stopped) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  const result = await Promise.race([stopped, pause(3000, undefined, { ref: false })]);
  if (!result) {
    child.kill('SIGKILL');
    assert(await Promise.race([stopped, pause(3000, undefined, { ref: false })]), 'control process did not settle');
    throw Error('firewall test control did not exit cleanly');
  }
  assert.deepEqual(result, { code: 0, signal: null });
}

test('authenticated Wizard firewall changes and native CLI edits share persistent policy', async t => {
  assert.equal(process.env.SYSTEM_TEST_ISOLATED, '1');
  assert(process.platform === 'linux' && process.geteuid() === 0);
  const interfaces = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)
    .filter(Boolean).map(line => line.split(':', 1)[0].trim());
  assert.deepEqual(interfaces, ['lo'], 'private loopback-only network required');
  for (const socket of ['/var/run/docker.sock', '/run/system-bootstrapper-firewall/fail2ban.sock']) {
    assert(!fs.lstatSync(socket, { throwIfNoEntry: false }), 'host control socket exposed');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-sync-'));
  const live = path.join(root, 'live');
  const state = path.join(live, 'configuration');
  const directory = path.join(state, '.firewall');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const socket = path.join(directory, 'control.sock');
  const stateFile = path.join(directory, 'state.json');
  const applications = path.join(root, 'applications');
  const selector = path.join(root, 'persistence.env');
  const preload = path.join(root, 'host-port.cjs');
  const policy = path.join(root, 'policy.json');
  fs.writeFileSync(selector, `PERSISTENCE_MODE=local\nPERSISTENT_MOUNT=/\nPERSISTENT_DIR='${live}'\nPERSISTENT_UUID=''\n`, { mode: 0o600 });
  fs.writeFileSync(policy, '{"enabled":false}', { mode: 0o600 });
  fs.writeFileSync(preload, `(${isolateFirewallHost.toString()})(${[dist, state, applications].map(value => JSON.stringify(value)).join(',')});\n`, { mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: root, SYSTEM_CONFIG_DIR: state, PERSISTENCE_MIN_FREE_BYTES: '1' };
  const settings = { SYSTEM_CONFIG_DIR: state, SYNC_USER: 'firewall-fixture', SYNC_PASS: randomBytes(24).toString('hex'),
    SYSTEM_BOOTSTRAPPER_STAGED_CONTROLLER: '0' };
  const previous = Object.fromEntries(Object.keys(settings).map(name => [name, process.env[name]]));
  let app, control, stopped;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      try {
        if (control) await stopControl(control, stopped);
      } finally {
        for (const [name, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        if (!control?.pid || control.exitCode !== null || control.signalCode !== null) {
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });
  const local = (operation, ...args) => JSON.parse(execFileSync(process.execPath,
    ['--require', preload, cli, 'firewall', operation, '--checkout', checkout, '--persistence-env', selector, ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.equal(local('set', '--file', policy).desired.enabled, false);

  Object.assign(process.env, settings);
  const { createSyncApplication } = require(dist + '/api/bootstrap');
  app = await createSyncApplication();
  await app.listen(0, '127.0.0.1');
  const listener = app.getHttpServer().address();
  assert.equal(listener.address, '127.0.0.1');
  const base = `http://127.0.0.1:${listener.port}`;
  const request = async (route, body, token) => {
    const response = await fetch(base + route, { method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Origin: base, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body), redirect: 'error' });
    if (response.headers.get('Content-Type')?.startsWith('application/json')) {
      return { status: response.status, json: await response.json() };
    }
    await response.body?.cancel();
    return { status: response.status };
  };
  const login = await request('/login', { username: settings.SYNC_USER, password: settings.SYNC_PASS });
  assert.equal(login.status, 200);
  const token = login.json.accessToken;
  assert(typeof token === 'string' && token.length > 0);
  const wizard = (operation, body = {}) => request('/firewall/' + operation, body, token);
  assert.equal((await wizard('whitelist')).json.code, 'firewall-host-control-unavailable');

  control = spawn('python3', ['-c', activation, socket, process.execPath, '--require', preload,
    cli, 'firewall', 'host-serve', '--state', state], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
  stopped = new Promise((resolve, reject) => {
    control.once('error', reject);
    control.once('exit', (code, signal) => resolve({ code, signal }));
  });
  void stopped.catch(() => {});
  for (let attempt = 0; attempt < 100 && !fs.existsSync(socket); attempt++) {
    await Promise.race([pause(20), stopped.then(() => { throw Error('firewall test control exited before readiness'); })]);
  }
  const socketStat = fs.lstatSync(socket);
  assert(socketStat.isSocket() && socketStat.uid === 0 && (socketStat.mode & 0o777) === 0o600);
  const initial = fs.readFileSync(stateFile);
  const input = { network: '192.0.2.42/32', description: 'Wizard approved documentation address' };
  assert.equal((await request('/firewall/allow', input)).status, 401);
  assert.equal((await request('/firewall/allow', input, 'invalid-token')).status, 403);
  fs.chmodSync(socket, 0o660);
  const unsafe = await wizard('allow', input);
  assert.equal(unsafe.status, 409);
  assert.equal(unsafe.json.code, 'firewall-host-control-unavailable');
  fs.chmodSync(socket, 0o600);
  const alternate = socket + '.real';
  fs.renameSync(socket, alternate);
  fs.symlinkSync(alternate, socket);
  const linked = await wizard('allow', input);
  assert.equal(linked.status, 409);
  assert.equal(linked.json.code, 'firewall-host-control-unavailable');
  fs.unlinkSync(socket);
  fs.renameSync(alternate, socket);
  const rejected = await wizard('allow', { network: '0.0.0.0/0', description: 'unrestricted' });
  assert.equal(rejected.status, 409);
  assert.deepEqual(fs.readFileSync(stateFile), initial);
  assert(!fs.existsSync(applications));

  const allowed = await wizard('allow', input);
  assert.equal(allowed.status, 201);
  assert.equal(allowed.json.status.state, 'inactive');
  const [entry] = allowed.json.whitelist;
  assert.deepEqual(entry, { id: entry.id, network: '192.0.2.42', description: input.description, createdAt: entry.createdAt });
  assert.match(entry.id, /^[a-f0-9]{24}$/);
  assert.equal(new Date(entry.createdAt).toISOString(), entry.createdAt);
  assert.deepEqual(local('whitelist'), [entry]);

  const changed = { ...entry, network: '198.51.100.12', description: 'CLI approved documentation address' };
  assert.deepEqual(local('edit', '--id', entry.id, '--network', changed.network + '/32', '--description', changed.description).whitelist,
    [changed]);
  const current = await wizard('whitelist');
  assert.equal(current.status, 201);
  assert.deepEqual(current.json, [changed]);
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepEqual(saved.desired.whitelist, [changed]);
  assert.deepEqual(saved.active.whitelist, [changed]);
  const savedStat = fs.lstatSync(stateFile);
  assert(savedStat.isFile() && savedStat.uid === 0 && (savedStat.mode & 0o777) === 0o600);
  assert.equal(fs.readFileSync(applications, 'utf8'), 'check\napply\ncheck\napply\n');
});
