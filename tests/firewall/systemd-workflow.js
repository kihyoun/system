'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const previous = '/opt/firewall-previous';
const successor = '/opt/firewall-successor';
const live = '/var/lib/system-bootstrapper/firewall-fixture';
const state = live + '/configuration';
const persisted = live + '/verified-before-reboot.json';
const completed = live + '/verified-after-reboot.json';
const persistence = live + '/persistence.env';
const base = 'system-bootstrapper-firewall';
const nativeSocket = '/run/system-bootstrapper-firewall/fail2ban.sock';
const hostJail = 'system-ssh';
const gitlabJail = 'system-gitlab-ssh';
const peer = '192.0.2.20';
const device = '192.0.2.1';
const manual = '198.51.100.10';
const failedLogin = '198.51.100.20';
const deniedPort = 8070;
const awaitLimit = 40_000;
const milestone = name => console.log('\nfirewall-guest ' + name + ' at ' +
  fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0] + 's');
const legacyOperation = name => console.log('\nfirewall-guest legacy-rollback-operation ' + name);
const operation = name => console.log('\nfirewall-guest operation ' + name);
const uplinkOperation = name => console.log('\nfirewall-guest uplink-operation ' + name);

function run(binary, args, options = {}) {
  return execFileSync(binary, args, { encoding: 'utf8', timeout: 65_000, maxBuffer: 2 * 1024 ** 2, ...options }).trim();
}

const systemctl = (...args) => run('systemctl', args);
const f2b = (...args) => run('fail2ban-client', ['-s', nativeSocket, ...args]);
const property = (unit, name) => systemctl('show', unit, '--property=' + name, '--value');
const cli = (generation, args, options) => run(generation + '/node', [
  generation + '/apps/bootstrapper/dist/cli/main.js', 'firewall', args[0], '--checkout', generation,
  '--persistence-env', persistence, ...args.slice(1),
], { timeout: 100_000, ...options });
const fw = (generation, ...args) => JSON.parse(cli(generation, args));

function requireGuest() {
  assert.equal(process.getuid(), 0);
  const nonce = fs.readFileSync(live + '/guest-token', 'utf8').trim();
  assert.match(nonce, /^system-firewall-[a-f0-9]{32}$/);
  assert.equal(fs.readFileSync('/sys/class/dmi/id/product_serial', 'utf8').trim(), nonce);
  assert.equal(fs.readFileSync('/proc/1/comm', 'utf8').trim(), 'systemd');
  assert.equal(run('findmnt', ['--noheadings', '--output', 'SOURCE', '--target', '/']), '/dev/vda');
  assert.equal(fs.existsSync('/run/docker.sock'), false);
  return nonce;
}

async function until(check, name) {
  const finish = Date.now() + awaitLimit;
  while (Date.now() < finish) {
    try {
      const data = check();
      if (data) return data;
    } catch {
      // systemd may report before a fresh Unix socket is listening.
    }
    await delay(200);
  }
  throw Error(name + ' did not settle');
}

function busyRefusal(error) {
  return error.status === 1 && /^System Bootstrapper: firewall-state-busy\s*$/m.test(error.stderr ?? '');
}

async function operate(generation, args) {
  const finish = Date.now() + awaitLimit;
  for (;;) {
    try {
      return cli(generation, args);
    } catch (error) {
      if (!busyRefusal(error) || Date.now() >= finish) throw error;
      await until(() => property(base + '-refresh.service', 'ActiveState') !== 'activating',
        'active checkpoint before operator retry');
    }
  }
}

async function timerContention(generation) {
  const timer = base + '-refresh.timer';
  const refresher = base + '-refresh.service';
  const lock = state + '/.firewall/state.lock';
  const saved = state + '/.firewall/state.json';
  const extra = '198.51.100.30';
  assert.equal(property(timer, 'ActiveState'), 'active');
  assert.equal(property(timer, 'Unit'), refresher);
  // Check the loaded trigger durations and discard the changing next-elapse timestamps.
  const triggers = property(timer, 'TimersMonotonic').split('\n')
    .map(line => /^\{ (On[A-Za-z]+USec=\S+) ; /.exec(line)?.[1]).sort();
  assert.deepEqual(triggers, ['OnBootUSec=15s', 'OnUnitInactiveUSec=15s']);
  assert.equal(property(timer, 'TimersCalendar'), '');
  assert.equal(property(timer, 'AccuracyUSec'), '1s');
  const holder = spawn('flock', ['-x', '-F', lock, generation + '/node', __filename, '--hold-state'],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(holder, 'exit');
  let outcome;
  try {
    const [ready] = await once(holder.stdout, 'data', { signal: AbortSignal.timeout(awaitLimit) });
    assert.equal(String(ready), 'state-lock-held\n');
    const before = fs.readFileSync(saved);
    const tick = property(timer, 'LastTriggerUSecMonotonic');
    const log = ['--boot', '--unit', refresher, '--output=cat', '--no-pager'];
    const cursor = /^-- cursor: (.+)$/m.exec(run('journalctl', [...log, '--lines=1', '--show-cursor']))?.[1];
    assert(cursor, 'The prior checkpoint journal cursor is required');
    assert.throws(() => cli(generation, ['ban', extra]), busyRefusal);
    await until(() => property(timer, 'LastTriggerUSecMonotonic') !== tick &&
      run('journalctl', [...log, '--after-cursor=' + cursor]).includes('System Bootstrapper: firewall-state-busy'),
    'a real scheduled checkpoint refused the held state lock');
    assert.deepEqual(fs.readFileSync(saved), before);
    assert(!(await contact('banned')).some(ban => ban.address === extra));
  } finally {
    holder.stdin.end();
    outcome = await exit;
  }
  assert.equal(outcome[0], 0);
  await reconcileJails('checkpoint after releasing the held state lock');
  assert.equal(JSON.parse(await operate(generation, ['ban', extra])).address, extra);
  await operate(generation, ['unban', extra]);
  return true;
}

function addLink(report) {
  const ip = (...args) => run('ip', args);
  report?.('uplink-create-namespace');
  ip('netns', 'add', 'firewall-peer');
  report?.('uplink-create-veth');
  ip('link', 'add', 'fwedge0', 'type', 'veth', 'peer', 'name', 'fixture0', 'netns', 'firewall-peer');
  report?.('uplink-configure-host');
  ip('addr', 'add', device + '/24', 'dev', 'fwedge0');
  ip('link', 'set', 'fwedge0', 'up');
  ip('route', 'add', 'default', 'dev', 'fwedge0');
  report?.('uplink-configure-peer');
  ip('-n', 'firewall-peer', 'addr', 'add', peer + '/24', 'dev', 'fixture0');
  ip('-n', 'firewall-peer', 'link', 'set', 'fixture0', 'up');
}

async function health(generation, blockedPackets) {
  const listener = spawn(generation + '/node', [__filename, '--listener'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [ready] = await once(listener.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    assert.equal(String(ready), 'health-listeners-ready\n');
    const client = `const net=require('node:net');for(const port of [80,2222]){const socket=net.connect(port,'${device}');socket.setTimeout(2500,()=>socket.destroy(Error('health timeout')));let healthy=false;socket.once('data',row=>{healthy=String(row)==='fixture-health';socket.end();});socket.once('close',()=>{if(!healthy)process.exitCode=1;});}`;
    run('ip', ['netns', 'exec', 'firewall-peer', generation + '/node', '-e', client]);
    if (blockedPackets) {
      const before = await blockedPackets();
      const probe = `const socket=require('node:net').connect(${deniedPort},'${device}');
        let blocked=false;
        socket.setTimeout(1250,()=>{blocked=true;socket.destroy();});
        socket.on('connect',()=>socket.destroy());
        socket.on('error',()=>{process.exitCode=1;});
        socket.once('close',()=>{if(!blocked)process.exitCode=1;});`;
      run('ip', ['netns', 'exec', 'firewall-peer', generation + '/node', '-e', probe]);
      assert((await blockedPackets()) > before, 'the managed nftables rule counted the dropped packet');
    }
  } finally {
    listener.kill();
  }
}

function contact(operation, input) {
  const { firewallControl } = require(successor + '/apps/bootstrapper/dist/modules/firewall/control');
  return firewallControl(state, operation, input);
}

async function control(expected) {
  const status = await contact('status');
  assert.equal(status.support.ufw, 'active');
  await assert.rejects(contact('host-provision'), /firewall-invalid-operation/);
  const pid = Number(property(base + '-control.service', 'MainPID'));
  assert(pid > 1);
  assert.equal(fs.readlinkSync('/proc/' + pid + '/exe'), expected + '/node');
}

function hasNativeWhitelist(jail = hostJail) {
  return f2b('get', jail, 'ignoreip').split(/[\s,]+/)
    .some(entry => entry === peer || entry === peer + '/32');
}

async function reconcileJails(label) {
  await until(() => {
    if (!activeJails().includes(gitlabJail)) return false;
    systemctl('start', base + '-refresh.service');
    return hasNativeWhitelist();
  }, label);
}

function activeJails(client = f2b) {
  const list = /^.*Jail list:[ \t]*(.*)$/m.exec(client('status'));
  assert(list, 'Fail2Ban did not report its active jail list');
  return list[1].split(/[,\s]+/).filter(Boolean).sort();
}

function jailBans(jail) {
  return f2b('get', jail, 'banip').split(/\s+/).filter(Boolean);
}

async function auditEvent(kind, address, source) {
  const rows = await contact('logs', { kind, address });
  assert.equal(rows.length, 1, 'expected a single ' + kind + ' event');
  const [event] = rows;
  assert.equal(event.kind, kind);
  assert.equal(event.address, address);
  assert.equal(event.source, source);
  assert.match(event.id, /^[a-f0-9]{24,64}$/);
  assert.equal(new Date(event.at).toISOString(), event.at);
  return event;
}

function historicalEvents() {
  return Promise.all([
    auditEvent('manual-ban', manual, 'operator'),
    auditEvent('automatic-ban', failedLogin, 'fail2ban'),
  ]);
}

async function checkLayers(proof) {
  const status = await contact('status');
  assert.equal(status.support.ufw, 'active');
  assert.equal(status.support.fail2ban, 'active');
  assert.deepEqual(status.policy.whitelist, proof.whitelist);
  const rules = run('ufw', ['show', 'added']);
  assert.match(rules, /comment 'original-fixture-rule'/);
  assert.match(rules, /comment 'system-bootstrapper-firewall'/);
  assert.match(run('iptables', ['-S', 'ufw-user-input']), /--dport 22/);
  assert.match(run('ip6tables', ['-S', 'ufw6-user-input']), /--dport 443/);
  assert(hasNativeWhitelist());
  const bans = await contact('banned');
  for (const ban of bans) {
    if (proof.bans[ban.address]) assert.equal(ban.expiresAt, proof.bans[ban.address]);
  }
  assert(bans.some(row => row.address === manual));
  assert(bans.some(row => row.address === failedLogin));
  assert.deepEqual(await historicalEvents(), proof.events);
}

async function verifyUnban(proof) {
  operation('check-ban-deadlines');
  const runtime = successor + '/apps/bootstrapper/dist/modules/firewall';
  const { FirewallKernel } = require(runtime + '/kernel');
  const { parseFail2Ban } = require(runtime + '/layers');
  const kernel = new FirewallKernel();
  const jailBan = parseFail2Ban(f2b('get', gitlabJail, 'banip', '--with-time'))
    .find(ban => ban.address === failedLogin);
  assert.equal(jailBan?.expiresAt, proof.bans[failedLogin], 'Fail2Ban retained the original deadline');
  const kernelBan = kernel.inspect().bans.find(ban => ban.address === failedLogin);
  assert(kernelBan, 'the same address must be banned in nftables');
  // Native remaining lifetimes round to seconds and are sampled after kernel restoration.
  assert(Math.abs(Date.parse(kernelBan.expiresAt) - Date.parse(jailBan.expiresAt)) <= 3000);
  operation('apply-unban');
  assert.deepEqual(JSON.parse(await operate(successor, ['unban', failedLogin])), {
    address: failedLogin, active: false,
  });
  operation('verify-unban');
  await reconcileJails('checkpoint after unban');
  assert.deepEqual(activeJails(), [gitlabJail, hostJail]);
  for (const jail of [gitlabJail, hostJail]) {
    assert(!jailBans(jail).includes(failedLogin), jail + ' kept the removed ban');
  }
  const nativeBans = kernel.inspect().bans;
  assert(!nativeBans.some(ban => ban.address === failedLogin));
  assert(nativeBans.some(ban => ban.address === manual), 'unrelated manual ban was changed');
  const visible = await contact('banned');
  assert(!visible.some(ban => ban.address === failedLogin));
  assert.equal(visible.find(ban => ban.address === manual)?.expiresAt, proof.bans[manual]);
  operation('read-unban-history');
  const unban = await auditEvent('unban', failedLogin, 'operator');
  assert(unban.at >= proof.events[1].at);
  assert(!proof.events.some(event => event.id === unban.id));
  assert.deepEqual(await historicalEvents(), proof.events);
}

async function verifyLegacyRollback() {
  legacyOperation('preflight-legacy-owners');
  const runtime = successor + '/apps/bootstrapper/dist/modules/firewall';
  const { FirewallKernel } = require(runtime + '/kernel');
  const { FirewallLegacyMigration } = require(runtime + '/legacyMigration');
  const { firewallTable } = require(runtime + '/rules');
  const { FirewallStore } = require(runtime + '/state');
  const kernel = new FirewallKernel();
  const migration = new FirewallLegacyMigration();
  const legacy = 'portguard';
  const foreign = 'fixture_legacy_foreign';
  const fixtureOwner = 'System Bootstrapper legacy rollback fixture';
  const longBan = '192.0.2.22';
  const shortBan = '192.0.2.23';
  const unit = 'portguard.service';
  const unitPath = '/etc/systemd/system/' + unit;
  const rulesDir = '/etc/nftables.d';
  const rulesPath = rulesDir + '/portguard.conf';
  const retiredRules = rulesDir + '/.system-bootstrapper-retired-portguard';
  const jailPath = '/etc/fail2ban/jail.d/zzz-portguard.local';
  const retiredJail = '/etc/fail2ban/jail.d/zzzz-system-bootstrapper-firewall.local';
  const fail2banUnit = 'fail2ban.service';
  const defaultSocket = '/run/fail2ban/fail2ban.sock';
  const fixtureFilter = 'system-bootstrapper-legacy-fixture';
  const filterPath = '/etc/fail2ban/filter.d/' + fixtureFilter + '.conf';
  const unrelatedJail = 'fixture-unrelated';
  const unrelatedBan = '198.51.100.45';
  const legacyF2b = (...args) => run('fail2ban-client', ['-s', defaultSocket, ...args]);
  const unitBytes = Buffer.from([
    '[Unit]', 'Description=Fixture legacy Portguard',
    '[Service]', 'Type=oneshot', 'RemainAfterExit=yes',
    'ExecStart=/usr/sbin/nft -f ' + rulesPath,
    '[Install]', 'WantedBy=multi-user.target', '',
  ].join('\n'));
  // The short ban must remain live through actual Fail2Ban, systemd and nft
  // preflight under software emulation. Its kernel deadline drives the wait.
  const ruleBytes = Buffer.from(`table inet ${legacy} {
  comment "${fixtureOwner}";
  set whitelist4 { type ipv4_addr; flags interval; elements = { 198.51.100.0/24 }; }
  set whitelist6 { type ipv6_addr; flags interval; }
  set banned4 { type ipv4_addr; flags dynamic,timeout; timeout 15m; size 1024;
    elements = { ${longBan} timeout 15m expires 5m, ${shortBan} timeout 15m expires 45s }; }
  set banned6 { type ipv6_addr; flags dynamic,timeout; timeout 15m; size 1024; }
  chain ingress { type filter hook prerouting priority -151; policy accept; jump inspect; }
  chain inspect { ip saddr @whitelist4 return; ip6 saddr @whitelist6 return;
    ip saddr @banned4 jump ban; ip6 saddr @banned6 jump ban; }
  chain ban { drop; }
}
`);
  const nft = (...args) => JSON.parse(run('nft', ['-j', '-a', ...args])).nftables;
  const table = name => nft('list', 'tables').find(row =>
    row.table?.family === 'inet' && row.table.name === name)?.table;
  const tableRows = name => nft('list', 'table', 'inet', name);
  const banElements = () => tableRows(legacy).find(row => row.set?.name === 'banned4').set.elem ?? [];
  const deadline = address => {
    const sampledAt = Date.now();
    const element = banElements().find(row => row.elem?.val === address)?.elem;
    assert(Number.isSafeInteger(element?.expires) && element.expires > 0, 'Fixture timed ban is present: ' + address);
    return sampledAt + element.expires * 1000;
  };

  for (const filename of [unitPath, rulesPath, retiredRules, jailPath, retiredJail, filterPath, defaultSocket]) {
    assert(!fs.lstatSync(filename, { throwIfNoEntry: false }), filename);
  }
  for (const name of [legacy, foreign, firewallTable]) assert(!table(name), name);
  const listedUnits = systemctl('list-unit-files', '--type=service', '--no-legend').split('\n');
  assert(!listedUnits.some(line => line.trim().split(/\s+/)[0] === unit), 'Legacy unit must be absent before the fixture');
  assert.equal(property(fail2banUnit, 'ActiveState'), 'inactive');
  assert.equal(property(fail2banUnit, 'UnitFileState'), 'disabled');
  const ownedFiles = new Map();
  const write = (filename, bytes) => {
    fs.writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600 });
    ownedFiles.set(filename, bytes);
  };
  const sameFile = (filename, bytes) => {
    const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
    return stat?.isFile() && stat.uid === 0 && fs.readFileSync(filename).equals(bytes);
  };
  const removeTable = handle => {
    assert(Number.isSafeInteger(handle) && handle > 0);
    run('nft', ['delete', 'table', 'inet', 'handle', String(handle)]);
  };
  const localState = fs.mkdtempSync(live + '/legacy-rollback-');
  const jailNames = [unrelatedJail, legacy];
  const jailBytes = Buffer.from('[sshd]\nenabled = false\n\n' + jailNames.map(jail => [
    '[' + jail + ']', 'enabled = true', 'backend = polling', 'filter = ' + fixtureFilter,
    'logpath = ' + localState + '/' + jail + '.log', 'bantime = 120', 'maxretry = 5',
    'action = dummy[target=' + localState + '/' + jail + '.actions]', '',
  ].join('\n')).join('\n'));
  const store = new FirewallStore(localState);
  const emptyState = store.read();
  const service = {
    store, kernel, now: Date.now,
    discovery: { discover: () => ({ network: { interfaces: ['fwedge0'], self: [device] }, resolved: [] }) },
    layers: { verifyCompatible() {}, checkpoint() {}, apply() {}, restore() {} },
  };
  const madeRulesDirectory = !fs.existsSync(rulesDir);
  let startedFail2Ban = false;
  let foreignHandle;
  let candidateHandle;
  try {
    legacyOperation('stage-legacy-inputs');
    if (madeRulesDirectory) fs.mkdirSync(rulesDir);
    write(unitPath, unitBytes);
    write(rulesPath, ruleBytes);
    write(filterPath, Buffer.from('[Definition]\nfailregex = ^Fixture denied <HOST>$\n'));
    for (const jail of jailNames) write(localState + '/' + jail + '.log', Buffer.alloc(0));
    write(jailPath, jailBytes);
    legacyOperation('start-fail2ban');
    startedFail2Ban = true;
    systemctl('start', fail2banUnit);
    await until(() => activeJails(legacyF2b).length === jailNames.length, 'private default-socket Fail2Ban jails');
    assert.deepEqual(activeJails(legacyF2b), jailNames);
    const fail2banPid = property(fail2banUnit, 'MainPID');
    assert(Number(fail2banPid) > 1);
    legacyOperation('seed-unrelated-jail');
    legacyF2b('set', unrelatedJail, 'maxretry', '7');
    legacyF2b('set', unrelatedJail, 'banip', unrelatedBan);
    const ticket = () => legacyF2b('get', unrelatedJail, 'banip', '--with-time');
    const originalTicket = await until(() => {
      const value = ticket();
      return value.includes(unrelatedBan) ? value : undefined;
    }, 'unrelated Fail2Ban ticket');
    const assertUnrelatedJail = () => {
      assert.equal(property(fail2banUnit, 'MainPID'), fail2banPid);
      assert.equal(legacyF2b('get', unrelatedJail, 'maxretry'), '7');
      assert.equal(ticket(), originalTicket);
    };
    legacyOperation('create-foreign-table');
    run('nft', ['-f', '-'], { input: `create table inet ${foreign} { comment "${fixtureOwner}"; }\nadd counter inet ${foreign} untouched\n` });
    const foreignBefore = tableRows(foreign);
    foreignHandle = foreignBefore.find(row => row.table?.name === foreign).table.handle;
    legacyOperation('start-portguard');
    systemctl('daemon-reload');
    systemctl('enable', '--now', unit);
    assert.equal(property(unit, 'SubState'), 'exited');
    legacyOperation('read-ban-deadlines');
    const originalDeadline = deadline(longBan);
    const shortDeadline = deadline(shortBan);
    legacyOperation('review-migration');
    const plan = migration.plan();
    assert.deepEqual(plan.units, [{ unit, enabled: true, active: true }]);
    assert.deepEqual(plan.files.map(file => file.path), [rulesPath, jailPath, unitPath]);
    assert.deepEqual(plan.tables.map(row => row.name), [legacy]);
    assert.deepEqual(plan.jails, [legacy]);
    const refused = Error('fixture-native-legacy-provision-refused');
    legacyOperation('apply-migration');
    assert.throws(() => migration.apply(plan, service, {}, () => {
      legacyOperation('verify-temporary-authority');
      assert(!table(legacy));
      const observed = kernel.inspect();
      assert(observed.present);
      for (const [address, original] of [[longBan, originalDeadline], [shortBan, shortDeadline]]) {
        const adopted = observed.bans.find(ban => ban.address === address);
        assert(adopted, 'Both live legacy bans must reach the temporary authority');
        const drift = Date.parse(adopted.expiresAt) - original;
        assert(Math.abs(drift) <= 2500, 'Migration changed an active ban deadline by ' + drift + ' ms');
      }
      candidateHandle = table(firewallTable).handle;
      assert.equal(property(unit, 'UnitFileState'), 'disabled');
      assert(sameFile(retiredRules, ruleBytes));
      assert.deepEqual(tableRows(foreign), foreignBefore);
      assert.deepEqual(activeJails(legacyF2b), [unrelatedJail]);
      assertUnrelatedJail();
      // Real nftables time advances while the failing provision step settles.
      legacyOperation('wait-for-ban-expiry');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, shortDeadline - Date.now()) + 1500);
      assert(!kernel.inspect().bans.some(ban => ban.address === shortBan));
      legacyOperation('rollback-migration');
      throw refused;
    }), error => error === refused);
    legacyOperation('verify-portguard');
    assert.equal(property(unit, 'ActiveState'), 'active');
    assert.equal(property(unit, 'SubState'), 'exited');
    assert.equal(property(unit, 'ExecMainStatus'), '0');
    assert.equal(systemctl('is-enabled', unit), 'enabled');
    legacyOperation('verify-ban-deadlines');
    const drift = deadline(longBan) - originalDeadline;
    assert(Math.abs(drift) <= 2500, 'Legacy rollback changed the original ban deadline by ' + drift + ' ms');
    assert(!banElements().some(row => row.elem?.val === shortBan), 'Legacy startup revived an expired ban');
    assert(!kernel.inspect().present);
    assert(!fs.existsSync(retiredRules));
    assert(!fs.existsSync(retiredJail));
    legacyOperation('verify-jail-rollback');
    assert.deepEqual(activeJails(legacyF2b), jailNames);
    assertUnrelatedJail();
    legacyOperation('verify-ownership-rollback');
    for (const [filename, bytes] of ownedFiles) assert(sameFile(filename, bytes), filename);
    assert.deepEqual(tableRows(foreign), foreignBefore);
    assert.deepEqual(JSON.parse(fs.readFileSync(store.filename, 'utf8')), emptyState);
    legacyOperation('cleanup-legacy-rollback');
  } finally {
    if (startedFail2Ban) systemctl('stop', fail2banUnit);
    if (sameFile(unitPath, unitBytes) && ownedFiles.has(unitPath)) systemctl('disable', '--now', unit);
    for (const [filename, bytes] of ownedFiles) {
      if (sameFile(filename, bytes)) fs.unlinkSync(filename);
    }
    if (ownedFiles.has(rulesPath) && sameFile(retiredRules, ruleBytes)) fs.unlinkSync(retiredRules);
    if (ownedFiles.has(jailPath) && sameFile(retiredJail,
      Buffer.from('# Managed by System Bootstrapper firewall v1\n[portguard]\nenabled = false\n'))) {
      fs.unlinkSync(retiredJail);
    }
    systemctl('daemon-reload');
    const restored = table(legacy);
    if (restored && tableRows(legacy).some(row => row.table?.comment === fixtureOwner)) removeTable(restored.handle);
    if (foreignHandle && table(foreign)?.handle === foreignHandle) removeTable(foreignHandle);
    if (candidateHandle && table(firewallTable)?.handle === candidateHandle && kernel.inspect().present) {
      removeTable(candidateHandle);
    }
    if (madeRulesDirectory) fs.rmdirSync(rulesDir);
    fs.rmSync(localState, { recursive: true });
  }
}

async function firstBoot() {
  const packageDir = '/opt/firewall-fixture/packages';
  const packages = fs.readdirSync(packageDir).map(name => path.join(packageDir, name));
  // The fixture service and first-boot VM deadline bound this offline package install.
  run('dpkg', ['--force-unsafe-io', '--install', ...packages], {
    timeout: 0,
    env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
  });
  milestone('offline-packages-installed');
  legacyOperation('prepare-host');
  systemctl('disable', '--now', 'fail2ban.service');
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.writeFileSync(persistence, 'PERSISTENCE_MODE=local\nPERSISTENT_MOUNT=/\nPERSISTENT_DIR=' + live + '\n', { mode: 0o600 });
  addLink();
  run('ufw', ['allow', deniedPort + '/tcp', 'comment', 'original-fixture-rule']);
  legacyOperation('verify-fresh-ssh-guard');
  assert.throws(() => cli(previous, ['install'], {
    env: { ...process.env, SSH_CONNECTION: `${peer} 53000 ${device} 22` },
  }), /firewall-would-lock-out-ssh/);
  assert(!run('nft', ['list', 'tables']).includes('system_bootstrapper_firewall'));
  assert.match(run('ufw', ['status']), /^Status: inactive/);
  await verifyLegacyRollback();
  milestone('legacy-rollback-verified');
  const gitlabLog = live + '/gitlab/logs/sshd/current';
  const alternateLog = live + '/gitlab/logs/gitlab-sshd/current';
  assert(!fs.existsSync(gitlabLog) && !fs.existsSync(alternateLog));
  fw(previous, 'allow', '--network', peer + '/32', '--description', 'Fixture console management');
  await operate(previous, ['install']);
  await until(() => f2b('ping').includes('pong') && activeJails().includes(hostJail),
    'scoped Fail2Ban and host SSH jail without GitLab logs');
  assert(!fs.existsSync(gitlabLog) && !fs.existsSync(alternateLog));
  assert.equal(property(base + '-fail2ban.service', 'ActiveState'), 'active');
  assert.deepEqual(activeJails(), [hostJail]);
  const waiting = await contact('status');
  assert.equal(waiting.installed, true);
  assert.equal(waiting.state, 'active');
  assert.equal(waiting.support.ufw, 'active');
  assert.equal(waiting.support.fail2ban, 'waiting-for-gitlab-logs');
  await health(previous, async () => (await contact('stats')).blockedPackets);
  await control(previous);
  milestone('enforcing-while-waiting-for-gitlab-logs');

  fs.mkdirSync(path.dirname(gitlabLog), { recursive: true });
  fs.writeFileSync(gitlabLog, '', { flag: 'wx' });
  systemctl('start', base + '-refresh.service');
  await reconcileJails('scoped GitLab SSH jail activated after its log appeared');
  assert.deepEqual(activeJails(), [gitlabJail, hostJail]);
  assert(hasNativeWhitelist(gitlabJail));
  assert.equal((await contact('status')).support.fail2ban, 'active');
  milestone('initial-runtime-ready');
  operation('apply-manual-ban');
  const startBan = JSON.parse(await operate(previous, ['ban', manual]));
  operation('detect-ssh-ban');
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const line = `${stamp} test-gitlab sshd[2376]: Failed password for invalid user fixture from ${failedLogin} port 50123 ssh2\n`;
  fs.appendFileSync(gitlabLog, line.repeat(3));
  await until(() => jailBans(gitlabJail).includes(failedLogin), 'GitLab SSH failure detection');
  operation('checkpoint-bans');
  systemctl('start', base + '-refresh.service');
  operation('read-ban-policy');
  const bans = Object.fromEntries((await contact('banned')).map(row => [row.address, row.expiresAt]));
  assert.equal(bans[manual], startBan.expiresAt);
  assert(bans[failedLogin]);
  const whitelist = (await contact('status')).policy.whitelist;
  assert.equal(whitelist[0].network, peer);
  const events = await historicalEvents();
  assert.equal(events[0].at, startBan.createdAt);
  const proof = {
    bans, whitelist, events, bootId: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
  };
  await checkLayers(proof);
  milestone('native-ban-readback');
  systemctl('restart', base + '-fail2ban.service');
  await reconcileJails('Fail2Ban restart and policy reconciliation');
  await checkLayers(proof);

  const unit = successor + '/infrastructure/firewall/' + base + '-control.service';
  const original = fs.readFileSync(unit, 'utf8');
  try {
    fs.writeFileSync(unit, original.replace(/^ExecStart=.*$/m, 'ExecStart=/opt/fixture-missing-executable'));
    await assert.rejects(operate(successor, ['install']), /restart|provision/i);
  } finally {
    fs.writeFileSync(unit, original);
  }
  await control(previous);
  assert.equal(fs.existsSync(state + '/.firewall/provision-recovery.json'), false);
  milestone('rejected-successor-rolled-back');
  await checkLayers(proof);
  await operate(successor, ['install']);
  await control(successor);
  fs.renameSync(previous, previous + '-retired');
  assert(property(base + '.service', 'ExecStart').includes(successor + '/node'));
  assert(property(base + '.service', 'ExecStop').includes(successor + '/node'));
  systemctl('restart', base + '.service');
  systemctl('start', base + '-control.socket', base + '-fail2ban.service');
  await reconcileJails('successor Fail2Ban restart and policy reconciliation');
  await health(successor);
  await control(successor);
  await checkLayers(proof);
  milestone('accepted-successor-ready');
  proof.timerContention = await timerContention(successor);
  milestone('timer-contention-settled');
  fs.writeFileSync(persisted, JSON.stringify(proof), { mode: 0o600, flush: true });
  console.log('firewall-systemd-guest-rebooting');
  systemctl('--no-block', 'reboot');
}

async function secondBoot(guestToken) {
  const proof = JSON.parse(fs.readFileSync(persisted));
  const firstBootId = proof.bootId;
  const secondBootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const bootId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  assert.match(firstBootId, bootId);
  assert.match(secondBootId, bootId);
  assert.notEqual(secondBootId, firstBootId);
  assert.equal(fs.existsSync(previous), false);
  assert.equal(proof.timerContention, true);
  assert.equal(property('sockets.target', 'ActiveState'), 'active');
  for (const unit of [base + '.service', base + '-control.socket', base + '-refresh.timer', base + '-fail2ban.service', 'ufw.service']) {
    assert.equal(property(unit, 'ActiveState'), 'active', unit);
    assert.equal(systemctl('is-enabled', unit), 'enabled', unit);
  }
  assert.deepEqual(interfaces(), ['lo', 'fwedge0']);
  milestone('reboot-services-ready');
  operation('reconcile-jails');
  await reconcileJails('Fail2Ban and policy restored at boot');
  operation('read-restored-policy');
  await checkLayers(proof);
  // The kernel must still enforce the installed policy while the host
  // management socket, server and scheduled NestJS refresh are all offline.
  const management = ['-refresh.timer', '-refresh.service', '-control.socket', '-control.service']
    .map(suffix => base + suffix);
  operation('stop-management');
  systemctl('stop', ...management);
  for (const unit of management) {
    assert.equal(property(unit, 'ActiveState'), 'inactive');
  }
  operation('probe-traffic-counter');
  await health(successor, () => {
    const table = 'system_bootstrapper_firewall';
    const {nftables} = JSON.parse(run('nft', ['-j', 'list', 'counter', 'inet', table, 'blocked']));
    const counters = nftables.map(row => row.counter).filter(row =>
      row?.family === 'inet' && row.table === table && row.name === 'blocked');
    assert.equal(counters.length, 1);
    assert(Number.isSafeInteger(counters[0].packets) && counters[0].packets >= 0);
    return counters[0].packets;
  });
  for (const unit of management) {
    assert.equal(property(unit, 'ActiveState'), 'inactive');
  }
  operation('resume-management');
  systemctl('start', base + '-control.socket', base + '-refresh.timer');
  await control(successor);
  await verifyUnban(proof);
  milestone('reboot-history-and-native-unban-verified');
  const receipt = { format: 'system-firewall-host-reboot-v1', freshSshGuard: true,
    nativeUfw: true, nativeFail2Ban: true, successorRuntime: true, rejectedRuntimeRolledBack: true,
    restarted: true, rebooted: true, originalBanExpiry: true, whitelistPreserved: true,
    permittedHealth: true, timerContention: true };
  const directory = fs.openSync(live, 'r');
  try {
    const file = fs.openSync(completed, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(file, JSON.stringify({ guestToken, firstBootId, secondBootId, proof: receipt }));
        fs.fsyncSync(file);
      } finally {
        fs.closeSync(file);
      }
      fs.fsyncSync(directory);
    } catch (error) {
      fs.unlinkSync(completed);
      throw error;
    }
  } finally {
    fs.closeSync(directory);
  }
  console.log('\n' + JSON.stringify(receipt));
  systemctl('--no-block', 'poweroff');
}

const interfaces = () => JSON.parse(run('ip', ['-j', 'link'])).map(row => row.ifname);

async function main() {
  const uplink = process.argv[2] === '--uplink';
  if (uplink) uplinkOperation('uplink-verify-guest');
  const guestToken = requireGuest();
  if (process.argv[2] === '--hold-state') {
    process.stdin.resume();
    console.log('state-lock-held');
    return;
  }
  if (uplink) {
    uplinkOperation('uplink-check-boot-input');
    assert(fs.existsSync(persisted));
    uplinkOperation('uplink-read-interfaces');
    assert.deepEqual(interfaces(), ['lo']);
    addLink(uplinkOperation);
    return;
  }
  if (process.argv[2] === '--listener') {
    const servers = [80, 2222, deniedPort].map(port => net.createServer(socket => socket.end('fixture-health')).listen(port, device));
    await Promise.all(servers.map(server => once(server, 'listening')));
    console.log('health-listeners-ready');
    return;
  }
  try {
    if (fs.existsSync(persisted)) {
      milestone('second-boot-started');
      await secondBoot(guestToken);
    } else {
      milestone('first-boot-started');
      assert.deepEqual(interfaces(), ['lo']);
      await firstBoot();
    }
  } catch (error) {
    process.exitCode = 1;
    console.error(error.stack ?? String(error));
    console.error(run('journalctl', ['-u', base + '.service', '-u', base + '-control.service', '-u', base + '-fail2ban.service',
      '-u', base + '-refresh.service', '-u', 'portguard.service', '-u', 'fail2ban.service', '--no-pager', '-n', '50']));
    systemctl('--no-block', 'poweroff');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
