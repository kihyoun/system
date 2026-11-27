import fs from 'node:fs';
import path from 'node:path';
import { fileLock } from '../../common/runtime/fileLock';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { readPrivateInput } from '../host/privateInput';
import { record } from '../release/sourceIdentity';
import { absolute } from './validation';
import { requireValue } from './types';
import { durableDirectory } from './manifest';

export interface RemoteBackupTarget {
  directory: string;
  identity: string;
  keep?: number;
  protected: ReadonlySet<string>;
  device: bigint;
  inode: bigint;
}

export function backupTargetName(name: string): string {
  requireValue(/^[a-z][a-z0-9-]{0,62}$/.test(name), 'invalid-backup-target-name');
  return name;
}

function trustedDirectory(directory: string): void {
  for (let parent = directory; ; parent = path.dirname(parent)) {
    const stat = fs.lstatSync(parent);
    requireValue(
      stat.isDirectory() &&
        stat.uid === 0 &&
        ((stat.mode & 0o022) === 0 || (stat.mode & 0o1000) !== 0),
      'unsafe-backup-destination-parent',
    );

    if (parent === '/') {
      return;
    }
  }
}

/** The receiver owns its selection. The SSH client cannot choose a server path or retention limit. */
export function remoteBackupTarget(
  name: string,
  directory = '/etc/system-bootstrapper/backup-targets',
  runner: ProcessRunner = nativeProcess,
): RemoteBackupTarget {
  trustedDirectory(absolute(directory));
  const selection = record(
    JSON.parse(
      readPrivateInput(path.join(directory, backupTargetName(name) + '.json'), 16384, {
        owner: 0,
        mode: 0o600,
      }).toString(),
    ),
  );
  const root = absolute(selection.directory),
    mount = absolute(selection.mount);
  requireValue(
    selection.format === 'system-backup-destination-v1' &&
      typeof selection.identity === 'string' &&
      /^[a-f0-9]{32}$/.test(selection.identity) &&
      typeof selection.uuid === 'string' &&
      /^[a-zA-Z0-9-]{1,128}$/.test(selection.uuid) &&
      root.startsWith(mount + '/') &&
      fs.realpathSync(root) === root &&
      fs.realpathSync(mount) === mount,
    'invalid-backup-destination',
  );
  trustedDirectory(root);
  const stat = fs.lstatSync(root, { bigint: true });
  requireValue(
    stat.isDirectory() && stat.uid === 0n && (stat.mode & 0o777n) === 0o700n,
    'unsafe-backup-destination',
  );
  const mounts = record(
    JSON.parse(
      runner.run('findmnt', ['--json', '--output', 'TARGET,UUID', '--target', root]).stdout,
    ),
  ).filesystems;
  requireValue(
    Array.isArray(mounts) &&
      mounts.length === 1 &&
      record(mounts[0]).target === mount &&
      record(mounts[0]).uuid === selection.uuid,
    'backup-destination-mount-mismatch',
  );
  const keep =
    selection.keep === undefined || selection.keep === 'all' ? undefined : selection.keep;
  requireValue(
    keep === undefined || (typeof keep === 'number' && Number.isSafeInteger(keep) && keep > 0),
    'invalid-backup-destination-retention',
  );
  const pins = selection.protectedOperations ?? [];
  requireValue(
    Array.isArray(pins) && pins.every((id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)),
    'invalid-backup-destination-pins',
  );
  return {
    directory: root,
    identity: selection.identity,
    keep,
    protected: new Set<string>(pins),
    device: stat.dev,
    inode: stat.ino,
  };
}

export function privateBackupDirectory(parent: string, name: string): string {
  const directory = path.join(parent, name);
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    durableDirectory(parent);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
  const stat = fs.lstatSync(directory);
  requireValue(
    stat.isDirectory() &&
      stat.uid === process.getuid!() &&
      (stat.mode & 0o077) === 0 &&
      fs.realpathSync(directory) === directory &&
      stat.dev === fs.statSync(parent).dev,
    'unsafe-backup-directory',
  );
  return directory;
}

/** The persistent lock inode also pins the target filesystem during publication. */
export async function withBackupTarget<T>(
  target: RemoteBackupTarget,
  action: () => Promise<T>,
): Promise<T> {
  const descriptor = fs.openSync(
    target.directory,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  let release: (() => void) | undefined;
  try {
    const observed = fs.fstatSync(descriptor, { bigint: true });
    requireValue(
      observed.dev === target.device && observed.ino === target.inode,
      'backup-destination-changed',
    );
    release = fileLock(path.join(target.directory, '.catalog-lock'));
    const locked = fs.statSync(target.directory, { bigint: true });
    requireValue(
      locked.dev === observed.dev && locked.ino === observed.ino,
      'backup-destination-changed',
    );
    const marker = path.join(target.directory, '.catalog-identity');

    if (!fs.lstatSync(marker, { throwIfNoEntry: false })) {
      requireValue(
        fs.readdirSync(target.directory).every((name) => name === '.catalog-lock'),
        'unowned-backup-destination',
      );
      fs.writeFileSync(marker, target.identity + '\n', { flag: 'wx', mode: 0o600, flush: true });
      durableDirectory(target.directory);
    }

    requireValue(
      readPrivateInput(marker, 128, { owner: process.getuid!(), mode: 0o600 }).toString() ===
        target.identity + '\n',
      'backup-destination-identity-mismatch',
    );
    for (const name of ['pairs', 'incoming']) {
      privateBackupDirectory(target.directory, name);
    }
    return await action();
  } finally {
    try {
      release?.();
    } finally {
      fs.closeSync(descriptor);
    }
  }
}
