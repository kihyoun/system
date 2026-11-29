import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ProcessRunner, nativeProcess } from '../../common/runtime/process';
import { uncertainFailure } from '../../common/runtime/operationError';
import { canonicalWizardEntry } from '../project-lifecycle/canonicalWizardReceipt';
import { StorageError, preserveStorageFailure, requireValue } from './types';
import {
  directory,
  backupInterrupted,
  operationDirectory,
  readBackupStatus,
  readRecordFile,
  writeStatus,
  sha256,
  type CompletedSeed,
  type BackupStatus,
} from './backupRecord';
import { seedIdentity, verifyBackupZip } from './backupPair';
import { seedGenerationIdentity } from './manifest';
import {
  readSystemBetaBackupBinding,
  verifySystemBetaBackupBinding,
  type SystemBetaBackupBinding,
} from './systemBetaBackupBinding';

export { directory, writeStatus } from './backupRecord';
export type { CompletedSeed, BackupStatus } from './backupRecord';
import { helperLeaseReleased } from './lease';
export type PreviewNormalizer = (input: unknown) => unknown;
interface SeedAssociation extends CompletedSeed {
  format: 'system-backup-pair-v1';
  status: 'matched-completed-seed';
  verified: true;
  operation: string;
  capturedAt: string;
  configurationFiles: { filename: string; sha256: string }[];
  systemBetaBinding?: SystemBetaBackupBinding;
}

export interface ConfigurationCapture {
  main: { data: string };
  projects: { filename: string; data: string }[];
  previewSetup?: unknown;
  systemBetaBinding?: SystemBetaBackupBinding;
}
export interface BackupWorkflowOptions {
  state: string;
  seed: string;
  certbot: string;
  id: string;
  seedTarget?: string;
  harvest(token: string): void;
  exporter(input: string, output: string): void;
  normalizePreview: PreviewNormalizer;
  now?: () => string;
}
export function capture(state: string, normalizePreview: PreviewNormalizer) {
  const systemBetaBinding = readSystemBetaBackupBinding(state);
  const names = fs
    .readdirSync(path.join(state, '.projects.env'))
    .filter((name) => /^\.[A-Za-z0-9_.-]+\.env$/.test(name))
    .sort();
  const read = (filename: string) => {
    const full = path.join(state, filename),
      stat = fs.lstatSync(full);
    requireValue(
      stat.isFile() && !stat.isSymbolicLink() && stat.size <= 5000000,
      'unsafe-configuration-input',
    );
    return fs.readFileSync(full, 'utf8');
  };
  const main = read('.docker.env');
  requireValue(
    main.charCodeAt(807) === 36 &&
      crypto.createHash('md5').update(main.slice(0, 1184)).digest('hex') ===
        'bd4a8426355824593a5e21ad759830c1',
    'configuration-cube-mismatch',
  );
  const projects = names.map((filename) => ({ filename, data: read('.projects.env/' + filename) }));
  requireValue(
    Buffer.byteLength(main) +
      projects.reduce((sum, item) => sum + Buffer.byteLength(item.data), 0) <=
      50000000,
    'configuration-backup-is-too-large',
  );
  const captured: ConfigurationCapture = { main: { data: main }, projects };

  if (systemBetaBinding) {
    const wizard = projects.find(
      ({ filename }) => filename === path.basename(canonicalWizardEntry),
    );
    captured.systemBetaBinding = verifySystemBetaBackupBinding(
      systemBetaBinding,
      wizard && Buffer.from(wizard.data),
    ).binding;
  }

  const intentFile = path.join(state, 'preview-setup.json');

  if (fs.existsSync(intentFile)) {
    const stat = fs.lstatSync(intentFile);
    requireValue(
      stat.isFile() && !stat.isSymbolicLink() && stat.size <= 100000,
      'unsafe-preview-setup-input',
    );
    const saved = JSON.parse(fs.readFileSync(intentFile, 'utf8'));
    captured.previewSetup = normalizePreview(saved.settings);
  }

  return captured;
}
export function checksums(input: ConfigurationCapture) {
  return [
    { filename: '.docker.env', sha256: sha256(input.main.data) },
    ...input.projects.map((file) => ({
      filename: '.projects.env/' + file.filename,
      sha256: sha256(file.data),
    })),
  ];
}
export function completed(seed: string): CompletedSeed {
  // Harvest already verified every payload byte before atomic publication.
  return seedIdentity(seedGenerationIdentity(seed));
}

export function runWorkflow({
  state,
  seed,
  certbot,
  id,
  harvest,
  exporter,
  normalizePreview,
  seedTarget = seed,
  now = () => new Date().toISOString(),
}: BackupWorkflowOptions): BackupStatus {
  const root = operationDirectory(state, id);
  const initial = fs.existsSync(path.join(root, 'status.json'))
    ? readBackupStatus(state, id)
    : undefined;
  requireValue(
    !initial || (initial.state === 'working' && initial.phase === 'preflight'),
    'backup-operation-already-started',
  );
  const startedAt = initial?.startedAt ?? now();
  let result: BackupStatus = {
    format: 'system-coordinated-backup-v1',
    id,
    startedAt,
    state: 'working',
    phase: 'capturing-configuration',
    seed: null,
    configuration: { status: 'pending' },
    retention: initial?.retention === 'managed' ? 'managed' : 'protected',
    retentionPhase: initial?.retentionPhase,
  };
  const update = (changes: Partial<BackupStatus>) => {
    const updated = { ...result, ...changes };
    writeStatus(root, updated);
    result = updated;
  };
  const lock = path.join(certbot, '.system-bootstrapper-certificate-lock');
  let held = false,
    token: string | undefined,
    prior: CompletedSeed | null = null,
    failure: unknown,
    uncertain = false;
  try {
    try {
      prior = completed(seed);
    } catch {
      /* A first Harvest need not have a prior Seed. */
    }
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
    } catch {
      throw Error('certificate-operation-busy');
    }
    held = true;
    token = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(path.join(lock, 'coordinated-owner'), token, {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    update({});
    const { systemBetaBinding, ...captured } = capture(state, normalizePreview);
    const capturedAt = now(),
      files = checksums(captured);
    update({ phase: 'harvesting' });
    harvest(token);
    const snapshot = completed(seed);
    requireValue(!prior || snapshot.generation !== prior.generation, 'new-completed-seed-required');
    update({
      phase: 'exporting-configuration',
      seed: {
        ...snapshot,
        location: path.join(seedTarget, 'snapshots', snapshot.generation),
        status: 'completed',
      },
    });
    const finalCapture = capture(state, normalizePreview);
    requireValue(
      isDeepStrictEqual(files, checksums(finalCapture)) &&
        isDeepStrictEqual(captured.previewSetup, finalCapture.previewSetup) &&
        isDeepStrictEqual(systemBetaBinding, finalCapture.systemBetaBinding),
      'configuration-changed-during-backup',
    );
    const seedAssociation: SeedAssociation = {
      format: 'system-backup-pair-v1',
      status: 'matched-completed-seed',
      verified: true,
      operation: id,
      ...snapshot,
      capturedAt,
      configurationFiles: files,
      ...(systemBetaBinding && { systemBetaBinding }),
    };
    const inputPath = path.join(root, 'configuration-input.json'),
      output = path.join(root, 'bootstrapper.zip');
    fs.writeFileSync(inputPath, JSON.stringify({ ...captured, seedAssociation }), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    let exportFailure: unknown;
    try {
      exporter(inputPath, output);
    } catch (error) {
      exportFailure = error;
    }
    try {
      fs.unlinkSync(inputPath);
    } catch (error) {
      exportFailure = preserveStorageFailure(exportFailure, error, true);
    }

    if (exportFailure !== undefined) {
      throw exportFailure;
    }

    const bytes = readRecordFile(output, 50 * 1024 ** 2);
    update({ phase: 'verifying-pair' });
    verifyBackupZip(bytes, id, snapshot, files, { systemBetaBinding });
    const verifiedAt = now();
    update({
      state: 'ready',
      pairAvailability: 'available',
      pairVerifiedAt: verifiedAt,
      phase: 'awaiting-download',
      completedAt: verifiedAt,
      configuration: {
        status: 'ready',
        filename: 'bootstrapper.zip',
        sha256: sha256(bytes),
        download: 'not-confirmed',
      },
    });
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error('coordinated-backup-failed');
    failure = error;
    uncertain = uncertainFailure(error);
    let snapshot;
    try {
      snapshot = completed(seed);
    } catch {
      /* Keep prior successful status if still readable. */
    }
    const fresh = snapshot && (!prior || snapshot.generation !== prior.generation);
    try {
      update({
        state: uncertain ? 'interrupted' : fresh ? 'partial' : 'failed',
        phase: uncertain ? 'needs-inspection' : 'failed',
        completedAt: now(),
        seed:
          fresh && snapshot
            ? {
                ...snapshot,
                location: path.join(seedTarget, 'snapshots', snapshot.generation),
                status: result.seed ? 'completed' : 'completed-resumption-unconfirmed',
              }
            : null,
        configuration: { status: 'unavailable' },
        error: /^[a-z][a-z0-9-]+$/.test(error.message)
          ? error.message
          : 'coordinated-backup-failed',
      });
    } catch (statusError) {
      failure = preserveStorageFailure(failure, statusError);
    }
  } finally {
    if (held && !uncertain) {
      try {
        requireValue(
          fs.readFileSync(path.join(lock, 'coordinated-owner'), 'utf8') === token,
          'certificate-lease-owner-changed',
        );
        fs.unlinkSync(path.join(lock, 'coordinated-owner'));
        fs.rmdirSync(lock);
      } catch (error) {
        const cleanup = new StorageError('certificate-lease-cleanup-failed', true, {
          cause: error,
        });
        try {
          update(
            result.pairVerifiedAt
              ? backupInterrupted(result, cleanup.code)
              : {
                  state: result.seed ? 'partial' : 'failed',
                  phase: 'needs-inspection',
                  error: result.error || cleanup.code,
                  configuration: { status: 'unavailable' },
                },
          );
        } catch (statusError) {
          failure = preserveStorageFailure(failure, statusError);
        }
        failure = preserveStorageFailure(failure, cleanup, true);
      }
    }
  }

  if (failure !== undefined) {
    throw failure;
  }

  return result;
}
export function helperCompleted(state: string, id: string, helperName: string) {
  const root = directory(state, id),
    status = JSON.parse(fs.readFileSync(path.join(root, 'status.json'), 'utf8'));
  const released = helperLeaseReleased(state, helperName);

  if (!released && status.state === 'ready') {
    writeStatus(root, backupInterrupted(status, 'storage-lease-release-unconfirmed'));
  }

  if (!released || status.state !== 'ready') {
    return false;
  }

  writeStatus(root, { ...status, helperCompletedAt: new Date().toISOString() });
  return true;
}
export function exportZip(input: string, output: string, runner: ProcessRunner = nativeProcess) {
  runner.run(
    process.execPath,
    ['/opt/system-bootstrapper/export-configuration.cjs', input, output],
    { timeout: 120000 },
  );
}
