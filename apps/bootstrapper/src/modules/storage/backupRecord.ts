import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { requireValue } from './types';
import { durableDirectory } from './manifest';

export interface CompletedSeed {
  generation: string;
  manifest: string;
  manifestSha256: string;
  completedAt: string;
  gitlabImage: string;
  gitlabImageId: string;
}
export interface BackupStatus {
  format: string;
  id: string;
  startedAt: string;
  state: string;
  phase: string;
  seed: (CompletedSeed & { location: string; status: string }) | null;
  configuration: { status: string; filename?: string; sha256?: string; download?: string };
  completedAt?: string;
  helperCompletedAt?: string;
  error?: string;
  retention?: 'managed' | 'protected';
  pairAvailability?: 'available' | 'expired';
  pairVerifiedAt?: string;
  retentionPhase?: 'pending' | 'pruning' | 'finished' | 'incomplete';
  retentionError?: 'seed-retention-incomplete';
  elapsedMs?: number;
}
export const sha256 = (bytes: string | Buffer) =>
  crypto.createHash('sha256').update(bytes).digest('hex');
export function directory(state: string, id: unknown) {
  requireValue(typeof id === 'string' && id.length === 32, 'invalid-backup-operation');
  // Hex decoding may stop at an invalid digit. Only the exact canonical ID names a record.
  const name = Buffer.from(id, 'hex').toString('hex');
  requireValue(name === id, 'invalid-backup-operation');
  return path.join(backupDirectory(state), name);
}
export function writeStatus(root: string, value: BackupStatus) {
  const pending = path.join(root, '.status-' + crypto.randomBytes(12).toString('hex'));
  fs.writeFileSync(pending, JSON.stringify(value) + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  });
  try {
    fs.renameSync(pending, path.join(root, 'status.json'));
    durableDirectory(root);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

export function backupDirectory(state: string) {
  return path.join(state, '.coordinated-backups');
}

function realDirectory(filename: string) {
  requireValue(
    fs.realpathSync(filename) === filename && fs.lstatSync(filename).isDirectory(),
    'unsafe-backup-directory',
  );
}

export function operationDirectory(state: string, id: string, create = false) {
  const root = directory(state, id);

  if (create) {
    realDirectory(state);
    const parent = backupDirectory(state);
    try {
      fs.mkdirSync(parent, { mode: 0o700 });
      durableDirectory(state);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
    realDirectory(parent);
    fs.mkdirSync(root, { mode: 0o700 });
    durableDirectory(parent);
  }

  realDirectory(root);
  return root;
}

export function readRecordFile(filename: string, maximum: number, privateFile = true): Buffer {
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const stat = fs.fstatSync(fd);
    requireValue(
      stat.isFile() &&
        (!privateFile || (stat.nlink === 1 && (stat.mode & 0o077) === 0)) &&
        stat.size <= maximum,
      'invalid-backup-file',
    );
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      requireValue(count > 0, 'backup-file-changed');
      offset += count;
    }
    requireValue(fs.readSync(fd, Buffer.alloc(1), 0, 1, null) === 0, 'backup-file-changed');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

export function object(value: unknown): Record<string, unknown> {
  requireValue(
    !!value && typeof value === 'object' && !Array.isArray(value),
    'invalid-backup-record',
  );
  return value as Record<string, unknown>;
}

export function readBackupStatus(state: string, id: string): BackupStatus {
  const root = operationDirectory(state, id);
  return decodeBackupStatus(
    JSON.parse(readRecordFile(path.join(root, 'status.json'), 64 * 1024).toString()),
    id,
  );
}

export function decodeBackupStatus(value: unknown, id?: string): BackupStatus {
  const status = object(value);
  const code = (input: unknown): input is string =>
    typeof input === 'string' && /^[a-z][a-z0-9-]{0,120}$/.test(input);
  const config = object(status.configuration);
  requireValue(
    status.format === 'system-coordinated-backup-v1' &&
      typeof status.id === 'string' &&
      /^[a-f0-9]{32}$/.test(status.id) &&
      (id === undefined || status.id === id) &&
      code(status.phase) &&
      typeof status.state === 'string' &&
      ['working', 'ready', 'partial', 'failed', 'interrupted'].includes(status.state) &&
      validDate(status.startedAt) &&
      code(config.status),
    'invalid-backup-status',
  );
  const completedAt = validDate(status.completedAt) ? status.completedAt : undefined;
  const settled = validDate(status.helperCompletedAt) ? status.helperCompletedAt : undefined;
  const elapsed =
    Date.parse(settled ?? completedAt ?? new Date().toISOString()) - Date.parse(status.startedAt);
  let seed: BackupStatus['seed'] = null;

  if (status.seed !== null && status.seed !== undefined) {
    const row = object(status.seed);
    const { generation, manifest, manifestSha256, gitlabImage, gitlabImageId, location } = row;
    requireValue(
      typeof generation === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(generation) &&
        manifest === `snapshots/${generation}/manifest.json` &&
        validDigest(manifestSha256) &&
        validDate(row.completedAt) &&
        typeof gitlabImage === 'string' &&
        typeof gitlabImageId === 'string' &&
        code(row.status) &&
        typeof location === 'string',
      'invalid-backup-status-seed',
    );
    seed = {
      generation,
      manifest,
      manifestSha256,
      completedAt: row.completedAt,
      gitlabImage,
      gitlabImageId,
      location,
      status: row.status,
    };
  }

  return {
    format: status.format,
    id: status.id,
    startedAt: status.startedAt,
    state: status.state,
    phase: status.phase,
    seed,
    configuration: {
      status: config.status,
      filename: config.filename === 'bootstrapper.zip' ? config.filename : undefined,
      sha256: validDigest(config.sha256) ? config.sha256 : undefined,
      download: config.download === 'not-confirmed' ? config.download : undefined,
    },
    completedAt,
    pairVerifiedAt: validDate(status.pairVerifiedAt) ? status.pairVerifiedAt : undefined,
    helperCompletedAt: settled,
    error: code(status.error) ? status.error : undefined,
    retention:
      status.retention === 'managed' || status.retention === 'protected'
        ? status.retention
        : undefined,
    pairAvailability:
      status.pairAvailability === 'available' || status.pairAvailability === 'expired'
        ? status.pairAvailability
        : undefined,
    retentionPhase:
      status.retentionPhase === 'pending' ||
      status.retentionPhase === 'pruning' ||
      status.retentionPhase === 'finished' ||
      status.retentionPhase === 'incomplete'
        ? status.retentionPhase
        : undefined,
    retentionError:
      status.retentionError === 'seed-retention-incomplete' ? status.retentionError : undefined,
    elapsedMs: Math.max(0, elapsed),
  };
}

export function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function latestBackupId(state: string): string | undefined {
  const root = backupDirectory(state);
  try {
    realDirectory(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    throw error;
  }

  let latest: BackupStatus | undefined;
  for (const id of fs
    .readdirSync(root)
    .filter((name) => /^[a-f0-9]{32}$/.test(name))
    .sort()) {
    try {
      const status = readBackupStatus(state, id);

      if (!latest || Date.parse(status.startedAt) > Date.parse(latest.startedAt)) {
        latest = status;
      }
    } catch {
      // Unreadable or unrelated directories have no discoverable operation.
    }
  }
  return latest?.id;
}

export function backupInterrupted(status: BackupStatus, error: string): BackupStatus {
  return {
    ...status,
    state: 'interrupted',
    phase: 'needs-inspection',
    completedAt: status.completedAt ?? new Date().toISOString(),
    error: status.error ?? error,
    configuration: status.pairVerifiedAt ? status.configuration : { status: 'unavailable' },
  };
}
