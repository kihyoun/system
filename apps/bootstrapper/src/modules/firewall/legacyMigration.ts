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
  fingerprint: string;
  restore: string;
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

  private mode(unit: string, property: string): string {
    return this.command('systemctl', ['show', unit, '--property=' + property, '--value']);
  }

  private f2b(args: string[]): string {
    return this.command('fail2ban-client', ['-s', this.local(socket), ...args]);
  }

  private snapshot(now: number) {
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
      const available = this.f2b(['status']).split(/[,\s]+/);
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
    const tables = present.map((name) => this.table(name, tickets, now));
    const unit = portguard + '.service';
    const fragment = this.mode(unit, 'FragmentPath');
    firewallRequire(
      /^\/etc\/systemd\/system\/portguard\.service$/.test(fragment) && !this.mode(unit, 'ExecStop'),
      'legacy-firewall-service-ownership-unknown',
    );
    files.push({ path: fragment, sha256: digest(sourceFile(this.local(fragment))!) });
    const active = this.mode(unit, 'ActiveState'),
      enabled = this.mode(unit, 'UnitFileState');
    firewallRequire(
      ['active', 'inactive'].includes(active) && ['enabled', 'disabled'].includes(enabled),
      'legacy-firewall-service-state-unknown',
    );
    const payload = {
      format: 'system-bootstrapper-firewall-migration-v1' as const,
      tables: tables.map(({ name, fingerprint }) => ({ name, fingerprint })),
      files,
      units: [{ unit, enabled: enabled === 'enabled', active: active === 'active' }],
      jails: managedJails,
    };
    return { plan: { ...payload, sha256: firewallDigest(payload) }, tables };
  }

  private table(name: LegacyName, tickets: Map<string, FirewallBan>, now: number): LegacyTable {
    const observed = jsonRows(this.command('nft', ['-j', 'list', 'table', 'inet', name]));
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

        const { val, expires, timeout } = firewallObject(firewallObject(value).elem);
        const address = networkAddress(val, false).address;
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
    const architecture = observed
      .filter((row) => !row.metainfo)
      .map((row) => {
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
    const restore = this.command('nft', ['list', 'table', 'inet', name]);
    firewallRequire(
      restore.startsWith('table inet ' + name + ' {'),
      'legacy-firewall-snapshot-unknown',
    );
    return { name, fingerprint: firewallDigest(architecture), bans, whitelist, restore };
  }

  plan(now = Date.now()): LegacyPlan {
    return this.snapshot(now).plan;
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
      const observed = this.snapshot(now);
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
      const bans = new Map<string, FirewallBan>();
      for (const ban of [...state.bans, ...observed.tables.flatMap((table) => table.bans)]) {
        const known = bans.get(ban.address);

        if (
          Date.parse(ban.expiresAt) > now &&
          !discovery.network.self.includes(ban.address) &&
          !firewallWhitelisted(policy, ban.address) &&
          (!known || known.expiresAt < ban.expiresAt)
        ) {
          bans.set(ban.address, ban);
        }
      }

      const oldSource = this.local(tableFiles[0]);
      const original = path.join(path.dirname(oldSource), '.system-bootstrapper-retired-portguard');
      const retiredJail = this.local(retirement);
      const jailFile = sourceFile(retiredJail, true);
      firewallRequire(
        !jailFile && !fs.lstatSync(original, { throwIfNoEntry: false }),
        'legacy-firewall-migration-evidence-already-exists',
      );
      const unit = observed.plan.units[0];
      const drop = observed.tables.map(({ name }) => 'delete table inet ' + name).join('\n') + '\n';
      const transaction =
        renderFirewall(policy, discovery.network, false, [...bans.values()], now) + drop;
      this.command('nft', ['-c', '-f', '-'], transaction);
      firewallRequire(
        this.snapshot(service.now()).plan.sha256 === observed.plan.sha256,
        'legacy-firewall-review-changed',
      );

      const prior = structuredClone(state);
      state.applying = true;
      service.store.write(state);
      let activated = false,
        moved = false,
        written = false,
        serviceChanged = false;
      const stopped: string[] = [];
      const rollback = () => {
        if (written) {
          fs.unlinkSync(retiredJail);
        }

        if (moved) {
          firewallRequire(
            digest(sourceFile(original)!) === observed.plan.files[0].sha256 &&
              !fs.lstatSync(oldSource, { throwIfNoEntry: false }),
            'legacy-firewall-rollback-source-changed',
          );
          fs.renameSync(original, oldSource);
        }

        if (activated) {
          const existing = nodes(jsonRows(this.command('nft', ['-j', 'list', 'tables'])), 'table')
            .filter((row) => row.family === 'inet')
            .map((row) => row.name);
          const resets = observed.tables
            .filter((table) => existing.includes(table.name))
            .map((table) => 'delete table inet ' + table.name + '\n')
            .join('');
          const restore =
            'delete table inet ' +
            firewallTable +
            '\n' +
            resets +
            observed.tables.map((table) => table.restore).join('\n') +
            '\n';
          service.kernel.apply(restore);
        }

        for (const name of stopped) {
          this.f2b(['reload', name]);
        }

        if (serviceChanged && unit.enabled) {
          this.command('systemctl', ['enable', unit.unit]);
        }

        if (serviceChanged && unit.active) {
          this.command('systemctl', ['start', unit.unit]);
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
        this.command('nft', ['-f', '-'], transaction);
        activated = true;

        if (unit.enabled) {
          this.command('systemctl', ['disable', unit.unit]);
          serviceChanged = true;
        }

        if (unit.active) {
          this.command('systemctl', ['stop', unit.unit]);
          serviceChanged = true;
        }

        // This owner was positively reviewed. Remove its boot include without losing the original bytes.
        fs.renameSync(oldSource, original);
        moved = true;

        if (observed.plan.jails.length) {
          const contents =
            marker +
            '\n' +
            observed.plan.jails.map((name) => '[' + name + ']\nenabled = false\n').join('\n');
          fs.writeFileSync(retiredJail, contents, { flag: 'wx', mode: 0o600, flush: true });
          written = true;
          for (const name of observed.plan.jails) {
            this.f2b(['stop', name]);
            stopped.push(name);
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
        state.bans = [...bans.values()];
        state.applying = undefined;
        service.store.write(state);
        return {
          plan: observed.plan,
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
    return completion.plan;
  }
}
