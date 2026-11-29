import fs from 'node:fs';
import path from 'node:path';
import { firewallRequire, networkAddress } from './address';
import { firewallObject } from './policy';

export const firewallDefinitionsDirectory = 'infrastructure/firewall';
export const firewallDefinitionFiles = ['nftables.json', 'ufw.json'] as const;
type DefinitionFile = (typeof firewallDefinitionFiles)[number];
type Token = 'FAMILY' | 'IP' | 'DHCP_REPLY' | 'BAN' | 'LIMITER' | 'ATTEMPTS' | 'BAN_SECONDS';
const tokenPattern = /%([A-Z_]+)%/g;

export function renderFirewallExpression(value: string, bindings: Partial<Record<Token, string>>) {
  return value.replace(tokenPattern, (_, key: Token) => {
    const replacement = bindings[key];
    firewallRequire(replacement !== undefined, 'unbound-firewall-rule-placeholder');
    return replacement;
  });
}

function definitionBytes(directory: string, name: DefinitionFile): Buffer {
  const filename = path.join(directory, name);
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    firewallRequire(
      stat.isFile() && stat.size > 0 && stat.size <= 8192,
      'unsafe-firewall-definition',
    );
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function expression(value: unknown, tokens: readonly Token[]): string {
  firewallRequire(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 512 &&
      !/[^ -~]|[;#\\]/.test(value) &&
      !value
        .replace(tokenPattern, (token, key: Token) => (tokens.includes(key) ? '' : token))
        .includes('%'),
    'invalid-firewall-rule-expression',
  );
  return value;
}

function expressions(value: unknown, tokens: readonly Token[]): string[] {
  firewallRequire(
    Array.isArray(value) && value.length > 0 && value.length <= 64,
    'invalid-firewall-rule-section',
  );
  return value.map((line) => expression(line, tokens));
}

function parseNftables(input: unknown) {
  const value = firewallObject(input, [
    'hook',
    'outside',
    'local',
    'reject',
    'dhcpReply',
    'attemptLimiter',
    'ban',
  ]);
  const dhcp = firewallObject(value.dhcpReply, ['4', '6']);
  const family = ['FAMILY', 'IP'] as const;
  return {
    hook: expressions(value.hook, family),
    outside: expressions(value.outside, [...family, 'DHCP_REPLY', 'BAN']),
    local: expressions(value.local, family),
    reject: expressions(value.reject, family),
    dhcpReply: { 4: expression(dhcp[4], []), 6: expression(dhcp[6], []) },
    attemptLimiter: expression(value.attemptLimiter, [...family, 'ATTEMPTS']),
    ban: expression(value.ban, [...family, 'LIMITER', 'BAN_SECONDS']),
  };
}

type Protocol = 'tcp' | 'udp';

function protocols(value: unknown, allowed: readonly Protocol[]): Protocol[] {
  firewallRequire(
    Array.isArray(value) &&
      value.length > 0 &&
      value.every((protocol) => allowed.includes(protocol)) &&
      new Set(value).size === value.length,
    'invalid-firewall-ufw-protocols',
  );
  return value;
}

function allSource(network: unknown, family: 4 | 6): string {
  const address = networkAddress(network);
  firewallRequire(
    address.family === family && address.prefix === 0 && address.cidr === network,
    'invalid-firewall-ufw-family',
  );
  return address.cidr;
}

function parseUfw(input: unknown) {
  const value = firewallObject(input, ['publicProtocols', 'trustedProtocols', 'allSources']);
  const sources = firewallObject(value.allSources, ['4', '6']);
  return {
    publicProtocols: protocols(value.publicProtocols, ['tcp', 'udp']),
    trustedProtocols: protocols(value.trustedProtocols, ['tcp']),
    allSources: { 4: allSource(sources[4], 4), 6: allSource(sources[6], 6) },
  };
}

let nftables: ReturnType<typeof parseNftables> | undefined;
let ufw: ReturnType<typeof parseUfw> | undefined;

export function firewallNftables() {
  return (nftables ??= parseNftables(
    JSON.parse(definitionBytes(__dirname, 'nftables.json').toString('utf8')),
  ));
}

export function firewallUfw() {
  return (ufw ??= parseUfw(JSON.parse(definitionBytes(__dirname, 'ufw.json').toString('utf8'))));
}

export function stageFirewallDefinitions(source: string, destination: string): void {
  const files = firewallDefinitionFiles.map((name) => {
    const bytes = definitionBytes(source, name);
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    const parse = name === 'nftables.json' ? parseNftables : parseUfw;
    parse(value);
    return { name, bytes };
  });
  const temporary = fs.mkdtempSync(path.join(destination, '.firewall-definitions-'));
  try {
    for (const { name, bytes } of files) {
      fs.writeFileSync(path.join(temporary, name), bytes, { flag: 'wx', mode: 0o644 });
    }
    for (const { name } of files) {
      fs.renameSync(path.join(temporary, name), path.join(destination, name));
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
