import fs from 'node:fs';
import path from 'node:path';
import { environmentAssignments } from '../../common/runtime/environmentAssignments';
import { record } from '../release/sourceIdentity';
import { HostInstallService } from '../host/install';
import { ControllerLeaseService } from '../host/controllerLease.service';
import { readPrivateSnapshot } from '../host/privateInput';
import { bytesSha, replaceOwned } from '../host/releaseSelection.service';
import { storageEnvironment } from '../host-lifecycle/persistence.service';
import { cube } from './configuration';
import { seedRetention } from './retention';
import { StorageError, requireValue } from './types';
import { absolute, covering, mountRows, validate } from './validation';

const selectors = [
  'PERSISTENCE_MODE',
  'PERSISTENT_MOUNT',
  'PERSISTENT_DIR',
  'PERSISTENT_UUID',
  'SEED_MOUNT',
  'SEED_DIR',
  'SEED_UUID',
  'SEED_RETENTION',
] as const;
type Selector = (typeof selectors)[number];
type Selection = Record<Selector, string>;
type ObservedSelection = Partial<Selection>;
const selectorNames: ReadonlySet<string> = new Set(selectors);
const uuidPattern = /^[A-Za-z0-9-]{1,128}$/;
const containerId = /^[a-f0-9]{64}$/;
const managedBinds: Record<string, string> = {
  system_configuration: 'configuration',
  system_templates: 'templates',
  system_synctemplates: 'synctemplates',
  system_ssl: 'ssl',
  system_gitlabConfig: 'gitlab/config',
  system_gitlabLogs: 'gitlab/logs',
  system_gitlabData: 'gitlab/data',
  system_wizardPublic: 'wizard-public',
};

interface MigrationRuntime {
  active: string[];
  volumes?: Record<string, string>;
  controller?: {
    id: string;
    stateDirectory?: string;
    selectors: ObservedSelection;
  };
}

interface MountIdentity {
  path: string;
  mount: string;
  uuid: string;
  filesystem: string;
  device: string;
  directoryIdentity: string;
}

export interface StorageReconciliationInput {
  persistenceEnv: string;
  selection: string;
}

export interface StorageReconciliationPlan {
  format: 'system-storage-reconciliation-v1';
  persistenceEnv: string;
  savedHost: ObservedSelection;
  savedConfiguration: ObservedSelection;
  runtime: MigrationRuntime;
  proposed: Selection;
  mounts: { live: MountIdentity; seed: MountIdentity };
  blocked: string[];
  activationRequired: boolean;
  confirmSha256: string;
}

interface ReconciliationPorts {
  mounts(selection: Selection): StorageReconciliationPlan['mounts'];
  runtime(roots: string[]): MigrationRuntime;
  acquire(root: string): { release(): void; detach(): void };
  replace: typeof replaceOwned;
}

function onlySelectors(values: Record<string, string>): ObservedSelection {
  return Object.fromEntries(
    selectors.filter((key) => Object.hasOwn(values, key)).map((key) => [key, values[key]]),
  );
}

function encode(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function replaceSelectors(current: string, proposed: Selection): Buffer {
  const ranges: { start: number; end: number }[] = [];
  environmentAssignments(current, (assignment) => {
    if (selectorNames.has(assignment.name) && assignment.kind === 'assignment') {
      ranges.push(assignment);
    }
  });
  let rest = '';
  let offset = 0;
  for (const { start, end } of ranges) {
    rest += current.slice(offset, start);
    offset = end;
  }
  rest += current.slice(offset);

  if (rest.length && !rest.endsWith('\n')) {
    rest += '\n';
  }

  return Buffer.from(
    rest + selectors.map((key) => key + '=' + encode(proposed[key])).join('\n') + '\n',
  );
}

function proposedSelection(bytes: Buffer): Selection {
  const seen = new Set<string>();
  const rows = environmentAssignments(bytes.toString('utf8'), ({ name, kind }) => {
    requireValue(
      selectorNames.has(name) && kind === 'assignment' && !seen.has(name),
      'invalid-storage-reconciliation-selection',
    );
    seen.add(name);
  });
  const { PERSISTENCE_MODE: mode, PERSISTENT_UUID: liveUuid = '', SEED_UUID: seedUuid } = rows;
  requireValue(
    (mode === 'local' || mode === 'volume') &&
      typeof seedUuid === 'string' &&
      uuidPattern.test(seedUuid) &&
      (mode === 'local' ? liveUuid === '' : uuidPattern.test(liveUuid)),
    'explicit-storage-mode-and-UUID-required',
  );
  requireValue(
    mode === 'local' ? rows.PERSISTENT_MOUNT === '/' : absolute(rows.PERSISTENT_MOUNT),
    'invalid-storage-mount',
  );
  absolute(rows.PERSISTENT_DIR);
  absolute(rows.SEED_DIR);
  absolute(rows.SEED_MOUNT);
  seedRetention(rows.SEED_RETENTION);
  return Object.fromEntries(
    selectors.map((key) => [key, rows[key] || (key === 'SEED_RETENTION' ? 'all' : '')]),
  ) as Selection;
}

function nativeMounts(selection: Selection): StorageReconciliationPlan['mounts'] {
  const mountinfo = fs.readFileSync('/proc/1/mountinfo', 'utf8');
  const { live, seed } = validate(selection, () => mountinfo, '');
  const rows = mountRows(mountinfo);
  const identity = (directory: string, uuid: string): MountIdentity => {
    const row = covering(rows, directory);
    const stat = fs.lstatSync(directory, { bigint: true });
    const device = stat.dev;
    const major = ((device >> 8n) & 0xfffn) | ((device >> 32n) & 0xfffff000n);
    const minor = (device & 0xffn) | ((device >> 12n) & 0xffffff00n);
    requireValue(
      stat.isDirectory() &&
        fs.realpathSync(directory) === directory &&
        row.options.includes('rw') &&
        row.device === `${major}:${minor}`,
      'storage-mount-identity-changed',
    );
    return {
      path: directory,
      mount: row.target,
      uuid,
      filesystem: row.type,
      device: row.device,
      directoryIdentity: stat.dev + ':' + stat.ino,
    };
  };
  return {
    live: identity(live, selection.PERSISTENT_UUID),
    seed: identity(seed, selection.SEED_UUID),
  };
}

function activeMountUsers(
  docker: (args: string[]) => string,
  roots: string[],
  volumeBindings: Record<string, string>,
): string[] {
  const ids = docker(['container', 'ls', '--no-trunc', '--format', '{{.ID}}'])
    .split('\n')
    .filter(Boolean);
  requireValue(
    ids.length <= 2048 &&
      ids.every((id) => containerId.test(id)) &&
      new Set(ids).size === ids.length,
    'ambiguous-storage-runtime',
  );
  const active: string[] = [];
  const format = '{"id":{{json .Id}},"mounts":{{json .Mounts}}}';
  for (let index = 0; index < ids.length; index += 32) {
    const batch = ids.slice(index, index + 32);
    const rows = docker(['container', 'inspect', '--format', format, ...batch])
      .split('\n')
      .map((line) => record(JSON.parse(line)));
    requireValue(
      rows.length === batch.length &&
        rows.every((row, i) => row.id === batch[i] && Array.isArray(row.mounts)),
      'ambiguous-storage-runtime',
    );
    for (const row of rows) {
      const writable = (row.mounts as unknown[]).map(record).filter((mount) => mount.RW === true);

      if (
        writable.some((mount) => {
          const source =
            mount.Type === 'bind'
              ? mount.Source
              : typeof mount.Name === 'string'
                ? volumeBindings[mount.Name]
                : undefined;
          return (
            typeof source === 'string' &&
            roots.some(
              (root) =>
                source === '/' ||
                source === root ||
                root.startsWith(source + '/') ||
                source.startsWith(root + '/'),
            )
          );
        })
      ) {
        active.push(String(row.id));
      }
    }
  }
  return active;
}

export function inspectStorageRuntime(
  host: HostInstallService,
  roots: string[] = [],
): MigrationRuntime {
  const docker = (args: string[]) =>
    host.run('docker', ['--host=unix:///var/run/docker.sock', ...args], undefined, 15000).trim();
  const projects = ['runner', 'system'];
  const ids = projects.flatMap((project) =>
    docker([
      'container',
      'ls',
      '--all',
      '--no-trunc',
      '--filter',
      'label=com.docker.compose.project=' + project,
      '--format',
      '{{.ID}}',
    ])
      .split('\n')
      .filter(Boolean),
  );
  requireValue(
    ids.every((id) => containerId.test(id)) && new Set(ids).size === ids.length,
    'ambiguous-storage-runtime',
  );
  const names = docker([
    'volume',
    'ls',
    '--filter',
    'name=^(' + Object.keys(managedBinds).join('|') + ')$',
    '--format',
    '{{.Name}}',
  ])
    .split('\n')
    .filter(Boolean)
    .sort();
  requireValue(
    names.every((name) => Object.hasOwn(managedBinds, name)) &&
      new Set(names).size === names.length,
    'ambiguous-storage-runtime',
  );
  const volumeBindings: Record<string, string> = {};
  for (const name of names) {
    const volumeRows: unknown = JSON.parse(docker(['volume', 'inspect', name]));
    requireValue(Array.isArray(volumeRows) && volumeRows.length === 1, 'ambiguous-storage-runtime');
    const volume = record(volumeRows[0]),
      options = record(volume.Options);
    requireValue(
      volume.Name === name &&
        volume.Driver === 'local' &&
        options.type === 'none' &&
        options.o === 'bind',
      'ambiguous-storage-runtime',
    );
    volumeBindings[name] = absolute(options.device);
  }
  const runtime: MigrationRuntime = {
    active: roots.length ? activeMountUsers(docker, roots, volumeBindings) : [],
    volumes: volumeBindings,
  };

  if (!ids.length) {
    return runtime;
  }

  const rows: unknown = JSON.parse(docker(['container', 'inspect', ...ids]));
  requireValue(Array.isArray(rows) && rows.length === ids.length, 'ambiguous-storage-runtime');
  const observed = new Set<string>();
  for (const item of rows) {
    const row = record(item);
    const { Id: id, Name: name } = row;
    const state = record(row.State);
    const config = record(row.Config);
    const labels = record(config.Labels);
    const project = labels['com.docker.compose.project'];
    const service = labels['com.docker.compose.service'];
    requireValue(
      typeof id === 'string' &&
        ids.includes(id) &&
        !observed.has(id) &&
        typeof project === 'string' &&
        projects.includes(project) &&
        typeof service === 'string' &&
        typeof name === 'string' &&
        typeof state.Running === 'boolean' &&
        typeof state.Status === 'string',
      'ambiguous-storage-runtime',
    );
    observed.add(id);

    if (state.Running || !['created', 'exited'].includes(state.Status)) {
      if (!runtime.active.includes(id)) {
        runtime.active.push(id);
      }
    }

    if (project !== 'system' || service !== 'bootstrapper') {
      continue;
    }

    requireValue(
      !runtime.controller &&
        name === '/system_bootstrapper_1' &&
        Array.isArray(config.Env) &&
        Array.isArray(row.Mounts),
      'ambiguous-storage-runtime',
    );
    const values: ObservedSelection = {};
    for (const environment of config.Env) {
      requireValue(typeof environment === 'string', 'ambiguous-storage-runtime');
      const key = environment.slice(0, environment.indexOf('='));

      if (selectorNames.has(key)) {
        requireValue(!Object.hasOwn(values, key), 'ambiguous-storage-runtime');
        values[key as Selector] = environment.slice(key.length + 1);
      }
    }
    const mounts = row.Mounts.map(record).filter((mount) => mount.Destination === '/state');
    requireValue(mounts.length === 1, 'ambiguous-storage-runtime');
    const mount = mounts[0];
    let directory: unknown;

    if (mount.Type === 'bind') {
      directory = mount.Source;
    } else {
      requireValue(
        mount.Type === 'volume' &&
          typeof mount.Name === 'string' &&
          Object.hasOwn(volumeBindings, mount.Name),
        'ambiguous-storage-runtime',
      );
      directory = volumeBindings[mount.Name];
    }

    runtime.controller = { id, stateDirectory: absolute(directory), selectors: values };
  }
  runtime.active.sort();
  return runtime;
}

function ownerFile(filename: string, maximum: number) {
  absolute(filename);
  requireValue(fs.realpathSync(filename) === filename, 'reconciliation-input-must-be-canonical');
  return readPrivateSnapshot(filename, maximum, { owner: process.geteuid?.(), mode: 0o600 });
}

export class StorageReconciliation {
  private readonly ports: ReconciliationPorts;

  constructor(
    readonly host = new HostInstallService(),
    ports?: Partial<ReconciliationPorts>,
  ) {
    this.ports = {
      mounts: nativeMounts,
      runtime: (roots) => inspectStorageRuntime(host, roots),
      acquire: (root) => {
        const held = new ControllerLeaseService();
        held.acquire({ root });
        return held;
      },
      replace: replaceOwned,
      ...ports,
    };
  }

  private observe(input: StorageReconciliationInput) {
    requireValue(this.host.rootUser(), 'storage-reconciliation-requires-root');
    requireValue(
      input.persistenceEnv !== input.selection,
      'separate-storage-reconciliation-selection-required',
    );
    const old = ownerFile(input.persistenceEnv, 1024 * 1024);
    const selection = ownerFile(input.selection, 64 * 1024);
    const proposed = proposedSelection(selection.bytes);
    const mounts = this.ports.mounts(proposed);
    requireValue(
      mounts.live.path === proposed.PERSISTENT_DIR && mounts.seed.path === proposed.SEED_DIR,
      'storage-mount-identity-changed',
    );
    const main = path.join(mounts.live.path, 'configuration/.docker.env');
    const savedConfiguration = ownerFile(main, 5 * 1024 * 1024);
    cube(savedConfiguration.bytes);
    const marker = path.join(mounts.live.path, '.system-bootstrapper-volume');
    requireValue(
      ownerFile(marker, 128).bytes.toString('utf8') === 'system-bootstrapper-persistence-v1\n',
      'unrecognized-live-storage',
    );
    requireValue(
      input.persistenceEnv !== main && input.selection !== main,
      'separate-storage-reconciliation-selection-required',
    );
    const savedHost = onlySelectors(environmentAssignments(old.bytes.toString('utf8')));
    const previous = storageEnvironment(savedHost).PERSISTENT_DIR;
    const runtime = this.ports.runtime([
      proposed.PERSISTENT_DIR,
      proposed.SEED_DIR,
      ...[previous, savedHost.SEED_DIR]
        .filter((value): value is string => Boolean(value))
        .map(absolute),
    ]);
    const blocked: string[] = [];

    if (runtime.active.length) {
      blocked.push('stop-owned-platform-writers-before-reconciliation');
    }

    if (
      previous &&
      previous !== proposed.PERSISTENT_DIR &&
      fs.lstatSync(absolute(previous), { throwIfNoEntry: false })
    ) {
      blocked.push('detach-old-live-storage-before-changing-directory');
    }

    if (
      Object.entries(runtime.volumes ?? {}).some(
        ([name, source]) =>
          !Object.hasOwn(managedBinds, name) ||
          source !== path.join(proposed.PERSISTENT_DIR, managedBinds[name]),
      )
    ) {
      blocked.push('existing-platform-volume-bindings-point-to-other-storage');
    }

    const report: Omit<StorageReconciliationPlan, 'confirmSha256'> = {
      format: 'system-storage-reconciliation-v1',
      persistenceEnv: input.persistenceEnv,
      savedHost,
      savedConfiguration: onlySelectors(
        environmentAssignments(savedConfiguration.bytes.toString('utf8')),
      ),
      runtime,
      proposed,
      mounts,
      blocked,
      activationRequired:
        runtime.controller?.stateDirectory !== path.dirname(main) ||
        selectors.some((key) => (runtime.controller?.selectors[key] || '') !== proposed[key]),
    };
    const identity = [old, selection, savedConfiguration].map(({ bytes, stat }) => ({
      sha256: bytesSha(bytes),
      dev: stat.dev,
      ino: stat.ino,
      ctimeMs: stat.ctimeMs,
    }));
    const confirmSha256 = bytesSha(Buffer.from(JSON.stringify({ report, identity })));
    return { report: { ...report, confirmSha256 }, old };
  }

  plan(input: StorageReconciliationInput): StorageReconciliationPlan {
    return this.observe(input).report;
  }

  apply(input: StorageReconciliationInput, confirmation: string) {
    const initial = this.observe(input).report;
    requireValue(initial.confirmSha256 === confirmation, 'storage-reconciliation-plan-changed');
    requireValue(
      initial.blocked.length === 0,
      initial.blocked[0] || 'storage-reconciliation-blocked',
    );
    const held = this.ports.acquire(initial.mounts.live.path);
    let uncertain = false;
    try {
      const { report, old } = this.observe(input);
      requireValue(
        report.confirmSha256 === confirmation && report.blocked.length === 0,
        'storage-reconciliation-plan-changed',
      );
      const bytes = replaceSelectors(old.bytes.toString('utf8'), report.proposed);
      const observed = ownerFile(input.persistenceEnv, 1024 * 1024);
      requireValue(
        observed.stat.dev === old.stat.dev &&
          observed.stat.ino === old.stat.ino &&
          observed.stat.ctimeMs === old.stat.ctimeMs &&
          observed.bytes.equals(old.bytes),
        'storage-reconciliation-plan-changed',
      );
      try {
        this.ports.replace(input.persistenceEnv, bytes, {
          uid: old.stat.uid,
          gid: old.stat.gid,
          mode: old.stat.mode & 0o777,
        });
        requireValue(
          ownerFile(input.persistenceEnv, 1024 * 1024).bytes.equals(bytes),
          'storage-selector-readback-mismatch',
        );
      } catch (error) {
        uncertain = true;
        throw new StorageError('storage-selector-update-unconfirmed', true, { cause: error });
      }
      return {
        status: 'updated',
        activationRequired: true,
        live: report.mounts.live.path,
        seed: report.mounts.seed.path,
      };
    } finally {
      if (uncertain) {
        held.detach();
      } else {
        held.release();
      }
    }
  }
}
