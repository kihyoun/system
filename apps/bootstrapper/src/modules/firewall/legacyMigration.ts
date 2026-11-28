import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { firewallRequire, networkAddress } from './address';
import {
  firewallObject,
  firewallWhitelisted,
  parsePolicy,
  whitelistEntry,
  authorizePolicyChange,
} from './policy';
import { firewallDigest, type FirewallBan } from './state';
import { firewallTable, renderFirewall } from './rules';
import { parseFail2Ban } from './layers';
import type { FirewallOrigin, FirewallService } from './firewall.service';

const sshTable = 'f2b-ssh-protection';
const guardTable = 'f2b-portguard';
const portguard = 'portguard';
const legacyUnit = portguard + '.service';
const legacyFragment = '/etc/systemd/system/' + legacyUnit;
const legacyNames = [portguard, sshTable, guardTable] as const;
type LegacyName = (typeof legacyNames)[number];
const owners = {
  [portguard]: {
    chain: 'ingress',
    priority: -151,
    chains: ['ban', 'ingress', 'inspect'],
    sets: ['banned4', 'banned6', 'whitelist4', 'whitelist6'],
  },
  [sshTable]: {
    chain: 'ssh-ingress',
    priority: -150,
    chains: ['ssh-ingress'],
    sets: ['addr-set-gitlab-ssh'],
  },
  [guardTable]: {
    chain: 'guard-ingress',
    priority: -150,
    chains: ['guard-ingress'],
    sets: ['addr-set-portguard'],
  },
};
const jails = ['portguard', 'gitlab-sshd', 'sshd'] as const;
const tableFiles = ['/etc/nftables.d/portguard.conf', '/etc/fail2ban/jail.d/zzz-portguard.local'];
const retirement = '/etc/fail2ban/jail.d/zzzz-system-bootstrapper-firewall.local';
const marker = '# Managed by System Bootstrapper firewall v1';
const socket = '/run/fail2ban/fail2ban.sock';

type Row = Record<string, unknown>;
interface LegacyTable {
  name: LegacyName;
  handle: number;
  fingerprint: string;
  restore: (at: number) => Row[];
  bans: FirewallBan[];
  whitelist: string[];
}
interface LegacyPlan {
  format: 'system-bootstrapper-firewall-migration-v1';
  tables: { name: LegacyName; fingerprint: string }[];
  files: { path: string; sha256: string }[];
  units: { unit: string; enabled: boolean; active: boolean }[];
  jails: string[];
  sha256: string;
}

const equalNames = (a: string[], b: string[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function sourceFile(filename: string, optional = false): Buffer | undefined {
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false });

  if (!stat && optional) {
    return undefined;
  }

  firewallRequire(
    stat?.isFile() &&
      !stat.isSymbolicLink() &&
      stat.uid === 0 &&
      (stat.mode & 0o022) === 0 &&
      stat.size <= 128 * 1024 &&
      fs.realpathSync(filename) === filename,
    'legacy-firewall-source-identity-unknown',
  );
  return fs.readFileSync(filename);
}

function jsonRows(raw: string): Row[] {
  const value = firewallObject(JSON.parse(raw));
  firewallRequire(Array.isArray(value.nftables), 'legacy-firewall-kernel-shape-unknown');
  return value.nftables.map((row) => firewallObject(row));
}

function nodes(rows: Row[], type: string): Row[] {
  return rows.flatMap((row) => (row[type] ? [firewallObject(row[type])] : []));
}

function semantic(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(semantic);
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !['packets', 'bytes', 'expires'].includes(key))
        .map(([key, entry]) => [key, semantic(entry)]),
    );
  }

  return value;
}

function elements(set: Row): unknown[] {
  const result = set.elem ?? [];
  firewallRequire(Array.isArray(result) && result.length <= 65536, 'legacy-firewall-set-overflow');
  return result;
}

/** nft reports remaining lifetimes in whole seconds. Never replay a snapshot's old countdown. */
function restoreSet(
  set: Row,
  tickets: ReadonlyMap<string, FirewallBan>,
  elapsed: number,
  at: number,
): Row {
  if (!Array.isArray(set.elem) || String(set.name).startsWith('whitelist')) {
    return set;
  }

  const members: unknown[] = [];
  for (const value of elements(set)) {
    if (typeof value === 'string') {
      const ticket = tickets.get(networkAddress(value, false).address);
      firewallRequire(ticket, 'legacy-firewall-ban-expiration-unknown');

      if (Date.parse(ticket.expiresAt) > at) {
        members.push(value);
      }
    } else {
      const member = firewallObject(value);
      const element = firewallObject(member.elem);
      const expires = Number(element.expires) - elapsed;

      if (expires > 0) {
        members.push({ ...member, elem: { ...element, expires } });
      }
    }
  }
  return { ...set, elem: members };
}

function prefix(value: unknown): string {
  if (typeof value === 'string') {
    return networkAddress(value).cidr;
  }

  const { prefix: raw } = firewallObject(value);
  const { addr, len } = firewallObject(raw);
  return networkAddress(String(addr) + '/' + String(len)).cidr;
}

export class FirewallLegacyMigration {
  constructor(
    readonly process: ProcessRunner = nativeProcess,
    readonly systemRoot = '/',
  ) {}

  private local(filename: string): string {
    return path.join(this.systemRoot, filename);
  }

  private command(binary: string, args: string[], input?: string): string {
    return this.process
      .run(binary, args, {
        input,
        timeout: 30000,
        maxBuffer: 32 * 1024 ** 2,
        env: { ...process.env, LANG: 'C', LC_ALL: 'C' },
      })
      .stdout.trim();
  }

  private unitState() {
    const fields = [
      'FragmentPath',
      'Type',
      'SubState',
      'MainPID',
      'ControlPID',
      'ActiveState',
      'UnitFileState',
    ];
    const observed = new Set(
      this.command('systemctl', [
        'show',
        legacyUnit,
        '--all',
        '--property=' + fields.join(','),
      ]).split('\n'),
    );
    const active = observed.has('ActiveState=active');
    const enabled = observed.has('UnitFileState=enabled');
    firewallRequire(
      (active || observed.has('ActiveState=inactive')) &&
        (enabled || observed.has('UnitFileState=disabled')),
      'legacy-firewall-service-state-unknown',
    );
    const required = [
      'FragmentPath=' + legacyFragment,
      'MainPID=0',
      'ControlPID=0',
      ...(active ? ['Type=oneshot', 'SubState=exited'] : ['SubState=dead']),
    ];
    firewallRequire(
      required.every((field) => observed.has(field)) &&
        !this.command('systemctl', [
          'show',
          legacyUnit,
          '--property=ExecStop,ExecStopPost',
          '--value',
        ]),
      'legacy-firewall-service-ownership-unknown',
    );
    return { unit: legacyUnit, enabled, active };
  }

  private retireUnit(expectedSource: string): void {
    const unit = this.unitState();
    firewallRequire(
      !unit.enabled && digest(sourceFile(this.local(legacyFragment))!) === expectedSource,
      'legacy-firewall-service-ownership-unknown',
    );

    if (!unit.active) {
      return;
    }

    let stopError: unknown;
    try {
      this.command('systemctl', ['stop', legacyUnit]);
    } catch (failure) {
      stopError = failure;
    }

    // Systemd can finish stopping the reviewed unit before its client loses the reply.
    try {
      const retired = this.unitState();
      firewallRequire(
        !retired.active && !retired.enabled,
        'legacy-firewall-retirement-unconfirmed',
      );
    } catch (readback) {
      if (stopError) {
        throw new AggregateError([stopError, readback], 'legacy-firewall-retirement-unconfirmed', {
          cause: stopError,
        });
      }

      throw readback;
    }
  }

  private f2b(args: string[]): string {
    return this.command('fail2ban-client', ['-s', this.local(socket), ...args]);
  }

  private runningJails(): string[] {
    const status = /^.*Jail list:[ \t]*(.*)$/m.exec(this.f2b(['status']));
    firewallRequire(status, 'firewall-fail2ban-jails-unconfirmed');
    return status[1].split(/[,\s]+/).filter(Boolean);
  }

  private snapshot(clock: () => number) {
    const raw = this.command('nft', ['-j', 'list', 'tables']);
    const tableNames = nodes(jsonRows(raw), 'table')
      .filter((row) => row.family === 'inet')
      .map((row) => row.name);
    const present = legacyNames.filter((name) => tableNames.includes(name));
    firewallRequire(present.length > 0, 'legacy-firewall-policy-not-found');
    firewallRequire(
      !tableNames.includes(firewallTable),
      'firewall-migration-requires-one-authority',
    );
    const files = tableFiles.map((filename) => ({
      path: filename,
      sha256: digest(sourceFile(this.local(filename))!),
    }));
    let managedJails: string[] = [];

    if (fs.lstatSync(this.local(socket), { throwIfNoEntry: false })?.isSocket()) {
      const available = this.runningJails();
      const sections = sourceFile(this.local(tableFiles[1]))!.toString('utf8');
      managedJails = jails.filter(
        (name) => available.includes(name) && sections.includes('[' + name + ']'),
      );
    }

    const tickets = new Map(
      managedJails
        .flatMap((name) => parseFail2Ban(this.f2b(['get', name, 'banip', '--with-time']), true))
        .map((ban) => [ban.address, ban]),
    );
    const unit = this.unitState();
    const unitSource = digest(sourceFile(this.local(legacyFragment))!);
    files.push({ path: legacyFragment, sha256: unitSource });
    // nft supplies remaining seconds. Anchor each table to its own read after
    // the potentially slow Fail2Ban and systemd inventory.
    const tables = present.map((name) => this.table(name, tickets, clock()));
    const payload = {
      format: 'system-bootstrapper-firewall-migration-v1' as const,
      tables: tables.map(({ name, fingerprint }) => ({ name, fingerprint })),
      files,
      units: [unit],
      jails: managedJails,
    };
    return { plan: { ...payload, sha256: firewallDigest(payload) }, tables, unitSource };
  }

  private table(name: LegacyName, tickets: Map<string, FirewallBan>, now: number): LegacyTable {
    const observed = jsonRows(this.command('nft', ['-j', '-a', 'list', 'table', 'inet', name]));
    const objects = observed.filter((row) => !row.metainfo);
    const tables = nodes(objects, 'table');
    const handle = tables[0]?.handle;
    firewallRequire(
      tables.length === 1 &&
        typeof handle === 'number' &&
        Number.isSafeInteger(handle) &&
        handle > 0 &&
        objects.every((row) => {
          const entries = Object.entries(row);
          const [kind, value] = entries[0] ?? [];
          const object = firewallObject(value);
          return (
            entries.length === 1 &&
            object.family === 'inet' &&
            (kind === 'table' ? object.name === name : object.table === name)
          );
        }),
      'legacy-firewall-snapshot-unknown',
    );
    const chains = nodes(observed, 'chain'),
      sets = nodes(observed, 'set');
    const expected = owners[name];
    const base = chains.filter((row) => row.hook !== undefined);
    firewallRequire(
      equalNames(
        chains.map((row) => String(row.name)),
        expected.chains,
      ) &&
        equalNames(
          sets.map((row) => String(row.name)),
          expected.sets,
        ) &&
        base.length === 1 &&
        base[0].name === expected.chain &&
        base[0].hook === 'prerouting' &&
        base[0].type === 'filter' &&
        base[0].prio === expected.priority &&
        base[0].policy === 'accept' &&
        [...chains, ...sets].every((row) => row.family === 'inet' && row.table === name),
      'legacy-firewall-kernel-shape-unknown',
    );
    const bans: FirewallBan[] = [],
      whitelist: string[] = [];
    for (const set of sets) {
      const setName = String(set.name);
      const family = setName.endsWith('6') ? 6 : 4;
      firewallRequire(
        set.type === (family === 4 ? 'ipv4_addr' : 'ipv6_addr'),
        'legacy-firewall-set-type-unknown',
      );
      for (const value of elements(set)) {
        if (setName.startsWith('whitelist')) {
          whitelist.push(prefix(value));
          continue;
        }

        if (typeof value === 'string') {
          const address = networkAddress(value, false).address;
          const ticket = tickets.get(address);
          firewallRequire(ticket, 'legacy-firewall-ban-expiration-unknown');
          bans.push(ticket);
          continue;
        }

        const element = firewallObject(firewallObject(value).elem);
        const { expires } = element;
        const timeout = element.timeout === undefined ? set.timeout : element.timeout;
        const address = networkAddress(element.val, false).address;
        firewallRequire(
          typeof expires === 'number' &&
            Number.isSafeInteger(expires) &&
            expires >= 0 &&
            typeof timeout === 'number' &&
            Number.isSafeInteger(timeout) &&
            timeout > 0 &&
            expires <= timeout,
          'legacy-firewall-ban-expiration-unknown',
        );

        if (expires > 0) {
          bans.push({
            address,
            createdAt: new Date(now - (timeout - expires) * 1000).toISOString(),
            expiresAt: new Date(now + expires * 1000).toISOString(),
            source: 'nftables',
            reason: 'closed-port',
          });
        }
      }
    }
    const architecture = objects.map((row) => {
      if (!row.set) {
        return semantic(row);
      }

      const set = firewallObject(row.set);
      const { elem, ...structure } = set;
      return {
        set: semantic(
          String(set.name).startsWith('whitelist') ? { ...structure, elem } : structure,
        ),
      };
    });
    const restore = (at: number) => {
      const elapsed = Math.max(0, Math.ceil((at - now) / 1000));
      return objects.map((row) =>
        row.table
          ? { create: row }
          : {
              add: row.set
                ? { set: restoreSet(firewallObject(row.set), tickets, elapsed, at) }
                : row,
            },
      );
    };
    return { name, handle, fingerprint: firewallDigest(architecture), bans, whitelist, restore };
  }

  plan(now?: number): LegacyPlan {
    return this.snapshot(() => now ?? Date.now()).plan;
  }

  apply(
    input: unknown,
    service: FirewallService,
    origin: FirewallOrigin,
    settle?: () => void,
  ): LegacyPlan {
    const reviewed = firewallObject(input);
    const completion = service.store.locked(() => {
      const now = service.now();
      const clock = () => service.now();
      const observed = this.snapshot(clock);
      firewallRequire(
        reviewed.sha256 === observed.plan.sha256 &&
          firewallDigest(reviewed) === firewallDigest(observed.plan),
        'legacy-firewall-review-changed',
      );
      const state = service.store.read();
      firewallRequire(
        !state.applying && !state.active && !service.kernel.inspect(now).present,
        'firewall-migration-requires-one-authority',
      );
      service.layers.verifyCompatible();
      const priorLayer = service.layers.checkpoint();
      const discovery = service.discovery.discover(service.store.state, state.resolved, now);
      const whitelist = new Map(state.desired.whitelist.map((entry) => [entry.network, entry]));
      for (const network of observed.tables.flatMap((table) => table.whitelist)) {
        if (!whitelist.has(network)) {
          whitelist.set(network, whitelistEntry({ network, description: 'Migrated access' }));
        }
      }
      const policy = parsePolicy({ ...state.desired, whitelist: [...whitelist.values()] });
      authorizePolicyChange(state.desired, policy, origin);
      const batch = (tables: LegacyTable[], at: number) => {
        const bans = new Map<string, FirewallBan>();
        for (const ban of [...state.bans, ...tables.flatMap((table) => table.bans)]) {
          const known = bans.get(ban.address);

          if (
            Date.parse(ban.expiresAt) > at &&
            !discovery.network.self.includes(ban.address) &&
            !firewallWhitelisted(policy, ban.address) &&
            (!known || known.expiresAt < ban.expiresAt)
          ) {
            bans.set(ban.address, ban);
          }
        }
        const active = [...bans.values()];
        const drop =
          tables.map(({ handle }) => 'delete table inet handle ' + handle).join('\n') + '\n';
        return {
          bans: active,
          transaction: renderFirewall(policy, discovery.network, false, active, at) + drop,
        };
      };

      const oldSource = this.local(tableFiles[0]);
      const original = path.join(path.dirname(oldSource), '.system-bootstrapper-retired-portguard');
      const retiredJail = this.local(retirement);
      const jailFile = sourceFile(retiredJail, true);
      firewallRequire(
        !jailFile && !fs.lstatSync(original, { throwIfNoEntry: false }),
        'legacy-firewall-migration-evidence-already-exists',
      );
      const unit = observed.plan.units[0];
      this.command('nft', ['-c', '-f', '-'], batch(observed.tables, clock()).transaction);
      const latest = this.snapshot(clock);
      firewallRequire(
        latest.plan.sha256 === observed.plan.sha256,
        'legacy-firewall-review-changed',
      );

      const prior = structuredClone(state);
      state.applying = true;
      service.store.write(state);
      let activated = false,
        moved = false,
        written = false,
        disableAttempted = false;
      const attemptedJails: string[] = [];
      const jailContents =
        marker +
        '\n' +
        observed.plan.jails.map((name) => '[' + name + ']\nenabled = false\n').join('\n');
      const rollback = () => {
        const currentUnit = this.unitState();
        firewallRequire(
          currentUnit.active === unit.active,
          'legacy-firewall-service-state-unknown',
        );
        for (const file of observed.plan.files) {
          const filename = moved && file.path === tableFiles[0] ? original : this.local(file.path);
          firewallRequire(
            digest(sourceFile(filename)!) === file.sha256,
            'legacy-firewall-rollback-source-changed',
          );
        }

        if (written) {
          firewallRequire(
            sourceFile(retiredJail)?.equals(Buffer.from(jailContents)),
            'legacy-firewall-rollback-source-changed',
          );
        }

        if (moved) {
          firewallRequire(
            !fs.lstatSync(oldSource, { throwIfNoEntry: false }),
            'legacy-firewall-rollback-source-changed',
          );
        }

        // A client can lose its reply after the kernel commits the batch. Bind
        // deletion to the observed handle and refuse a competing legacy owner.
        const current = nodes(
          jsonRows(this.command('nft', ['-a', '-j', 'list', 'tables'])),
          'table',
        ).filter((row) => row.family === 'inet');
        const managed = current.find((row) => row.name === firewallTable);

        if (activated || managed) {
          firewallRequire(
            managed &&
              typeof managed.handle === 'number' &&
              Number.isSafeInteger(managed.handle) &&
              managed.handle > 0 &&
              service.kernel.inspect(service.now()).present &&
              observed.tables.every((table) => !current.some((row) => row.name === table.name)),
            'firewall-legacy-rollback-state-uncertain',
          );
          const at = service.now();
          const nftables = [
            { delete: { table: { family: 'inet', handle: managed.handle } } },
            ...latest.tables.flatMap((table) => table.restore(at)),
          ];
          this.command('nft', ['-j', '-f', '-'], JSON.stringify({ nftables }));
        } else {
          firewallRequire(
            this.snapshot(clock).plan.sha256 === observed.plan.sha256,
            'firewall-legacy-rollback-state-uncertain',
          );
        }

        if (written) {
          fs.unlinkSync(retiredJail);
        }

        if (moved) {
          fs.renameSync(original, oldSource);
        }

        if (attemptedJails.length) {
          const running = this.runningJails();
          const missing = attemptedJails.filter((name) => !running.includes(name));
          for (const name of missing) {
            // A stopped jail is absent from Fail2Ban's running registry.
            this.f2b(['reload', '--if-exists', name]);
          }

          if (missing.length) {
            const restored = this.runningJails();
            firewallRequire(
              attemptedJails.every((name) => restored.includes(name)),
              'legacy-firewall-jail-restore-unconfirmed',
            );
          }
        }

        if (disableAttempted && !currentUnit.enabled) {
          this.command('systemctl', ['enable', unit.unit]);
        }

        service.layers.restore(priorLayer);
        service.store.write(prior);
      };
      const restore = (error: unknown): never => {
        try {
          rollback();
        } catch (failure) {
          throw new AggregateError([error, failure], 'firewall-migration-and-rollback-failed', {
            cause: error,
          });
        }
        throw error;
      };
      try {
        // Preserve traffic changes during preflight and calculate the live
        // transaction's relative timeouts at dispatch.
        const { bans, transaction } = batch(latest.tables, clock());
        this.command('nft', ['-f', '-'], transaction);
        activated = true;

        if (unit.enabled) {
          disableAttempted = true;
          this.command('systemctl', ['disable', unit.unit]);
        }

        // This owner was positively reviewed. Remove its boot include without losing the original bytes.
        fs.renameSync(oldSource, original);
        moved = true;

        if (observed.plan.jails.length) {
          fs.writeFileSync(retiredJail, jailContents, { flag: 'wx', mode: 0o600, flush: true });
          written = true;
          for (const name of observed.plan.jails) {
            attemptedJails.push(name);
            this.f2b(['stop', name]);
          }
        }

        service.layers.apply(policy);
        firewallRequire(
          service.kernel.inspect(service.now()).present,
          'firewall-kernel-policy-unconfirmed',
        );
        state.active = policy;
        state.desired = policy;
        state.network = discovery.network;
        state.resolved = discovery.resolved;
        state.bans = bans;
        state.applying = undefined;
        service.store.write(state);
        return {
          plan: observed.plan,
          // An active/exited oneshot has no process. Keep it quiescent across provisioning:
          // starting it during rollback would replay stale bans from its original file.
          retire: () => service.store.locked(() => this.retireUnit(observed.unitSource)),
          abort: (error: unknown) =>
            service.store.locked(() => {
              try {
                const current = service.store.read();
                firewallRequire(
                  !current.applying &&
                    current.active &&
                    firewallDigest(current.active) === firewallDigest(policy) &&
                    firewallDigest(current.desired) === firewallDigest(policy) &&
                    service.kernel.inspect(service.now()).present &&
                    !fs.lstatSync(path.join(service.store.directory, 'provision-recovery.json'), {
                      throwIfNoEntry: false,
                    }),
                  'firewall-legacy-rollback-state-uncertain',
                );
              } catch (failure) {
                throw new AggregateError(
                  [error, failure],
                  'firewall-legacy-rollback-state-uncertain',
                  {
                    cause: error,
                  },
                );
              }
              restore(error);
            }),
        };
      } catch (error) {
        return restore(error);
      }
    });
    try {
      settle?.();
    } catch (error) {
      completion.abort(error);
    }
    completion.retire();
    return completion.plan;
  }
}
