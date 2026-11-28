import { firewallRequire, networkAddress, type NetworkAddress } from './address';
import { firewallNftables, renderFirewallExpression } from './definitions';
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
const maxBanSeconds = 90 * 24 * 60 * 60;

function banLifetime(remainingMs: number): string {
  // nft's JSON readback reports the nominal timeout in whole seconds.
  const seconds = Math.ceil(remainingMs / 1000);
  const fraction = remainingMs % 1000;
  const expiry = fraction
    ? ' expires ' + Math.floor(remainingMs / 1000) + 's' + fraction + 'ms'
    : '';
  return ' timeout ' + seconds + 's' + expiry;
}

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

function familyRules(family: 4 | 6, threshold: number, banSeconds: number): string[] {
  const definitions = firewallNftables();
  const common = { FAMILY: String(family), IP: familyName[family] };
  const attempts = threshold - 1;
  const limiter =
    attempts > 0
      ? renderFirewallExpression(definitions.attemptLimiter, {
          ...common,
          ATTEMPTS: String(attempts),
        })
      : '';
  const ban = renderFirewallExpression(definitions.ban, {
    ...common,
    LIMITER: limiter,
    BAN_SECONDS: String(banSeconds),
  });
  const render = (chain: string, expressions: readonly string[]) =>
    expressions.map((expression) =>
      rule(
        chain,
        renderFirewallExpression(expression, {
          ...common,
          DHCP_REPLY: definitions.dhcpReply[family],
          BAN: ban,
        }),
      ),
    );
  return [
    ...render('ingress', definitions.hook),
    ...render('in' + family, definitions.outside),
    ...render('reject' + family, definitions.reject),
    ...render('local' + family, definitions.local),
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
      'create table ' + table + ' { comment "' + firewallOwner + '"; }',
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
          remainingMs: Date.parse(ban.expiresAt) - now,
        }))
        .filter((ban) => ban.ip.family === family && ban.remainingMs > 0);
      firewallRequire(active.length <= firewallSetCapacity, 'firewall-ban-capacity');
      lines.push(
        ...elements(
          'banned' + family,
          active.map(({ ip, remainingMs }) => ip.address + banLifetime(remainingMs)),
        ),
      );
    }

    if (policy.enabled && (family === 4 ? policy.ipv4 : policy.ipv6)) {
      lines.push(...familyRules(family, policy.threshold, policy.banSeconds));
    }
  }
  return lines.join('\n') + '\n';
}

function banElementCommand(action: 'add' | 'delete', ip: NetworkAddress, lifetime: string): string {
  return action + ' element' + named('banned' + ip.family) + ' { ' + ip.address + lifetime + ' }\n';
}

export function banCommand(action: 'add' | 'delete', address: string, seconds?: number): string {
  const ip = networkAddress(address, false);
  firewallRequire(
    action === 'delete' ||
      (seconds !== undefined &&
        Number.isSafeInteger(seconds) &&
        seconds > 0 &&
        seconds <= maxBanSeconds),
    'invalid-firewall-ban-duration',
  );
  return banElementCommand(action, ip, action === 'add' ? ' timeout ' + seconds + 's' : '');
}

export function banUntilCommand(ban: KernelBan, now: number): string | undefined {
  const remainingMs = Date.parse(ban.expiresAt) - now;
  firewallRequire(
    Number.isSafeInteger(remainingMs) && remainingMs <= maxBanSeconds * 1000,
    'invalid-firewall-ban-duration',
  );

  if (remainingMs <= 0) {
    return undefined;
  }

  return banElementCommand('add', networkAddress(ban.address, false), banLifetime(remainingMs));
}
