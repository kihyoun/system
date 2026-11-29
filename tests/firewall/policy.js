'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const firewall = '../../apps/bootstrapper/dist/modules/firewall/';
const { networkAddress, containsAddress } = require(firewall + 'address');
const {
  defaultPolicy, parsePolicy, firewallWhitelisted, whitelistEntry, authorizePolicyChange,
} = require(firewall + 'policy');
const { renderFirewall, banCommand } = require(firewall + 'rules');
const { FirewallLayers } = require(firewall + 'layers');
const { FirewallKernel } = require(firewall + 'kernel');
const { stageFirewallDefinitions } = require(firewall + 'definitions');

const net = { interfaces: ['uplink0'], self: ['192.0.2.11', '2001:db8::11'] };

test('managed kernel ticket expiry uses the time of the table read after inventory', t => {
  const { firewallTable, firewallOwner, firewallSetCapacity } = require(firewall + 'rules');
  const table = { family: 'inet', name: firewallTable, comment: firewallOwner };
  const parent = { family: 'inet', table: firewallTable };
  const start = Date.UTC(2026, 0, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const runner = { run(binary, args) {
    assert.equal(binary, 'nft');
    if (args[2] === 'tables') {
      now += 8000;
      return { stdout: JSON.stringify({ nftables: [{ table }] }) };
    }
    assert.deepEqual(args, ['-j', 'list', 'table', 'inet', firewallTable]);
    const sets = { outside: 'ifname', public: 'inet_service', restricted: 'inet_service',
      trusted4: 'ipv4_addr', trusted6: 'ipv6_addr', self4: 'ipv4_addr', self6: 'ipv6_addr',
      banned4: 'ipv4_addr', banned6: 'ipv6_addr', seen4: 'ipv4_addr', seen6: 'ipv6_addr' };
    const nftables = [
      { table },
      { counter: { ...parent, name: 'blocked', packets: 0 } },
      { chain: { ...parent, name: 'ingress', type: 'filter', hook: 'prerouting', prio: -150, policy: 'accept' } },
      ...Object.entries(sets).map(([name, type]) => {
        const set = { ...parent, name, type, size: firewallSetCapacity };
        if (name === 'banned4') {
          set.elem = [{ elem: { val: '192.0.2.9', timeout: 60, expires: 60 - (now - start) / 1000 } }];
        }
        return { set };
      }),
    ];
    return { stdout: JSON.stringify({ nftables }) };
  } };
  const [ticket] = new FirewallKernel(runner).inspect().bans;
  assert.equal(Date.parse(ticket.createdAt), start);
  assert.equal(Date.parse(ticket.expiresAt), start + 60_000);
});

test('aggressive defaults and administrative access validate without networking', () => {
  const policy = defaultPolicy();
  assert.deepEqual(policy.publicPorts, [80,443]);
  assert.deepEqual(policy.restrictedPorts, [22,2222]);
  assert.equal(policy.threshold, 1);
  assert.equal(policy.banSeconds, 604800);
  assert.equal(policy.enabled && policy.ipv4 && policy.ipv6, true);
  assert.deepEqual(policy.whitelist, []);
  assert.throws(() => parsePolicy({ ...policy, publicPorts: [22] }), /overlapping-firewall-ports/);
  assert.throws(() => parsePolicy({ ...policy, command: 'not a policy field' }), /unknown-firewall-option/);

  const sshConnection = '198.51.100.9 32000 192.0.2.11 2222';
  assert.throws(() => authorizePolicyChange(policy, policy, { sshConnection }), /lock-out-ssh/);
  const allowed = parsePolicy({
    ...policy,
    whitelist: [whitelistEntry({network:'198.51.100.12/28',description:'Maintenance subnet'})],
  });
  assert.doesNotThrow(() => authorizePolicyChange(policy, allowed, { sshConnection }));
  assert.throws(() => authorizePolicyChange(allowed, policy, {web:true}), /last-management-network/);
  assert.throws(() => authorizePolicyChange(policy, {...policy,publicPorts:[443]}, {web:true}), /lock-out-web/);
});

test('CIDRs select an exact canonical network and are family-aware', () => {
  const v4 = networkAddress('192.0.2.193/24');
  const v6 = networkAddress('2001:0DB8:42::abcd/64');
  assert.equal(v4.cidr, '192.0.2.0/24');
  assert.equal(v6.cidr, '2001:db8:42::/64');
  assert(containsAddress(v4, networkAddress('192.0.2.179')));
  assert(containsAddress(v6, networkAddress('2001:db8:42::ffff')));
  assert(!containsAddress(v6, networkAddress('2001:db8:43::1')));
  assert(!containsAddress(v4, v6));
  assert(firewallWhitelisted({ ...defaultPolicy(), whitelist:[whitelistEntry({network:v6.cidr})] },'2001:db8:42::20'));
  for (const address of ['127.0.0.1;drop','fe80::1%lo','example.com','10.0.0.1/33','2001:db8::/129']) {
    assert.throws(() => networkAddress(address), /invalid-firewall-/);
  }
  assert.throws(() => whitelistEntry({network:'0.0.0.0/0'}), /unrestricted-firewall-whitelist/);
});

test('pre-DNAT policy returns replies before every ban layer and denies closed ports from exemptions', () => {
  const text = renderFirewall(defaultPolicy(),net);
  assert.match(text,/hook prerouting priority -150; policy accept/);
  for (const family of [4,6]) {
    const protocol = family===4?'ip':'ip6';
    const rules=text.split('\n').filter(line=>line.includes(' in'+family+' '));
    assert.match(rules[0],/ct state established,related return/);
    assert.match(rules[2], family === 4
      ? /udp sport 67 udp dport 68 fib daddr type \{ local, broadcast \} return$/
      : /udp sport 547 udp dport 546 fib daddr type local return$/);
    const restricted=rules.find(line=>line.includes('dport @restricted'));
    assert(restricted.includes('@trusted'+family));
    assert(!restricted.includes('@self'+family));
    const exemption=rules.findIndex(line=>line.includes('@self'+family+' goto reject'));
    const existing=rules.findIndex(line=>line.includes('@banned'+family+' goto reject'));
    assert(exemption>0&&existing>exemption);
    assert(rules.some(line=>line.includes('meta l4proto udp ct state new add @banned'+family)));
    assert(rules.some(line=>line.includes(protocol+' saddr timeout 604800s')));
  }
  assert.match(text,/counter name blocked update @seen4/);
  assert.throws(()=>renderFirewall(defaultPolicy(),{...net,interfaces:['eth0"; drop']}), /invalid-firewall-interface/);
});

test('configuration updates change only static managed sets and retain ban lifetime', () => {
  const modified = renderFirewall({ ...defaultPolicy(), threshold:3,banSeconds:600 },net,true);
  assert.doesNotMatch(modified,/flush (?:ruleset|table|set.+ (?:banned|seen|attempt))|(?:delete|add|create) table/);
  assert.match(modified,/update @attempt4.+limit rate over 2\/minute burst 2 packets/);
  assert.match(modified,/add @banned4.+timeout 600s/);
  const now=Date.parse('2026-11-01T00:00:00.000Z');
  const restored=renderFirewall({...defaultPolicy(),banSeconds:60},net,false,[
    {address:'192.0.2.25',expiresAt:'2026-11-02T00:00:00.000Z'},
  ],now);
  assert.match(restored,/banned4 \{ 192\.0\.2\.25 timeout 86400s \}/);
  assert.match(banCommand('delete','2001:db8::9'),/banned6 \{ 2001:db8::9 \}/);
});


test('restoring fractional bans retains the kernel expiry and a readable nominal timeout', () => {
  const now=Date.parse('2026-11-01T00:00:00.000Z');
  const restored=renderFirewall(defaultPolicy(),net,false,[
    {address:'192.0.2.24',expiresAt:new Date(now+999).toISOString()},
    {address:'192.0.2.25',expiresAt:new Date(now+604800999).toISOString()},
    {address:'192.0.2.26',expiresAt:new Date(now).toISOString()},
  ],now);
  assert.match(restored,/192\.0\.2\.24 timeout 1s expires 0s999ms/);
  assert.match(restored,/192\.0\.2\.25 timeout 604801s expires 604800s999ms/);
  assert(!restored.includes('192.0.2.26'));
});

test('UFW policy materializes only owned allowances for enabled address families', () => {
  function additions(overrides) {
    const changes = [];
    const layers = new FirewallLayers({
      run(binary, args) {
        if (binary === 'ufw' && args[0] === 'allow') changes.push(args);
        return { status: 0, stderr: '', stdout: binary === 'ufw' && args[0] === 'status' ? 'Status: active' : '' };
      },
    });
    layers.apply(parsePolicy({
      ...defaultPolicy(), publicPorts: [443], restrictedPorts: [22],
      whitelist: [
        whitelistEntry({ network: '192.0.2.0/24' }),
        whitelistEntry({ network: '2001:db8::/64' }),
      ],
      ...overrides,
    }));
    return changes.map(args => {
      assert.deepEqual(args.slice(-2), ['comment', 'system-bootstrapper-firewall']);
      return args.slice(0, -2).join(' ');
    });
  }
  assert.deepEqual(additions({}), [
    'allow 443/tcp', 'allow 443/udp',
    'allow from 192.0.2.0/24 to any port 22 proto tcp',
    'allow from 2001:db8::/64 to any port 22 proto tcp',
  ]);
  assert.deepEqual(additions({ ipv6: false }), [
    'allow from 0.0.0.0/0 to any port 443 proto tcp',
    'allow from 0.0.0.0/0 to any port 443 proto udp',
    'allow from 192.0.2.0/24 to any port 22 proto tcp',
  ]);
  assert.deepEqual(additions({ ipv4: false }), [
    'allow from ::/0 to any port 443 proto tcp',
    'allow from ::/0 to any port 443 proto udp',
    'allow from 2001:db8::/64 to any port 22 proto tcp',
  ]);
  assert.deepEqual(additions({ enabled: false }), []);
});

test('the installed refresh timer leaves 15 seconds after each completed checkpoint', () => {
  const template = fs.readFileSync(path.join(__dirname,
    '../../infrastructure/firewall/system-bootstrapper-firewall-refresh.timer'), 'utf8');
  const timer = template.split(/^\[/m).find(section => section.startsWith('Timer]'));
  assert(timer, 'The refresh timer defines its activation schedule');
  const directives = timer.split(/\r?\n/).slice(1).map(line => line.trim())
    .filter(line => line && !/^[#;]/.test(line)).sort();
  assert.deepEqual(directives, ['AccuracySec=1sec', 'OnBootSec=15sec', 'OnUnitInactiveSec=15sec']);
});

test('build stages only validated declarative definitions', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-definitions-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const staged = path.join(workspace, 'staged');
  const source = path.join(__dirname, '../../infrastructure/firewall');
  const inputs = path.join(workspace, 'source');
  fs.mkdirSync(staged);
  fs.mkdirSync(inputs);
  for (const name of ['nftables.json', 'ufw.json']) {
    fs.copyFileSync(path.join(source, name), path.join(inputs, name));
  }
  const nftables = path.join(inputs, 'nftables.json');
  const ufw = path.join(inputs, 'ufw.json');
  const rules = JSON.parse(fs.readFileSync(nftables, 'utf8'));
  for (const invalid of ['drop; flush ruleset', 'drop\n', '%UNBOUND_%']) {
    const unsafe = { ...rules, reject: [invalid] };
    fs.writeFileSync(nftables, JSON.stringify(unsafe));
    assert.throws(() => stageFirewallDefinitions(inputs, staged), /invalid-firewall-rule-expression/);
  }
  fs.copyFileSync(path.join(source, 'nftables.json'), nftables);
  fs.writeFileSync(ufw, JSON.stringify({
    publicProtocols: ['outside-protocol'],
    trustedProtocols: ['tcp'],
    allSources: { 4: '0.0.0.0/0', 6: '::/0' },
  }));
  assert.throws(() => stageFirewallDefinitions(inputs, staged), /invalid-firewall-ufw-protocols/);
  assert.deepEqual(fs.readdirSync(staged), [], 'parse both definitions before staging either');
  fs.copyFileSync(path.join(source, 'ufw.json'), ufw);
  fs.writeFileSync(path.join(inputs, 'unrelated.json'), '{}');
  stageFirewallDefinitions(inputs, staged);
  assert.deepEqual(fs.readdirSync(staged).sort(), ['nftables.json', 'ufw.json']);
});
