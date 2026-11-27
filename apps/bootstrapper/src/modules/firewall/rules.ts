import { firewallRequire, networkAddress } from './address';
import { parsePolicy, type FirewallPolicy } from './policy';

export const firewallTable = 'system_bootstrapper_firewall';
export const firewallOwner = 'system-bootstrapper: firewall-v1';
export const firewallHookPriority = -150;
export const firewallSetCapacity = 65536;
export interface NetworkIdentity {
  interfaces: string[];
  self: string[];
}
export interface KernelBan {
  address: string;
  expiresAt: string;
}

const table = 'inet ' + firewallTable;
const familyName = { 4: 'ip', 6: 'ip6' } as const;
const named = (name: string) => ' inet ' + firewallTable + ' ' + name;

function declareSet(name: string, type: string, flags?: string): string {
  return 'add set' + named(name) + ' { type ' + type + ';' + (flags ? ' ' + flags : '') + ' }';
}

function elements(name: string, values: readonly (string | number)[]): string[] {
  return values.length ? ['add element' + named(name) + ' { ' + values.join(', ') + ' }'] : [];
}

function rule(chain: string, expression: string): string {
  return 'add rule' + named(chain) + ' ' + expression;
}

export function networkIdentity(value: NetworkIdentity): NetworkIdentity {
  const interfaces = [...new Set(value.interfaces)].sort();
  firewallRequire(
    interfaces.length <= 64 &&
      interfaces.every((name) => /^[A-Za-z0-9_.:-]{1,15}$/.test(name) && name !== 'lo'),
    'invalid-firewall-interface',
  );
  const self = [
    ...new Set(value.self.map((address) => networkAddress(address, false).address)),
  ].sort();
  firewallRequire(self.length <= 256, 'too-many-firewall-host-addresses');
  return { interfaces, self };
}

function chains(family: 4 | 6, threshold: number, banSeconds: number): string[] {
  const ip = familyName[family];
  const ingress = 'in' + family;
  const rejected = 'reject' + family;
  const source = ip + ' saddr';
  const self = source + ' @self' + family;
  const trusted = source + ' @trusted' + family;
  const unknown = [
    'tcp flags & (fin|syn|rst|ack) == syn ct state new',
    'meta l4proto udp ct state new',
  ];
  const count = Math.max(0, threshold - 1);
  const ban = ' add @banned' + family + ' { ' + source + ' timeout ' + banSeconds + 's }';
  const limiter =
    count === 0
      ? ''
      : ' update @attempt' +
        family +
        ' { ' +
        source +
        ' timeout 60s limit rate over ' +
        count +
        '/minute burst ' +
        count +
        ' packets }';
  return [
    rule(ingress, 'ct state established,related return'),
    rule(ingress, 'meta l4proto != { tcp, udp } return'),
    rule(
      ingress,
      family === 4
        ? 'udp sport 67 udp dport 68 fib daddr type { local, broadcast } return'
        : 'udp sport 547 udp dport 546 fib daddr type local return',
    ),
    rule(ingress, trusted + ' tcp dport @restricted return'),
    rule(ingress, self + ' tcp dport @public return'),
    rule(ingress, self + ' udp dport @public return'),
    rule(ingress, self + ' goto ' + rejected),
    rule(ingress, trusted + ' tcp dport @public return'),
    rule(ingress, trusted + ' udp dport @public return'),
    rule(ingress, trusted + ' goto ' + rejected),
    rule(ingress, source + ' @banned' + family + ' goto ' + rejected),
    rule(ingress, 'tcp dport @public return'),
    rule(ingress, 'udp dport @public return'),
    ...unknown.map((request) =>
      rule(
        ingress,
        request +
          limiter +
          ban +
          ' limit rate 20/second burst 80 packets log prefix "sb-firewall ban "',
      ),
    ),
    rule(ingress, 'goto ' + rejected),
    rule(
      rejected,
      'counter name blocked update @seen' + family + ' { ' + source + ' timeout 86400s }',
    ),
    rule(rejected, 'limit rate 50/second burst 100 packets log prefix "sb-firewall block "'),
    rule(rejected, 'drop'),
  ];
}

/** Replaces only owned chains and static sets. Existing ban and observation sets keep their timeouts. */
export function renderFirewall(
  input: FirewallPolicy,
  identity: NetworkIdentity,
  existing = false,
  bans: readonly KernelBan[] = [],
  now = Date.now(),
): string {
  const policy = parsePolicy(input);
  const observed = networkIdentity(identity);
  firewallRequire(
    !policy.enabled || observed.interfaces.length > 0,
    'firewall-ingress-interface-unavailable',
  );
  const lines: string[] = [];
  const dynamic = 'flags dynamic,timeout; size ' + firewallSetCapacity + ';';
  const staticSets = ['outside', 'public', 'restricted', 'trusted4', 'trusted6', 'self4', 'self6'];
  const chainNames = ['ingress', 'in4', 'in6', 'local4', 'local6', 'reject4', 'reject6'];

  if (existing) {
    lines.push(
      ...chainNames.map((chain) => 'flush chain' + named(chain)),
      ...staticSets.map((set) => 'flush set' + named(set)),
    );
  } else {
    lines.push(
      'add table ' + table + ' { comment "' + firewallOwner + '"; }',
      'add counter' + named('blocked'),
      'add chain' +
        named('ingress') +
        ' { type filter hook prerouting priority ' +
        firewallHookPriority +
        '; policy accept; }',
      ...chainNames.slice(1).map((chain) => 'add chain' + named(chain)),
      declareSet('outside', 'ifname'),
      declareSet('public', 'inet_service'),
      declareSet('restricted', 'inet_service'),
    );
    for (const family of [4, 6] as const) {
      const type = family === 4 ? 'ipv4_addr' : 'ipv6_addr';
      lines.push(
        declareSet('trusted' + family, type, 'flags interval; auto-merge;'),
        declareSet('self' + family, type),
        ...['banned', 'seen', 'attempt'].map((prefix) =>
          declareSet(prefix + family, type, dynamic),
        ),
      );
    }
  }

  lines.push(
    ...elements(
      'outside',
      observed.interfaces.map((name) => '"' + name + '"'),
    ),
    ...elements('public', policy.publicPorts),
    ...elements('restricted', policy.restrictedPorts),
  );

  for (const family of [4, 6] as const) {
    const whitelist = policy.whitelist
      .map((entry) => networkAddress(entry.network))
      .filter((entry) => entry.family === family);
    lines.push(
      ...elements(
        'trusted' + family,
        whitelist.map((entry) => entry.cidr),
      ),
      ...elements(
        'self' + family,
        observed.self.filter((value) => networkAddress(value, false).family === family),
      ),
    );

    if (!existing) {
      const active = bans
        .map((ban) => ({
          ip: networkAddress(ban.address, false),
          left: Math.floor((Date.parse(ban.expiresAt) - now) / 1000),
        }))
        .filter((ban) => ban.ip.family === family && ban.left > 0);
      firewallRequire(active.length <= firewallSetCapacity, 'firewall-ban-capacity');
      lines.push(
        ...elements(
          'banned' + family,
          active.map((ban) => ban.ip.address + ' timeout ' + ban.left + 's'),
        ),
      );
    }

    if (policy.enabled && (family === 4 ? policy.ipv4 : policy.ipv6)) {
      const local = 'local' + family,
        ip = familyName[family];
      lines.push(
        rule('ingress', 'iifname @outside meta nfproto ipv' + family + ' goto in' + family),
        rule('ingress', ip + ' daddr @self' + family + ' goto ' + local),
        ...chains(family, policy.threshold, policy.banSeconds),
        rule(local, 'ct state established,related return'),
        rule(local, 'meta l4proto != { tcp, udp } return'),
        rule(local, ip + ' saddr @trusted' + family + ' tcp dport @restricted return'),
        rule(local, 'tcp dport @public return'),
        rule(local, 'udp dport @public return'),
        rule(local, 'goto reject' + family),
      );
    }
  }
  return lines.join('\n') + '\n';
}

export function banCommand(action: 'add' | 'delete', address: string, seconds?: number): string {
  const ip = networkAddress(address, false);
  firewallRequire(
    action === 'delete' ||
      (seconds !== undefined &&
        Number.isSafeInteger(seconds) &&
        seconds > 0 &&
        seconds <= 90 * 24 * 60 * 60),
    'invalid-firewall-ban-duration',
  );
  return (
    action +
    ' element' +
    named('banned' + ip.family) +
    ' { ' +
    ip.address +
    (action === 'add' ? ' timeout ' + seconds + 's' : '') +
    ' }\n'
  );
}
