import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileLock, FileLockBusy } from '../../common/runtime/fileLock';
import { firewallRequire, networkAddress } from './address';
import {
  defaultPolicy,
  firewallDate,
  firewallObject,
  parsePolicy,
  type FirewallPolicy,
} from './policy';
import { networkIdentity, type NetworkIdentity } from './rules';
import type { ResolvedAddress } from './networkDiscovery';

export type FirewallEventKind =
  'blocked' | 'automatic-ban' | 'manual-ban' | 'unban' | 'whitelist' | 'configuration';
export const firewallEvents: readonly FirewallEventKind[] = [
  'blocked',
  'automatic-ban',
  'manual-ban',
  'unban',
  'whitelist',
  'configuration',
];

export interface FirewallEvent {
  id: string;
  at: string;
  kind: FirewallEventKind;
  address?: string;
  port?: number;
  source: 'nftables' | 'fail2ban' | 'operator';
  details?: string;
}

export interface FirewallBan {
  address: string;
  createdAt: string;
  expiresAt: string;
  source: FirewallEvent['source'];
  reason: 'closed-port' | 'ssh-authentication' | 'operator';
  port?: number;
}

export interface FirewallState {
  format: 'system-bootstrapper-firewall-state-v1';
  desired: FirewallPolicy;
  active?: FirewallPolicy;
  network: NetworkIdentity;
  resolved: ResolvedAddress[];
  bans: FirewallBan[];
  sshTickets: { address: string; createdAt: string }[];
  events: FirewallEvent[];
  history: string[];
  historicalEvents: number;
  historyTruncated: boolean;
  kernelPackets: number;
  previousPackets: number;
  logCursor?: string;
  checkedAt?: string;
  applying?: boolean;
}

export const maxBans = 2 * 65536;
const maxEvents = 15000;
const maxHistory = 100000;
const maxStateBytes = 48 * 1024 ** 2;
const stateName = 'state.json';

export function firewallDigest(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function timestamp(value: unknown): string {
  firewallRequire(firewallDate(value), 'invalid-firewall-timestamp');
  return value;
}

function counter(value: unknown): number {
  firewallRequire(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    'invalid-firewall-counter',
  );
  return value;
}

function address(value: unknown): string {
  return networkAddress(value, false).address;
}

function portNumber(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  firewallRequire(
    typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535,
    'invalid-firewall-event-port',
  );
  return value;
}

function source(value: unknown): FirewallEvent['source'] {
  firewallRequire(
    value === 'nftables' || value === 'fail2ban' || value === 'operator',
    'invalid-firewall-event-source',
  );
  return value;
}

function array(input: unknown, maximum: number): unknown[] {
  firewallRequire(Array.isArray(input) && input.length <= maximum, 'invalid-firewall-state-array');
  return input;
}

export function validBan(value: unknown): FirewallBan {
  const row = firewallObject(value);
  const { reason } = row;
  firewallRequire(
    reason === 'closed-port' || reason === 'ssh-authentication' || reason === 'operator',
    'invalid-firewall-ban-reason',
  );
  const createdAt = timestamp(row.createdAt),
    expiresAt = timestamp(row.expiresAt);
  firewallRequire(Date.parse(expiresAt) > Date.parse(createdAt), 'invalid-firewall-ban-expiration');
  return {
    address: address(row.address),
    createdAt,
    expiresAt,
    source: source(row.source),
    reason,
    port: portNumber(row.port),
  };
}

export function validEvent(value: unknown): FirewallEvent {
  const row = firewallObject(value);
  const { id, kind, details } = row;
  firewallRequire(
    typeof id === 'string' &&
      /^[a-f0-9]{24,64}$/.test(id) &&
      firewallEvents.includes(kind as FirewallEventKind) &&
      (details === undefined ||
        (typeof details === 'string' && details.length <= 160 && !/[\x00-\x1f\x7f]/.test(details))),
    'invalid-firewall-event',
  );
  return {
    id,
    kind: kind as FirewallEventKind,
    at: timestamp(row.at),
    source: source(row.source),
    address: row.address === undefined ? undefined : address(row.address),
    port: portNumber(row.port),
    details,
  };
}

export const defaultFirewallState = (): FirewallState => ({
  format: 'system-bootstrapper-firewall-state-v1',
  desired: defaultPolicy(),
  network: { interfaces: [], self: [] },
  resolved: [],
  bans: [],
  sshTickets: [],
  events: [],
  history: [],
  historicalEvents: 0,
  historyTruncated: false,
  kernelPackets: 0,
  previousPackets: 0,
});

function decodeState(input: unknown): FirewallState {
  const row = firewallObject(input);
  firewallRequire(
    row.format === 'system-bootstrapper-firewall-state-v1' &&
      typeof row.historyTruncated === 'boolean' &&
      (row.applying === undefined || row.applying === true) &&
      (row.logCursor === undefined ||
        (typeof row.logCursor === 'string' && /^[a-z0-9;=\-]{1,240}$/i.test(row.logCursor))),
    'invalid-firewall-state',
  );
  const detected = firewallObject(row.network);
  const interfaces = array(detected.interfaces, 64);
  firewallRequire(
    interfaces.every((name): name is string => typeof name === 'string'),
    'invalid-firewall-interface',
  );
  const self = array(detected.self, 256).map(address);
  const resolved = array(row.resolved, 16).map((entry) => {
    const value = firewallObject(entry);
    firewallRequire(
      typeof value.host === 'string' && /^[a-z0-9.-]{1,253}$/.test(value.host),
      'invalid-firewall-resolver-state',
    );
    return {
      host: value.host,
      addresses: array(value.addresses, 256).map(address),
      observedAt: timestamp(value.observedAt),
    };
  });
  return {
    format: row.format,
    desired: parsePolicy(row.desired),
    active: row.active === undefined ? undefined : parsePolicy(row.active),
    network: networkIdentity({ interfaces, self }),
    resolved,
    bans: array(row.bans, maxBans).map(validBan),
    sshTickets: array(row.sshTickets ?? [], maxBans).map((value) => {
      const ticket = firewallObject(value);
      return { address: address(ticket.address), createdAt: timestamp(ticket.createdAt) };
    }),
    events: array(row.events, maxEvents).map(validEvent),
    history: array(row.history, maxHistory).map(address),
    historicalEvents: counter(row.historicalEvents),
    historyTruncated: row.historyTruncated,
    kernelPackets: counter(row.kernelPackets),
    previousPackets: counter(row.previousPackets),
    logCursor: row.logCursor as string | undefined,
    checkedAt: row.checkedAt === undefined ? undefined : timestamp(row.checkedAt),
    applying: row.applying === true ? true : undefined,
  };
}

export function firewallEvent(
  state: FirewallState,
  value: Omit<FirewallEvent, 'id' | 'at'>,
  now = Date.now(),
): void {
  appendFirewallEvents(state, [
    { ...value, at: new Date(now).toISOString(), id: randomBytes(12).toString('hex') },
  ]);
}

export function appendFirewallEvents(state: FirewallState, incoming: FirewallEvent[]): void {
  const known = new Set(state.events.map((event) => event.id));
  const addresses = new Set(state.history);
  for (const event of incoming) {
    if (known.has(event.id)) {
      continue;
    }

    known.add(event.id);
    state.events.push(event);

    if (event.kind === 'automatic-ban' || event.kind === 'manual-ban') {
      state.historicalEvents += 1;

      if (event.address && addresses.size < maxHistory) {
        addresses.add(event.address);
      } else if (event.address && !addresses.has(event.address)) {
        state.historyTruncated = true;
      }
    }
  }
  state.history = [...addresses];
  state.events = state.events.slice(-maxEvents);
}

export class FirewallStore {
  readonly directory: string;
  readonly filename: string;

  constructor(readonly state: string) {
    this.directory = path.join(state, '.firewall');
    this.filename = path.join(this.directory, stateName);
  }

  private prepare(): void {
    firewallRequire(
      path.isAbsolute(this.state) &&
        fs.realpathSync(this.state) === this.state &&
        fs.lstatSync(this.state).isDirectory(),
      'unsafe-firewall-state-directory',
    );
    const previous = fs.lstatSync(this.directory, { throwIfNoEntry: false });

    if (!previous) {
      fs.mkdirSync(this.directory, { mode: 0o700 });
    }

    const directory = fs.lstatSync(this.directory);
    firewallRequire(
      directory.isDirectory() &&
        !directory.isSymbolicLink() &&
        directory.uid === 0 &&
        (directory.mode & 0o077) === 0,
      'unsafe-firewall-state-directory',
    );
  }

  locked<T>(action: () => T, waitMilliseconds?: number): T {
    this.prepare();
    let release: () => void;
    try {
      release = fileLock(
        path.join(this.directory, 'state.lock'),
        waitMilliseconds === undefined,
        waitMilliseconds,
      );
    } catch (error) {
      if (error instanceof FileLockBusy) {
        throw Error('firewall-state-busy');
      }

      throw error;
    }
    try {
      return action();
    } finally {
      release();
    }
  }

  read(): FirewallState {
    const stat = fs.lstatSync(this.filename, { throwIfNoEntry: false });

    if (!stat) {
      return defaultFirewallState();
    }

    firewallRequire(
      fs.realpathSync(this.filename) === this.filename &&
        stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === 0 &&
        (stat.mode & 0o077) === 0 &&
        stat.size <= maxStateBytes,
      'unsafe-firewall-state',
    );
    const descriptor = fs.openSync(this.filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const observed = fs.fstatSync(descriptor);
      firewallRequire(
        observed.dev === stat.dev && observed.ino === stat.ino && observed.size === stat.size,
        'firewall-state-changed',
      );
      return decodeState(JSON.parse(fs.readFileSync(descriptor, 'utf8')));
    } finally {
      fs.closeSync(descriptor);
    }
  }

  write(state: FirewallState): void {
    const pending = path.join(this.directory, '.pending-' + randomBytes(12).toString('hex'));
    const content = JSON.stringify(state) + '\n';
    firewallRequire(Buffer.byteLength(content) <= maxStateBytes, 'firewall-state-capacity');
    fs.writeFileSync(pending, content, { flag: 'wx', flush: true, mode: 0o600 });
    try {
      fs.renameSync(pending, this.filename);
      const descriptor = fs.openSync(
        this.directory,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY,
      );
      try {
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
    } finally {
      fs.rmSync(pending, { force: true });
    }
  }
}
