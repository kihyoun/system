import fs from 'node:fs';
import path from 'node:path';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { cliPath } from '../../common/runtime/installationPaths';
import { firewallRequire } from './address';
import { controlPath } from './control';
import type { FirewallService } from './firewall.service';
import { fileLock } from '../../common/runtime/fileLock';

const marker = '# Managed by System Bootstrapper firewall v1';
const base = 'system-bootstrapper-firewall';
const units = [
  base + '.service',
  base + '-refresh.service',
  base + '-refresh.timer',
  base + '-control.socket',
  base + '-control.service',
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

  install(checkout: string, service: FirewallService, sshConnection?: string): unknown {
    const state = service.store.state;
    const socket = controlPath(state);
    firewallRequire(Buffer.byteLength(socket) <= 100, 'firewall-control-path-too-long');
    const fail2ban = path.join(this.systemRoot, 'etc/system-bootstrapper/firewall/fail2ban');
    const definitions: Record<string, string> = {
      NODE: quoted(process.execPath),
      CLI: quoted(cliPath()),
      STATE: quoted(state),
      CHECKOUT: quoted(checkout),
      CONTROL: quoted(socket),
      FAIL2BAN: quoted(fail2ban),
      F2B_SOCKET: quoted(service.layers.socket),
      F2B_PID: quoted(path.join(path.dirname(service.layers.socket), 'fail2ban.pid')),
    };
    const target = (name: string) => path.join(this.systemRoot, 'etc/systemd/system', name);
    const assigned = units
      .map((unit) => ({
        filename: target(unit),
        payload: configured(this.source(checkout, unit), definitions),
      }))
      .concat({
        filename: target('docker.service.d/40-system-bootstrapper-firewall.conf'),
        payload: this.source(checkout, 'docker.conf'),
      });
    for (const file of assigned) {
owned(file.filename);
}

    // Validate and activate before installing the boot dependency on Docker.
    const lock = path.join(this.systemRoot, 'run', 'system-bootstrapper');
    fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
    const release = fileLock(path.join(lock, 'firewall-install.lock'));
    try {
      const overview = service.execute('apply', undefined, { sshConnection });
      const snapshots = assigned.map(({ filename, payload }) => ({
        filename,
        payload,
        previous: owned(filename),
      }));
      try {
        this.prepareJails(checkout, service);
        const changed = snapshots.map((file) => publish(file.filename, file.payload)).some(Boolean);

        if (changed) {
this.command(['daemon-reload']);
}

        this.command([
          'enable',
          '--now',
          base + '.service',
          base + '-control.socket',
          base + '-refresh.timer',
          base + '-fail2ban.service',
        ]);
        return overview;
      } catch (error) {
        try {
          for (const { filename, previous } of snapshots) {
            if (previous === undefined) {
              if (owned(filename) !== undefined) {
fs.unlinkSync(filename);
}
            } else {
              publish(filename, previous);
            }
          }
          this.command(['daemon-reload']);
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

    if (
      changed &&
      this.command(['show', base + '-fail2ban.service', '--property=ActiveState', '--value']) ===
        'active'
    ) {
      this.processAdapter.run('fail2ban-client', ['-s', service.layers.socket, 'reload'], {
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      });
    }
  }
}
