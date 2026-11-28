import { isDeepStrictEqual } from 'node:util';
import { firewallRequire, networkAddress } from './address';
import { FirewallKernel, type KernelStatus } from './kernel';
import { FirewallLayers } from './layers';
import { FirewallJournal } from './events';
import { FirewallNetworkDiscovery } from './networkDiscovery';
import {
  authorizePolicyChange,
  defaultPolicy,
  firewallDate,
  firewallObject,
  firewallWhitelisted,
  parsePolicy,
  policyEdit,
  whitelistEntry,
  type FirewallPolicy,
} from './policy';
import { renderFirewall } from './rules';
import {
  appendFirewallEvents,
  firewallDigest,
  firewallEvent,
  firewallEvents,
  FirewallStore,
  type FirewallBan,
  type FirewallEvent,
  type FirewallState,
} from './state';

export const firewallOperations = [
  'status',
  'stats',
  'show',
  'set',
  'verify',
  'apply',
  'reset',
  'banned',
  'ban',
  'unban',
  'whitelist',
  'allow',
  'edit',
  'remove',
  'logs',
] as const;
export type FirewallOperation = (typeof firewallOperations)[number];
export type FirewallOrigin = {
  sshConnection?: string;
  sshSessionUnverified?: boolean;
  web?: boolean;
};

const mutations = new Set<string>([
  'set',
  'apply',
  'reset',
  'ban',
  'unban',
  'allow',
  'edit',
  'remove',
]);
const readOnly = new Set(['show', 'verify', 'whitelist', 'logs', 'status', 'stats', 'banned']);
const initialWindow = 24 * 60 * 60 * 1000;

export interface FirewallOverview {
  enabled: boolean;
  installed: boolean;
  state: 'active' | 'inactive' | 'incomplete';
  support: ReturnType<FirewallLayers['status']>;
  policy: FirewallPolicy;
  staged: boolean;
  statistics: {
    blockedPackets: number;
    uniqueBlocked: number;
    activeBans: number;
    historicalBanEvents: number;
    historicalUniqueBans: number;
    historyTruncated: boolean;
    whitelistEntries: number;
  };
}

function expiry(ban: FirewallBan, now: number): number {
  return Math.ceil((Date.parse(ban.expiresAt) - now) / 1000);
}

function filters(input: unknown) {
  const row = firewallObject(input ?? {}, ['address', 'port', 'kind', 'from', 'to']);
  const address =
    row.address === undefined ? undefined : networkAddress(row.address, false).address;
  firewallRequire(
    row.port === undefined ||
      (typeof row.port === 'number' &&
        Number.isInteger(row.port) &&
        row.port > 0 &&
        row.port <= 65535),
    'invalid-firewall-event-port',
  );
  firewallRequire(
    row.kind === undefined || firewallEvents.includes(row.kind as FirewallEvent['kind']),
    'invalid-firewall-event',
  );
  firewallRequire(
    (row.from === undefined || firewallDate(row.from)) &&
      (row.to === undefined || firewallDate(row.to)) &&
      (!(row.from && row.to) || String(row.from) <= String(row.to)),
    'invalid-firewall-event-time',
  );
  return (event: FirewallEvent) =>
    (!address || event.address === address) &&
    (row.port === undefined || event.port === row.port) &&
    (row.kind === undefined || event.kind === row.kind) &&
    (row.from === undefined || event.at >= String(row.from)) &&
    (row.to === undefined || event.at <= String(row.to));
}

/** All native policy application and persistence stays on the selected privileged host. */
export class FirewallService {
  constructor(
    readonly store: FirewallStore,
    readonly kernel: FirewallKernel,
    readonly discovery: FirewallNetworkDiscovery,
    readonly layers: FirewallLayers,
    readonly journal: FirewallJournal,
    readonly now = Date.now,
  ) {}

  execute(
    operation: FirewallOperation,
    input?: unknown,
    origin: FirewallOrigin = {},
    waitMilliseconds?: number,
  ): unknown {
    firewallRequire(firewallOperations.includes(operation), 'invalid-firewall-operation');

    if (readOnly.has(operation)) {
      const state = this.store.read();
      switch (operation) {
        case 'verify': {
          const policy = input === undefined ? state.desired : parsePolicy(input);
          return { valid: true, policy, sha256: firewallDigest(policy) };
        }
        case 'show':
          return {
            desired: state.desired,
            active: state.active,
            applying: state.applying ?? false,
          };
        case 'whitelist':
          return state.desired.whitelist;
        case 'logs':
          return state.events.filter(filters(input));
        case 'status':
        case 'stats':
        case 'banned': {
          const current = this.kernel.inspect(this.now);
          state.bans = this.presentBans(state, current, this.now());

          if (operation === 'banned') {
            return state.bans;
          }

          const overview = this.overview(state, current);
          return operation === 'stats' ? overview.statistics : overview;
        }
      }
    }

    return this.store.locked(() => {
      const state = this.store.read();
      let current = this.kernel.inspect(this.now);

      if (state.applying && mutations.has(operation) && operation !== 'apply') {
        throw Error('firewall-interrupted-apply-requires-reconciliation');
      }

      if (operation === 'apply') {
        return this.activate(state, state.desired, current, origin);
      }

      if (operation === 'set' || operation === 'reset') {
        const next = operation === 'reset' ? defaultPolicy() : policyEdit(state.desired, input);
        authorizePolicyChange(state.active ?? state.desired, next, origin);
        state.desired = next;
        firewallEvent(
          state,
          { kind: 'configuration', source: 'operator', details: 'Policy staged' },
          this.now(),
        );
        this.store.write(state);
        return { desired: next, sha256: firewallDigest(next) };
      }

      if (operation === 'allow' || operation === 'edit' || operation === 'remove') {
        return this.updateWhitelist(operation, input, state, current, origin);
      }

      firewallRequire(current.present && state.active, 'firewall-is-not-installed');
      this.collect(state, current, this.now());
      current = this.kernel.inspect(this.now);

      if (operation === 'ban') {
        const { address: raw } = firewallObject(input, ['address']);
        const address = networkAddress(raw, false).address;
        firewallRequire(!origin.sshSessionUnverified, 'firewall-ssh-session-cannot-be-verified');

        if (origin.sshConnection) {
          const client = networkAddress(origin.sshConnection.split(' ')[0], false).address;
          firewallRequire(client !== address, 'firewall-would-ban-ssh-session');
        }

        firewallRequire(
          !state.network.self.includes(address) && !firewallWhitelisted(state.active, address),
          'firewall-address-is-exempt',
        );
        const existing = state.bans.find((ban) => ban.address === address);

        if (existing) {
          return existing;
        }

        const seconds = state.active.banSeconds;
        const now = this.kernel.ban(address, seconds, this.now);
        const ban: FirewallBan = {
          address,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + seconds * 1000).toISOString(),
          source: 'operator',
          reason: 'operator',
        };
        state.bans.push(ban);
        firewallEvent(state, { kind: 'manual-ban', source: 'operator', address }, now);
        this.store.write(state);
        return ban;
      }

      const { address: raw } = firewallObject(input, ['address']);
      const address = networkAddress(raw, false).address;
      this.unban(state, current, address);
      this.store.write(state);
      return { address, active: false };
    }, waitMilliseconds);
  }

  refresh(): FirewallOverview {
    return this.store.locked(() => {
      const state = this.store.read();
      const current = this.kernel.inspect(this.now);

      if (!current.present || state.applying) {
        return this.activate(state, state.active ?? state.desired, current, {});
      }

      const detected = this.discovery.discover(this.store.state, state.resolved, this.now());

      if (!isDeepStrictEqual(state.network, detected.network)) {
        firewallRequire(state.active, 'firewall-state-orphaned');
        this.kernel.apply(renderFirewall(state.active, detected.network, true));
      }

      state.network = detected.network;
      state.resolved = detected.resolved;

      if (state.active) {
        this.layers.syncJails(state.active, state.network.self);
      }

      this.collect(state, this.kernel.inspect(this.now), this.now());
      this.store.write(state);
      return this.overview(state, this.kernel.inspect(this.now));
    });
  }

  private activate(
    state: FirewallState,
    next: FirewallPolicy,
    current: KernelStatus,
    origin: FirewallOrigin,
  ) {
    authorizePolicyChange(state.active ?? state.desired, next, origin);
    firewallRequire(!this.kernel.legacyPresent?.(), 'firewall-reviewed-legacy-migration-required');
    this.layers.verifyCompatible();
    const observed = this.discovery.discover(this.store.state, state.resolved, this.now());
    const previous = state.active;
    const oldNetwork = state.network;

    if (current.present && previous && !state.applying) {
      this.collect(state, current, this.now());
    }

    state.applying = true;
    this.store.write(state);
    try {
      const transaction =
        !current.present && state.bans.length > 0
          ? () => renderFirewall(next, observed.network, false, state.bans, this.now())
          : renderFirewall(next, observed.network, current.present);
      this.kernel.apply(transaction);
      this.layers.apply(next);
      this.layers.syncJails(next, observed.network.self);
    } catch (error) {
      if (previous && this.kernel.inspect(this.now).present) {
        try {
          this.kernel.apply(renderFirewall(previous, oldNetwork, true));
          this.layers.apply(previous);
          this.layers.syncJails(previous, oldNetwork.self);
          state.applying = undefined;
          this.store.write(state);
        } catch (rollback) {
          throw new AggregateError([error, rollback], 'firewall-apply-and-rollback-failed', {
            cause: error,
          });
        }
      }

      throw error;
    }
    state.active = next;
    state.network = observed.network;
    state.resolved = observed.resolved;
    state.applying = undefined;
    const checked = this.kernel.inspect(this.now);
    this.collect(state, checked, this.now());
    firewallEvent(
      state,
      { kind: 'configuration', source: 'operator', details: 'Policy applied' },
      this.now(),
    );
    this.store.write(state);
    return this.overview(state, checked);
  }

  private updateWhitelist(
    operation: 'allow' | 'edit' | 'remove',
    input: unknown,
    state: FirewallState,
    current: KernelStatus,
    origin: FirewallOrigin,
  ) {
    const row = firewallObject(input, ['id', 'network', 'description']);
    const index = state.desired.whitelist.findIndex((entry) => entry.id === row.id);
    firewallRequire(
      operation === 'allow' ? row.id === undefined : index >= 0,
      'firewall-whitelist-entry-not-found',
    );
    const whitelist = state.desired.whitelist.slice();

    if (operation === 'remove') {
      whitelist.splice(index, 1);
    } else {
      const entry = whitelistEntry(
        { network: row.network, description: row.description },
        whitelist[index],
      );

      if (index >= 0) {
        whitelist[index] = entry;
      } else {
        whitelist.push(entry);
      }
    }

    const active = parsePolicy({ ...(state.active ?? state.desired), whitelist });
    const desired = parsePolicy({ ...state.desired, whitelist });
    authorizePolicyChange(state.active ?? state.desired, active, origin);
    const result = this.activate(state, active, current, origin);
    state.desired = desired;
    firewallEvent(state, { kind: 'whitelist', source: 'operator', details: operation }, this.now());
    this.store.write(state);
    return { whitelist, status: result };
  }

  private presentBans(state: FirewallState, current: KernelStatus, now: number): FirewallBan[] {
    const existing = new Map(state.bans.map((ban) => [ban.address, ban]));

    if (!current.present) {
      return state.bans.filter((ban) => expiry(ban, now) > 0);
    }

    return current.bans.map(
      (ban) =>
        existing.get(ban.address) ?? {
          ...ban,
          source: 'nftables',
          reason: 'closed-port',
        },
    );
  }

  private collect(state: FirewallState, current: KernelStatus, now: number): void {
    const policy = state.active;

    if (!policy || !current.present) {
      return;
    }

    if (current.packets < state.kernelPackets) {
      state.previousPackets += state.kernelPackets;
    }

    state.kernelPackets = current.packets;
    const remembered = new Map(
      state.bans.filter((ban) => expiry(ban, now) > 0).map((ban) => [ban.address, ban]),
    );
    const observed = new Set(current.bans.map((ban) => ban.address));
    const exempt = (address: string) =>
      state.network.self.includes(address) || firewallWhitelisted(policy, address);
    let journal: FirewallEvent[] = [];
    try {
      const reading = this.journal.read(state.logCursor, now - initialWindow);
      state.logCursor = reading.cursor;
      journal = reading.events;
    } catch {
      // The persistent counters and active set remain available if journald is absent.
    }
    appendFirewallEvents(
      state,
      journal.filter((row) => row.kind === 'blocked'),
    );
    const observedPorts = new Map(
      journal
        .filter((row) => row.kind === 'automatic-ban' && row.address)
        .map((row) => [row.address, row.port]),
    );
    const byAddress = new Map<string, FirewallBan>();
    for (const ban of current.bans) {
      if (exempt(ban.address)) {
        this.unban(state, current, ban.address, false);
        continue;
      }

      const prior = remembered.get(ban.address);
      byAddress.set(
        ban.address,
        prior ?? {
          ...ban,
          source: 'nftables',
          reason: 'closed-port',
          port: observedPorts.get(ban.address),
        },
      );
    }
    const knownTickets = new Map(state.sshTickets.map((item) => [item.address, item.createdAt]));
    const observedTickets = new Map<string, string>();
    for (const ban of this.layers.bans()) {
      if (exempt(ban.address)) {
        this.layers.unban(ban.address);
        continue;
      }

      observedTickets.set(ban.address, ban.createdAt);

      if (
        !byAddress.has(ban.address) &&
        knownTickets.get(ban.address) !== ban.createdAt &&
        this.kernel.banUntil(ban, () => this.now())
      ) {
        byAddress.set(ban.address, remembered.get(ban.address) ?? ban);
      }
    }
    for (const ban of byAddress.values()) {
      if (
        !remembered.has(ban.address) &&
        (observed.has(ban.address) || ban.source === 'fail2ban')
      ) {
        firewallEvent(
          state,
          { kind: 'automatic-ban', source: ban.source, address: ban.address, port: ban.port },
          now,
        );
      }
    }
    state.bans = [...byAddress.values()];
    state.sshTickets = [...observedTickets].map(([address, createdAt]) => ({ address, createdAt }));
    state.checkedAt = new Date(now).toISOString();
  }

  private unban(state: FirewallState, current: KernelStatus, address: string, audit = true) {
    this.layers.unban(address);

    if (current.bans.some((ban) => ban.address === address)) {
      try {
        this.kernel.unban(address);
      } catch (error) {
        if (this.kernel.inspect(this.now).bans.some((ban) => ban.address === address)) {
          throw error;
        }
      }
    }

    state.bans = state.bans.filter((ban) => ban.address !== address);

    if (audit) {
      firewallEvent(state, { kind: 'unban', source: 'operator', address }, this.now());
    }
  }

  private overview(state: FirewallState, current: KernelStatus): FirewallOverview {
    const policy = state.active ?? state.desired;
    return {
      enabled: policy.enabled,
      installed: current.present,
      state: state.applying
        ? 'incomplete'
        : current.present && policy.enabled
          ? 'active'
          : 'inactive',
      support: this.layers.status(),
      policy,
      staged: !isDeepStrictEqual(state.active, state.desired),
      statistics: {
        blockedPackets: state.previousPackets + current.packets,
        uniqueBlocked: new Set(current.blocked).size,
        activeBans: state.bans.filter((ban) => expiry(ban, this.now()) > 0).length,
        historicalBanEvents: state.historicalEvents,
        historicalUniqueBans: state.history.length,
        historyTruncated: state.historyTruncated,
        whitelistEntries: policy.whitelist.length,
      },
    };
  }
}
