import { randomBytes } from 'node:crypto';
import { containsAddress, firewallRequire, networkAddress } from './address';

export interface WhitelistEntry {
  id: string;
  network: string;
  description: string;
  createdAt: string;
}

export interface FirewallPolicy {
  enabled: boolean;
  ipv4: boolean;
  ipv6: boolean;
  publicPorts: number[];
  restrictedPorts: number[];
  banSeconds: number;
  threshold: number;
  whitelist: WhitelistEntry[];
}

export const defaultPolicy = (): FirewallPolicy => ({
  enabled: true,
  ipv4: true,
  ipv6: true,
  publicPorts: [80, 443],
  restrictedPorts: [22, 2222],
  banSeconds: 7 * 24 * 60 * 60,
  threshold: 1,
  whitelist: [],
});

export function firewallObject(value: unknown, keys?: readonly string[]): Record<string, unknown> {
  firewallRequire(
    value && typeof value === 'object' && !Array.isArray(value),
    'invalid-firewall-input',
  );
  const row = value as Record<string, unknown>;
  firewallRequire(
    !keys || Object.keys(row).every((key) => keys.includes(key)),
    'unknown-firewall-option',
  );
  return row;
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum
  );
}

function ports(value: unknown): number[] {
  firewallRequire(
    Array.isArray(value) &&
      value.length <= 128 &&
      value.every((port) => integer(port, 1, 65535)) &&
      new Set(value).size === value.length,
    'invalid-firewall-ports',
  );
  return [...value].sort((left: number, right: number) => left - right);
}

export function firewallDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function description(value: unknown): string {
  firewallRequire(
    typeof value === 'string' && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value),
    'invalid-firewall-description',
  );
  return value.trim();
}

export function parseWhitelistEntry(value: unknown): WhitelistEntry {
  const row = firewallObject(value, ['id', 'network', 'description', 'createdAt']);
  firewallRequire(
    typeof row.id === 'string' && /^[a-f0-9]{24}$/.test(row.id) && firewallDate(row.createdAt),
    'invalid-firewall-whitelist-entry',
  );
  const network = networkAddress(row.network);
  firewallRequire(network.prefix > 0, 'unrestricted-firewall-whitelist');
  return {
    id: row.id,
    network: network.cidr,
    description: description(row.description),
    createdAt: row.createdAt,
  };
}

export function whitelistEntry(value: unknown, previous?: WhitelistEntry): WhitelistEntry {
  const row = firewallObject(value, ['network', 'description']);
  return parseWhitelistEntry({
    id: previous?.id ?? randomBytes(12).toString('hex'),
    network: row.network,
    description: row.description ?? '',
    createdAt: previous?.createdAt ?? new Date().toISOString(),
  });
}

export function parsePolicy(input: unknown): FirewallPolicy {
  const value = firewallObject(input, Object.keys(defaultPolicy()));
  const { enabled, ipv4, ipv6, banSeconds, threshold } = value;
  firewallRequire(
    typeof enabled === 'boolean' &&
      typeof ipv4 === 'boolean' &&
      typeof ipv6 === 'boolean' &&
      (!enabled || ipv4 || ipv6),
    'invalid-firewall-protocols',
  );
  firewallRequire(
    integer(banSeconds, 60, 90 * 24 * 60 * 60) && integer(threshold, 1, 100),
    'invalid-firewall-ban-policy',
  );
  const publicPorts = ports(value.publicPorts);
  const restrictedPorts = ports(value.restrictedPorts);
  firewallRequire(
    publicPorts.every((port) => !restrictedPorts.includes(port)),
    'overlapping-firewall-ports',
  );
  firewallRequire(
    Array.isArray(value.whitelist) && value.whitelist.length <= 512,
    'invalid-firewall-whitelist',
  );
  const whitelist = value.whitelist.map(parseWhitelistEntry);
  firewallRequire(
    publicPorts.length * 2 + restrictedPorts.length * whitelist.length <= 128,
    'firewall-supporting-rule-budget-exceeded',
  );
  firewallRequire(
    new Set(whitelist.map((entry) => entry.id)).size === whitelist.length &&
      new Set(whitelist.map((entry) => entry.network)).size === whitelist.length,
    'duplicate-firewall-whitelist-entry',
  );
  return { enabled, ipv4, ipv6, publicPorts, restrictedPorts, banSeconds, threshold, whitelist };
}

export function policyEdit(existing: FirewallPolicy, input: unknown): FirewallPolicy {
  const fields = Object.keys(defaultPolicy()).filter((key) => key !== 'whitelist');
  return parsePolicy({ ...existing, ...firewallObject(input, fields) });
}

export function firewallWhitelisted(policy: FirewallPolicy, address: string): boolean {
  const candidate = networkAddress(address, false);
  return policy.whitelist.some((entry) =>
    containsAddress(networkAddress(entry.network), candidate),
  );
}

function permitsSsh(policy: FirewallPolicy, address: string, port: number): boolean {
  const target = networkAddress(address, false);
  return (
    !policy.enabled ||
    !(target.family === 4 ? policy.ipv4 : policy.ipv6) ||
    policy.publicPorts.includes(port) ||
    (policy.restrictedPorts.includes(port) && firewallWhitelisted(policy, address))
  );
}

export function authorizePolicyChange(
  previous: FirewallPolicy,
  target: FirewallPolicy,
  origin: { sshConnection?: string; sshSessionUnverified?: boolean; web?: boolean },
): void {
  firewallRequire(
    !target.enabled || !origin.sshSessionUnverified,
    'firewall-ssh-session-cannot-be-verified',
  );

  if (origin.sshConnection && target.enabled) {
    const fields = origin.sshConnection.split(' ');
    const [address, source, destination, port] = fields;
    firewallRequire(
      fields.length === 4 && /^\d{1,5}$/.test(source) && /^\d{1,5}$/.test(port),
      'invalid-firewall-ssh-session',
    );
    networkAddress(destination, false);
    firewallRequire(
      permitsSsh(target, address, Number(port)),
      'firewall-would-lock-out-ssh-session',
    );
  }

  if (origin.web && target.enabled) {
    firewallRequire(
      target.publicPorts.includes(80) && target.publicPorts.includes(443),
      'firewall-would-lock-out-web-administration',
    );
    firewallRequire(
      !previous.whitelist.length || target.whitelist.length > 0,
      'firewall-would-remove-last-management-network',
    );
  }
}
