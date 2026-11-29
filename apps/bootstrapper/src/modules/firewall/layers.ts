import fs from 'node:fs';
import { nativeProcess, ProcessFailure, type ProcessRunner } from '../../common/runtime/process';
import { firewallRequire, networkAddress } from './address';
import { firewallUfw } from './definitions';
import type { FirewallPolicy } from './policy';
import { validBan, type FirewallBan } from './state';

const ruleMarker = 'system-bootstrapper-firewall';
export const firewalldUnit = 'firewalld.service';
export const sshJails = ['system-ssh', 'system-gitlab-ssh'] as const;

type Jail = (typeof sshJails)[number];
interface Rule {
  args: string[];
  key: string;
}

function ufwRules(policy: FirewallPolicy, definitions: ReturnType<typeof firewallUfw>): Rule[] {
  if (!policy.enabled) {
    return [];
  }

  const rules: string[][] = [];
  for (const port of policy.publicPorts) {
    for (const protocol of definitions.publicProtocols) {
      if (policy.ipv4 && policy.ipv6) {
        rules.push(['allow', String(port) + '/' + protocol]);
      } else {
        rules.push([
          'allow',
          'from',
          definitions.allSources[policy.ipv4 ? 4 : 6],
          'to',
          'any',
          'port',
          String(port),
          'proto',
          protocol,
        ]);
      }
    }
  }
  for (const trusted of policy.whitelist) {
    const network = networkAddress(trusted.network);

    if (!(network.family === 4 ? policy.ipv4 : policy.ipv6)) {
      continue;
    }

    for (const port of policy.restrictedPorts) {
      for (const protocol of definitions.trustedProtocols) {
        rules.push([
          'allow',
          'from',
          trusted.network,
          'to',
          'any',
          'port',
          String(port),
          'proto',
          protocol,
        ]);
      }
    }
  }
  return rules.map((args) => ({ args, key: args.join(' ') }));
}

function declaredRule(line: string): Rule | undefined {
  const marker = " comment '" + ruleMarker + "'";

  if (!line.startsWith('ufw allow ') || !line.endsWith(marker)) {
    return undefined;
  }

  const args = line.slice('ufw '.length, -marker.length).split(/\s+/);
  return { args, key: args.join(' ') };
}

export interface SupportingStatus {
  ufw: 'active' | 'inactive' | 'unavailable';
  fail2ban: 'active' | 'waiting-for-gitlab-logs' | 'unavailable';
}

export class FirewallLayers {
  private readonly ufw = firewallUfw();

  constructor(
    readonly process: ProcessRunner = nativeProcess,
    readonly socket = '/run/system-bootstrapper-firewall/fail2ban.sock',
  ) {}

  private command(binary: string, args: string[], timeout = 10000) {
    return this.process
      .run(binary, args, {
        timeout,
        maxBuffer: 8 * 1024 ** 2,
        env: { ...process.env, LANG: 'C', LC_ALL: 'C' },
      })
      .stdout.trim();
  }

  verifyCompatible(): void {
    const active = this.command('systemctl', [
      'list-units',
      '--no-legend',
      '--no-pager',
      '--state=active,activating,reloading',
      firewalldUnit,
    ]);
    firewallRequire(!active, 'firewall-conflicting-firewalld-service');
    const status = this.command('ufw', ['status']);
    firewallRequire(
      /^Status: (?:active|inactive)(?:\s|$)/.test(status),
      'firewall-ufw-state-unknown',
    );
  }

  private listedRules(): Rule[] {
    return this.command('ufw', ['show', 'added'])
      .split('\n')
      .flatMap((line) => declaredRule(line) ?? []);
  }

  checkpoint(): { enabled: boolean; rules: Rule[] } {
    const status = this.command('ufw', ['status']);
    firewallRequire(
      /^Status: (?:active|inactive)(?:\s|$)/.test(status),
      'firewall-ufw-state-unknown',
    );
    return { enabled: status.startsWith('Status: active'), rules: this.listedRules() };
  }

  private reconcile(needed: Rule[]): void {
    const current = this.listedRules();
    for (const rule of needed) {
      if (!current.some((entry) => entry.key === rule.key)) {
        this.command('ufw', [...rule.args, 'comment', ruleMarker], 30000);
      }
    }
    for (const rule of current) {
      if (
        !needed.some((entry) => entry.key === rule.key) &&
        this.listedRules().some((entry) => entry.key === rule.key)
      ) {
        this.command('ufw', ['--force', 'delete', ...rule.args, 'comment', ruleMarker], 30000);
      }
    }
  }

  apply(policy: FirewallPolicy): void {
    this.verifyCompatible();

    if (!policy.enabled) {
      return;
    }

    this.reconcile(ufwRules(policy, this.ufw));

    if (!this.checkpoint().enabled) {
      this.command('ufw', ['--force', 'enable'], 30000);
    }
  }

  restore(checkpoint: ReturnType<FirewallLayers['checkpoint']>): void {
    this.reconcile(checkpoint.rules);
    const active = this.checkpoint().enabled;

    if (active !== checkpoint.enabled) {
      this.command('ufw', ['--force', checkpoint.enabled ? 'enable' : 'disable'], 30000);
    }
  }

  syncJails(policy: FirewallPolicy, exempt: string[]): void {
    if (!this.activeJails().length) {
      return;
    }

    const ignored = [
      ...new Set([
        '127.0.0.0/8',
        '::1',
        ...exempt,
        ...policy.whitelist.map((entry) => entry.network),
      ]),
    ];
    for (const jail of this.activeJails()) {
      this.f2b(['set', jail, 'bantime', String(policy.banSeconds)]);
      const current: string[] = this.f2b(['get', jail, 'ignoreip']).match(/[^\s,]+/g) ?? [];
      for (const value of ignored) {
        if (!current.includes(value)) {
          this.f2b(['set', jail, 'addignoreip', value]);
        }
      }
      for (const value of current) {
        try {
          networkAddress(value);
        } catch {
          continue;
        }

        if (!ignored.includes(value)) {
          this.f2b(['set', jail, 'delignoreip', value]);
        }
      }
    }
  }

  private f2b(args: string[]) {
    return this.command('fail2ban-client', ['-s', this.socket, ...args]);
  }

  private activeJails(): Jail[] {
    if (!fs.lstatSync(this.socket, { throwIfNoEntry: false })?.isSocket()) {
      return [];
    }

    try {
      const reading = this.f2b(['status']);
      return sshJails.filter((jail) => reading.split(/[,\s]+/).includes(jail));
    } catch (error) {
      if (error instanceof ProcessFailure && !error.uncertain) {
        return [];
      }

      throw error;
    }
  }

  bans(): FirewallBan[] {
    return this.activeJails().flatMap((jail) =>
      parseFail2Ban(this.f2b(['get', jail, 'banip', '--with-time'])),
    );
  }

  unban(value: string): void {
    const address = networkAddress(value, false).address;
    for (const jail of this.activeJails()) {
      this.f2b(['set', jail, 'unbanip', address]);
    }
  }

  status(): SupportingStatus {
    let ufw: SupportingStatus['ufw'] = 'unavailable';
    try {
      const status = this.command('ufw', ['status']);

      if (status.startsWith('Status: active')) {
        ufw = 'active';
      }

      if (status.startsWith('Status: inactive')) {
        ufw = 'inactive';
      }
    } catch {
      // Status reports read failures independently of the kernel.
    }
    const active = this.activeJails();
    return {
      ufw,
      fail2ban: !active.includes('system-ssh')
        ? 'unavailable'
        : active.includes('system-gitlab-ssh')
          ? 'active'
          : 'waiting-for-gitlab-logs',
    };
  }
}

const time = '[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}';
const rowPattern = new RegExp(
  '([a-fA-F0-9:.]+)\\s+(' + time + ') \\+ ([0-9]+) = (' + time + ')',
  'g',
);

export function parseFail2Ban(output: string, localTime = false): FirewallBan[] {
  const rows = [...output.matchAll(rowPattern)];
  firewallRequire(
    !output.trim() || rows.length > 0 || output.trim() === '[]',
    'firewall-fail2ban-ban-expiry-unknown',
  );
  return rows.map((row) => {
    const created = new Date(row[2].replace(' ', 'T') + (localTime ? '' : 'Z')),
      expiry = new Date(row[4].replace(' ', 'T') + (localTime ? '' : 'Z'));
    const seconds = Number(row[3]);
    firewallRequire(
      Number.isSafeInteger(seconds) &&
        seconds > 0 &&
        expiry.getTime() - created.getTime() === 1000 * seconds,
      'unsafe-firewall-fail2ban-expiry',
    );
    return validBan({
      address: row[1],
      createdAt: created.toISOString(),
      expiresAt: expiry.toISOString(),
      source: 'fail2ban',
      reason: 'ssh-authentication',
    });
  });
}
