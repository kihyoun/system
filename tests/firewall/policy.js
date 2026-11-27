'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const firewall = '../../apps/bootstrapper/dist/modules/firewall/';
const { networkAddress, containsAddress } = require(firewall + 'address');
const {
  defaultPolicy, parsePolicy, firewallWhitelisted, whitelistEntry, authorizePolicyChange,
} = require(firewall + 'policy');
const { renderFirewall, banCommand } = require(firewall + 'rules');

const net = { interfaces: ['uplink0'], self: ['192.0.2.11', '2001:db8::11'] };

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
  assert.doesNotMatch(modified,/flush (?:ruleset|table|set.+ (?:banned|seen|attempt))|delete table|add table/);
  assert.match(modified,/update @attempt4.+limit rate over 2\/minute burst 2 packets/);
  assert.match(modified,/add @banned4.+timeout 600s/);
  const now=Date.parse('2026-11-01T00:00:00.000Z');
  const restored=renderFirewall({...defaultPolicy(),banSeconds:60},net,false,[
    {address:'192.0.2.25',expiresAt:'2026-11-02T00:00:00.000Z'},
  ],now);
  assert.match(restored,/banned4 \{ 192\.0\.2\.25 timeout 86400s \}/);
  assert.match(banCommand('delete','2001:db8::9'),/banned6 \{ 2001:db8::9 \}/);
});
