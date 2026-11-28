import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { firewallRequire, networkAddress } from './address';
import { firewallObject } from './policy';
import {
  banCommand,
  banUntilCommand,
  firewallOwner,
  firewallSetCapacity,
  firewallTable,
  type KernelBan,
} from './rules';

type Row = Record<string, unknown>;
export interface ObservedBan {
  address: string;
  createdAt: string;
  expiresAt: string;
}
export interface KernelStatus {
  present: boolean;
  packets: number;
  blocked: string[];
  bans: ObservedBan[];
}

function rows(value: string): Row[] {
  const report = firewallObject(JSON.parse(value));
  firewallRequire(Array.isArray(report.nftables), 'unrecognized-firewall-kernel-response');
  return report.nftables.map((row) => firewallObject(row));
}

function setRows(value: Row[], name: string, family: 4 | 6) {
  const found = value.filter((row) => row.set && firewallObject(row.set).name === name);
  firewallRequire(found.length === 1, 'firewall-kernel-set-unconfirmed');
  const set = firewallObject(found[0].set);
  const expected = family === 4 ? 'ipv4_addr' : 'ipv6_addr';
  firewallRequire(
    set.family === 'inet' &&
      set.table === firewallTable &&
      set.type === expected &&
      set.size === firewallSetCapacity,
    'firewall-kernel-set-identity-changed',
  );
  const values = set.elem ?? [];
  firewallRequire(
    Array.isArray(values) && values.length <= firewallSetCapacity,
    'firewall-kernel-set-overflow',
  );
  return values.map((entry) => {
    const element = firewallObject(firewallObject(entry).elem);
    const { val, timeout, expires } = element;
    const ip = networkAddress(val, false);
    firewallRequire(
      ip.family === family &&
        typeof expires === 'number' &&
        typeof timeout === 'number' &&
        Number.isSafeInteger(expires) &&
        Number.isSafeInteger(timeout) &&
        expires >= 0 &&
        timeout > 0 &&
        expires <= timeout,
      'invalid-firewall-kernel-element',
    );
    return { address: ip.address, timeout, expires };
  });
}

export class FirewallKernel {
  constructor(readonly process: ProcessRunner = nativeProcess) {}

  private command(args: string[], input?: string) {
    return this.process.run('nft', args, { input, timeout: 15000, maxBuffer: 32 * 1024 ** 2 })
      .stdout;
  }

  legacyPresent(): boolean {
    const known = ['portguard', 'f2b-ssh-protection', 'f2b-portguard'];
    return rows(this.command(['-j', 'list', 'tables'])).some((row) => {
      if (!row.table) {
        return false;
      }

      const table = firewallObject(row.table);
      return table.family === 'inet' && known.includes(String(table.name));
    });
  }

  inspect(clock: (() => number) | number = Date.now): KernelStatus {
    const all = rows(this.command(['-j', 'list', 'tables']));
    const names = all.flatMap((row) => (row.table ? [firewallObject(row.table)] : []));
    const own = names.filter((row) => row.family === 'inet' && row.name === firewallTable);

    if (!own.length) {
      return { present: false, packets: 0, blocked: [], bans: [] };
    }

    firewallRequire(own.length === 1, 'firewall-kernel-table-identity-changed');
    // The table reports relative lifetimes at this read, after the separate inventory.
    const now = typeof clock === 'number' ? clock : clock();
    const report = rows(this.command(['-j', 'list', 'table', 'inet', firewallTable]));
    const table = report.find((row) => row.table);
    firewallRequire(
      table && firewallObject(table.table).comment === firewallOwner,
      'foreign-firewall-kernel-table',
    );
    const counterRow = report.find(
      (row) => row.counter && firewallObject(row.counter).name === 'blocked',
    );
    const counter = firewallObject(counterRow?.counter);
    firewallRequire(
      counter.family === 'inet' &&
        counter.table === firewallTable &&
        typeof counter.packets === 'number' &&
        Number.isSafeInteger(counter.packets) &&
        counter.packets >= 0,
      'firewall-kernel-counter-unconfirmed',
    );

    for (const [name, type] of [
      ['outside', 'ifname'],
      ['public', 'inet_service'],
      ['restricted', 'inet_service'],
      ['trusted4', 'ipv4_addr'],
      ['trusted6', 'ipv6_addr'],
      ['self4', 'ipv4_addr'],
      ['self6', 'ipv6_addr'],
    ]) {
      firewallRequire(
        report.some((row) => {
          if (!row.set) {
            return false;
          }

          const set = firewallObject(row.set);
          return (
            set.family === 'inet' &&
            set.table === firewallTable &&
            set.name === name &&
            set.type === type
          );
        }),
        'firewall-kernel-set-identity-changed',
      );
    }
    const base = report.find((row) => {
      if (!row.chain) {
        return false;
      }

      return firewallObject(row.chain).name === 'ingress';
    });
    const ingress = firewallObject(base?.chain);
    firewallRequire(
      ingress.family === 'inet' &&
        ingress.table === firewallTable &&
        ingress.type === 'filter' &&
        ingress.hook === 'prerouting' &&
        ingress.prio === -150 &&
        ingress.policy === 'accept',
      'firewall-kernel-hook-identity-changed',
    );
    const bans = ([4, 6] as const).flatMap((family) =>
      setRows(report, 'banned' + family, family)
        .filter((ban) => ban.expires > 0)
        .map((ban) => ({
          address: ban.address,
          createdAt: new Date(now - (ban.timeout - ban.expires) * 1000).toISOString(),
          expiresAt: new Date(now + ban.expires * 1000).toISOString(),
        })),
    );
    const blocked = ([4, 6] as const).flatMap((family) =>
      setRows(report, 'seen' + family, family).map((row) => row.address),
    );
    return { present: true, packets: counter.packets, blocked, bans };
  }

  apply(transaction: string | (() => string)): void {
    const render = typeof transaction === 'string' ? () => transaction : transaction;
    this.command(['-c', '-f', '-'], render());
    this.command(['-f', '-'], render());
  }

  ban(address: string, seconds: number, clock = Date.now): number {
    const transaction = banCommand('add', address, seconds);
    this.command(['-c', '-f', '-'], transaction);
    const dispatchedAt = clock();
    this.command(['-f', '-'], transaction);
    return dispatchedAt;
  }

  banUntil(ban: KernelBan, now: () => number): boolean {
    const check = banUntilCommand(ban, now());

    if (!check) {
      return false;
    }

    this.command(['-c', '-f', '-'], check);
    // The check can consume part or all of the ticket's remaining lifetime.
    const write = banUntilCommand(ban, now());

    if (!write) {
      return false;
    }

    this.command(['-f', '-'], write);
    return true;
  }

  unban(address: string): void {
    this.apply(banCommand('delete', address));
  }
}
