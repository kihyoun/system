import { isIP } from 'node:net';

export interface NetworkAddress {
  family: 4 | 6;
  address: string;
  prefix: number;
  cidr: string;
  value: bigint;
}

export function firewallRequire(value: unknown, code: string): asserts value {
  if (!value) {
    throw Error(code);
  }
}

function numericAddress(address: string, family: 4 | 6): bigint {
  if (family === 4) {
    return address.split('.').reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  }

  const canonical = new URL('http://[' + address + ']').hostname.slice(1, -1);
  const sections = canonical.split('::');
  const head = sections[0] ? sections[0].split(':') : [];
  const tail = sections[1] ? sections[1].split(':') : [];
  const groups = [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  return groups.reduce((value, group) => (value << 16n) | BigInt('0x' + group), 0n);
}

function formatAddress(value: bigint, family: 4 | 6): string {
  if (family === 4) {
    return [24n, 16n, 8n, 0n].map((shift) => String((value >> shift) & 255n)).join('.');
  }

  const groups = Array.from({ length: 8 }, (_, index) =>
    ((value >> BigInt((7 - index) * 16)) & 65535n).toString(16),
  );
  return new URL('http://[' + groups.join(':') + ']').hostname.slice(1, -1);
}

export function networkAddress(value: unknown, allowPrefix = true): NetworkAddress {
  firewallRequire(
    typeof value === 'string' && value.length <= 64 && !value.includes('%'),
    'invalid-firewall-address',
  );
  const fields = value.split('/');
  const [host, text] = fields;
  const family = isIP(host);
  firewallRequire(
    (family === 4 || family === 6) && fields.length <= (allowPrefix ? 2 : 1),
    'invalid-firewall-address',
  );
  const bits = family === 4 ? 32 : 128;
  const prefix = text === undefined ? bits : Number(text);
  firewallRequire(
    (text === undefined || /^(?:0|[1-9][0-9]{0,2})$/.test(text)) &&
      Number.isInteger(prefix) &&
      prefix >= 0 &&
      prefix <= bits,
    'invalid-firewall-prefix',
  );
  const shift = BigInt(bits - prefix);
  const network = (numericAddress(host, family) >> shift) << shift;
  const address = formatAddress(network, family);
  return {
    family,
    address,
    prefix,
    value: network,
    cidr: prefix === bits ? address : address + '/' + prefix,
  };
}

export function containsAddress(network: NetworkAddress, candidate: NetworkAddress): boolean {
  const bits = network.family === 4 ? 32 : 128;
  const shift = BigInt(bits - network.prefix);
  return network.family === candidate.family && network.value >> shift === candidate.value >> shift;
}
