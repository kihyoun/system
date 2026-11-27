import fs from 'node:fs';
import path from 'node:path';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { cliPath } from '../../common/runtime/installationPaths';
import { firewallRequire } from './address';
import { sshJails } from './layers';
import { controlPath } from './control';
import type { FirewallOrigin, FirewallService } from './firewall.service';
import { firewallTable, renderFirewall } from './rules';
import { durableDirectory } from '../storage/manifest';
import { fileLock } from '../../common/runtime/fileLock';

const marker = '# Managed by System Bootstrapper firewall v1';
const base = 'system-bootstrapper-firewall';
const controlService = base + '-control.service';
const refreshService = base + '-refresh.service';
const checkpointWaitMilliseconds = 30_000;
const units = [
  base + '.service',
  refreshService,
  base + '-refresh.timer',
  base + '-control.socket',
  controlService,
  base + '-fail2ban.service',
];

function quoted(value: string): string {
  firewallRequire(
    path.isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value),
    'unsafe-firewall-service-path',
  );
  return (
    '"' +
    value
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('%', '%%')
      .replaceAll('$', '$$') +
    '"'
  );
}

function configured(template: string, fields: Record<string, string>): string {
  return template.replace(/@[A-Z0-9_]+@/g, (name) => {
    firewallRequire(Object.hasOwn(fields, name.slice(1, -1)), 'invalid-firewall-unit-template');
    return fields[name.slice(1, -1)];
  });
}

function owned(filename: string): string | undefined {
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false });

  if (!stat) {
    return undefined;
  }

  firewallRequire(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.uid === 0 &&
      (stat.mode & 0o022) === 0 &&
      stat.size <= 128 * 1024,
    'foreign-firewall-service-file',
  );
  const content = fs.readFileSync(filename, 'utf8');
  firewallRequire(content.startsWith(marker + '\n'), 'foreign-firewall-service-file');
  return content;
}

function publish(filename: string, payload: string): boolean {
  if (owned(filename) === payload) {
    return false;
  }

  fs.mkdirSync(path.dirname(filename), { mode: 0o755, recursive: true });
  firewallRequire(
    fs.realpathSync(path.dirname(filename)) === path.dirname(filename),
    'unsafe-firewall-service-directory',
  );
  const temporary = filename + '.next-' + process.pid;
  fs.writeFileSync(temporary, payload, { flag: 'wx', mode: 0o644, flush: true });
  try {
    fs.renameSync(temporary, filename);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return true;
}

export class FirewallProvisioning {
  constructor(
    readonly processAdapter: ProcessRunner = nativeProcess,
    readonly systemRoot = '/',
  ) {}

  private command(args: string[]): string {
    return this.processAdapter
      .run('systemctl', args, { timeout: 120000, maxBuffer: 1024 * 1024 })
      .stdout.trim();
  }

  private source(checkout: string, name: string): string {
    const filename = path.join(checkout, 'infrastructure/firewall', name);
    const stat = fs.lstatSync(filename);
    firewallRequire(
      stat.isFile() && !stat.isSymbolicLink() && stat.size <= 64 * 1024,
      'unsafe-firewall-template',
    );
    const content = fs.readFileSync(filename, 'utf8');
    firewallRequire(content.startsWith(marker + '\n'), 'invalid-firewall-unit-template');
    return content;
  }

  install(checkout: string, service: FirewallService, origin: FirewallOrigin): unknown {
    const state = service.store.state;
    const socket = controlPath(state);
    firewallRequire(Buffer.byteLength(socket) <= 100, 'firewall-control-path-too-long');
    const fail2ban = path.join(this.systemRoot, 'etc/system-bootstrapper/firewall/fail2ban');
    const definitions: Record<string, string> = {
      NODE: quoted(process.execPath),
      CLI: quoted(cliPath()),
      STATE: quoted(state),
      CHECKOUT: quoted(checkout),
      CONTROL: socket.replaceAll('%', '%%'),
      FAIL2BAN: quoted(fail2ban),
      F2B_SOCKET: quoted(service.layers.socket),
      F2B_PID: quoted(path.join(path.dirname(service.layers.socket), 'fail2ban.pid')),
    };
    const target = (name: string) => path.join(this.systemRoot, 'etc/systemd/system', name);
    const assigned = units.map((unit) => ({
      filename: target(unit),
      payload: configured(this.source(checkout, unit), definitions),
    }));
    const dependency = {
      filename: target('docker.service.d/40-system-bootstrapper-firewall.conf'),
      payload: this.source(checkout, 'docker.conf'),
    };
    const lock = path.join(this.systemRoot, 'run/system-bootstrapper');
    fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
    const release = fileLock(path.join(lock, 'firewall-install.lock'));
    const managed = [
      base + '.service',
      base + '-control.socket',
      base + '-refresh.timer',
      base + '-fail2ban.service',
    ];
    try {
      const jailFiles = [
        'fail2ban.conf',
        'jail.conf',
        'action.d/observe.conf',
        'jail.d/system-gitlab-ssh.conf',
      ].map((name) => ({ filename: path.join(fail2ban, name) }));
      const snapshots = [...assigned, dependency, ...jailFiles].map((file) => ({
        ...file,
        previous: owned(file.filename),
      }));
      const previous = service.store.read();
      const nativeBefore = service.kernel.inspect();
      const initialLayer = service.layers.checkpoint();
      // systemd 259 returns ENOENT when a name-filtered list has no installed unit files.
      const installedUnits = this.command([
        'list-unit-files',
        '--no-legend',
        '--no-pager',
        '--full',
        '--type=service,socket,timer',
      ])
        .split('\n')
        .map((line) => line.trim().split(/\s+/));
      const enabled = new Set(
        installedUnits
          .filter(([unit, status]) => managed.includes(unit) && status === 'enabled')
          .map(([unit]) => unit),
      );
      const initialActive = this.command([
        'list-units',
        '--no-legend',
        '--no-pager',
        '--state=active',
        ...managed,
        controlService,
      ])
        .split('\n')
        .map((line) => line.trim().split(/\s+/)[0]);
      const recovery = path.join(service.store.directory, 'provision-recovery.json');
      service.store.locked(() => {
        firewallRequire(
          !fs.lstatSync(recovery, { throwIfNoEntry: false }),
          'firewall-provision-recovery-present',
        );
        fs.writeFileSync(
          recovery,
          JSON.stringify({
            format: 'system-bootstrapper-firewall-provision-v1',
            startedAt: new Date().toISOString(),
            previousPolicy: previous.active ?? null,
            activeUnits: initialActive.filter(Boolean),
            enabledUnits: [...enabled],
            ufwInitiallyEnabled: initialLayer.enabled,
          }) + '\n',
          { mode: 0o600, flag: 'wx', flush: true },
        );
        durableDirectory(service.store.directory);
      }, checkpointWaitMilliseconds);
      let unitsAttempted = false;
      let controlRestartAttempted = false;
      let activationAttempted = false;
      try {
        activationAttempted = true;
        const overview = service.execute('apply', undefined, origin, checkpointWaitMilliseconds);
        this.prepareJails(checkout, service);
        const changed = assigned.map((file) => publish(file.filename, file.payload)).some(Boolean);

        if (changed) {
          this.command(['daemon-reload']);
        }

        unitsAttempted = true;
        this.command(['enable', '--now', ...managed]);

        if (changed && initialActive.includes(base + '.service')) {
          // The active oneshot may still carry its predecessor's result after daemon-reload.
          this.command(['start', refreshService]);
        }

        if (changed && initialActive.includes(controlService)) {
          controlRestartAttempted = true;
          this.command(['restart', controlService]);
        }

        const running = this.command([
          'list-units',
          '--no-legend',
          '--no-pager',
          '--state=active',
          ...managed,
        ]);
        firewallRequire(
          managed.every((unit) => running.split(/\s+/).includes(unit)),
          'firewall-native-units-not-settled',
        );

        if (controlRestartAttempted) {
          firewallRequire(
            this.command(['show', controlService, '--property=ActiveState', '--value']) ===
              'active',
            'firewall-native-control-not-settled',
          );
        }

        if (publish(dependency.filename, dependency.payload)) {
          this.command(['daemon-reload']);
        }

        fs.unlinkSync(recovery);
        return overview;
      } catch (error) {
        try {
          if (unitsAttempted) {
            for (const unit of [...managed].reverse()) {
              if (!initialActive.includes(unit)) {
                this.command(['stop', unit]);
              }

              if (!enabled.has(unit)) {
                this.command(['disable', unit]);
              }
            }
          }

          for (const { filename, previous: prior } of snapshots.reverse()) {
            if (prior === undefined) {
              if (owned(filename) !== undefined) {
                fs.unlinkSync(filename);
              }
            } else {
              publish(filename, prior);
            }
          }
          this.command(['daemon-reload']);

          if (activationAttempted) {
            service.store.locked(() => {
              const now = service.now(),
                current = service.kernel.inspect(now);

              if (nativeBefore.present && previous.active) {
                service.kernel.apply(renderFirewall(previous.active, previous.network, true));
                service.layers.syncJails(previous.active, previous.network.self);
              } else if (!nativeBefore.present && current.present) {
                service.kernel.apply('delete table inet ' + firewallTable + '\n');
              } else {
                firewallRequire(
                  nativeBefore.present === current.present,
                  'firewall-kernel-rollback-unconfirmed',
                );
              }

              service.layers.restore(initialLayer);
              service.store.write(previous);
            }, checkpointWaitMilliseconds);
          }

          if (controlRestartAttempted) {
            this.command(['restart', controlService]);
          }

          fs.unlinkSync(recovery);
        } catch (rollback) {
          throw new AggregateError([error, rollback], 'firewall-provision-and-rollback-failed', {
            cause: error,
          });
        }
        throw error;
      }
    } finally {
      release();
    }
  }

  prepareJails(checkout: string, service: FirewallService): void {
    const state = service.store.state;
    const directory = path.join(this.systemRoot, 'etc/system-bootstrapper/firewall/fail2ban');
    const filter = path.join(directory, 'filter.d');
    const packaged = path.join(this.systemRoot, 'etc/fail2ban/filter.d');
    fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    const observed = fs.lstatSync(filter, { throwIfNoEntry: false });

    if (observed) {
      firewallRequire(
        observed.isSymbolicLink() && fs.readlinkSync(filter) === packaged,
        'foreign-firewall-fail2ban-filter',
      );
    } else {
      fs.symlinkSync(packaged, filter);
    }

    const data = path.join(service.store.directory, 'fail2ban.sqlite3');
    publish(
      path.join(directory, 'fail2ban.conf'),
      configured(this.source(checkout, 'fail2ban.conf'), { F2B_DB: data }),
    );
    publish(path.join(directory, 'jail.conf'), this.source(checkout, 'jail.conf'));
    publish(path.join(directory, 'action.d/observe.conf'), this.source(checkout, 'observe.conf'));
    const selected = ['gitlab-sshd', 'sshd']
      .map((component) => path.join(path.dirname(state), 'gitlab/logs', component, 'current'))
      .find(
        (filename) =>
          fs.lstatSync(filename, { throwIfNoEntry: false })?.isFile() &&
          fs.realpathSync(filename) === filename,
      );
    const include = path.join(directory, 'jail.d', 'system-gitlab-ssh.conf');
    let changed = false;

    if (selected) {
      changed = publish(
        include,
        configured(this.source(checkout, 'gitlab-ssh.conf'), { GITLAB_SSH_LOG: selected }),
      );
    } else if (owned(include) !== undefined) {
      fs.unlinkSync(include);
      changed = true;
    }

    const unit = base + '-fail2ban.service';
    const active = this.command(['list-units', '--no-legend', '--no-pager', '--state=active', unit])
      .split(/\s+/)
      .includes(unit);

    if (!active) {
      return;
    }

    const client = (args: string[]) =>
      this.processAdapter
        .run('fail2ban-client', ['-c', directory, '-s', service.layers.socket, ...args], {
          timeout: 20000,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, LANG: 'C', LC_ALL: 'C' },
        })
        .stdout.trim();

    if (changed || !this.jailsMatch(client, selected)) {
      client(['reload']);
    }
  }

  private jailsMatch(client: (args: string[]) => string, gitlabLog?: string): boolean {
    const status = /^.*Jail list:[ \t]*(.*)$/m.exec(client(['status']));
    firewallRequire(status, 'firewall-fail2ban-jails-unconfirmed');
    const actual = status[1].split(/[,\s]+/).filter(Boolean);
    const expected = gitlabLog ? sshJails : sshJails.slice(0, 1);

    if (actual.length !== expected.length || !expected.every((jail) => actual.includes(jail))) {
      return false;
    }

    return (
      !gitlabLog ||
      client(['get', sshJails[1], 'logpath']) === 'Current monitored log file(s):\n`- ' + gitlabLog
    );
  }
}
