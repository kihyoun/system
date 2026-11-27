import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ConfigurationBackupArchive } from '../../common/runtime/configurationBackupArchive';
import { verify } from './manifest';
import { requireValue } from './types';
import {
  backupDirectory,
  object,
  operationDirectory,
  readBackupStatus,
  readRecordFile,
  sha256,
  validDate,
  validDigest,
  writeStatus,
  type BackupStatus,
  type CompletedSeed,
} from './backupRecord';

const archiveName = 'bootstrapper.zip';
const archiveLimit = 50 * 1024 ** 2;
const environmentEntry = /^(?:\.docker\.env|\.projects\.env\/\.[A-Za-z0-9_.-]+\.env)$/;

export interface BackupPair {
  format: 'system-backup-pair-export-v1';
  operation: string;
  startedAt: string;
  completedAt: string;
  seed: CompletedSeed;
  configuration: { filename: 'bootstrapper.zip'; sha256: string };
}

export function parseBackupPair(value: unknown): BackupPair {
  const record = object(value);
  const config = object(record.configuration);
  const seed = seedIdentity(record.seed);
  requireValue(
    record.format === 'system-backup-pair-export-v1' &&
      typeof record.operation === 'string' &&
      /^[a-f0-9]{32}$/.test(record.operation) &&
      validDate(record.startedAt) &&
      validDate(record.completedAt) &&
      config.filename === archiveName &&
      validDigest(config.sha256) &&
      Object.keys(record).length === 6 &&
      Object.keys(config).length === 2 &&
      Object.keys(object(record.seed)).length === 6,
    'invalid-backup-pair-descriptor',
  );
  return {
    format: record.format,
    operation: record.operation,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    seed,
    configuration: { filename: archiveName, sha256: config.sha256 },
  };
}

export type PairedSeedEligibility = ReadonlyMap<string, { manifestSha256: string; expire(): void }>;

function seedIdentity(value: unknown): CompletedSeed {
  const { generation, manifest, manifestSha256, completedAt, gitlabImage, gitlabImageId } =
    object(value);
  requireValue(
    typeof generation === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(generation) &&
      manifest === `snapshots/${generation}/manifest.json` &&
      validDigest(manifestSha256) &&
      validDate(completedAt) &&
      typeof gitlabImage === 'string' &&
      gitlabImage.length > 0 &&
      typeof gitlabImageId === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(gitlabImageId),
    'invalid-backup-seed-identity',
  );
  return { generation, manifest, manifestSha256, completedAt, gitlabImage, gitlabImageId };
}

/** Check the two portable metadata copies and every captured configuration checksum. */
export function verifyBackupZip(
  bytes: Buffer,
  id: string,
  seed: CompletedSeed,
  expectedFiles?: { filename: string; sha256: string }[],
) {
  return verifyArchive(new ConfigurationBackupArchive(bytes), id, seed, expectedFiles);
}

function verifyArchive(
  archive: ConfigurationBackupArchive,
  id: string,
  seed: CompletedSeed,
  expectedFiles?: { filename: string; sha256: string }[],
) {
  const recovery = object(JSON.parse(archive.read('recovery.json', 2 * 1024 ** 2).toString()));
  const config = object(JSON.parse(archive.read('bootstrapper.json', archiveLimit).toString()));
  const association = object(recovery.seed);
  const { configurationFiles } = association;
  requireValue(
    recovery.format === 'system-configuration-recovery-v1' &&
      isDeepStrictEqual(config.recovery, recovery) &&
      association.format === 'system-backup-pair-v1' &&
      association.status === 'matched-completed-seed' &&
      association.verified === true &&
      association.operation === id &&
      validDate(association.capturedAt) &&
      isDeepStrictEqual(seedIdentity(association), seedIdentity(seed)) &&
      Array.isArray(configurationFiles) &&
      configurationFiles.length <= 1000,
    'configuration-seed-pair-mismatch',
  );
  const files = configurationFiles.map((value: unknown) => {
    const { filename, sha256: digest } = object(value);
    requireValue(
      typeof filename === 'string' && environmentEntry.test(filename) && validDigest(digest),
      'invalid-backup-configuration-entry',
    );
    return { filename, sha256: digest };
  });
  const names = files.map((file) => file.filename);
  const archiveNames = archive.names();
  requireValue(
    archiveNames.every(
      (name) =>
        environmentEntry.test(name) ||
        ['bootstrapper.json', 'recovery.json', 'RECOVERY.md', '.projects.env/'].includes(name),
    ),
    'unexpected-configuration-backup-entry',
  );
  requireValue(
    names[0] === '.docker.env' &&
      new Set(names).size === names.length &&
      isDeepStrictEqual(
        [...names].sort(),
        archiveNames.filter((name) => environmentEntry.test(name)).sort(),
      ) &&
      (!expectedFiles || isDeepStrictEqual(files, expectedFiles)),
    'configuration-backup-file-set-mismatch',
  );
  let remaining = 50_000_000;
  for (const file of files) {
    const payload = archive.read(file.filename, Math.min(remaining, 5_000_000));
    remaining -= payload.length;
    requireValue(sha256(payload) === file.sha256, 'configuration-backup-entry-checksum-mismatch');
  }
  return files;
}

function artifactsReady(status: BackupStatus): boolean {
  return (
    (status.state === 'ready' && validDate(status.helperCompletedAt)) ||
    (status.state === 'interrupted' &&
      status.phase === 'needs-inspection' &&
      validDate(status.pairVerifiedAt))
  );
}

function readConfiguration(state: string, id: string, status: BackupStatus) {
  requireValue(
    artifactsReady(status) &&
      status.configuration.status === 'ready' &&
      status.configuration.filename === archiveName &&
      validDigest(status.configuration.sha256) &&
      status.seed?.status === 'completed' &&
      validDate(status.completedAt),
    'configuration-backup-unavailable',
  );
  const filename = path.join(operationDirectory(state, id), archiveName);
  const bytes = readRecordFile(filename, archiveLimit);
  requireValue(
    sha256(bytes) === status.configuration.sha256,
    'configuration-backup-checksum-mismatch',
  );
  const seed = seedIdentity(status.seed);
  verifyBackupZip(bytes, id, seed);
  return {
    filename,
    sha256: status.configuration.sha256,
    seed,
    bytes,
    completedAt: status.completedAt,
  };
}

export function readBackupConfiguration(state: string, id: string) {
  return readConfiguration(state, id, readBackupStatus(state, id));
}

export function verifyBackupAvailability(state: string, status: BackupStatus): BackupStatus {
  if (!artifactsReady(status)) {
    return status;
  }

  try {
    readConfiguration(state, status.id, status);
  } catch {
    return {
      ...status,
      state: 'partial',
      phase: 'verification-failed',
      configuration: { status: 'unavailable' },
      error: 'configuration-backup-verification-failed',
    };
  }
  return status;
}

export function readBackupPair(
  state: string,
  id: string,
  seedRoot?: string,
): {
  pair: BackupPair;
  bytes: Buffer;
} {
  const status = readBackupStatus(state, id);
  requireValue(status.pairAvailability !== 'expired', 'paired-seed-expired');
  const { seed, bytes, sha256: digest, completedAt } = readConfiguration(state, id, status);

  if (seedRoot !== undefined) {
    verifyBackupSeed(seedRoot, seed);
  }

  const latest = readBackupStatus(state, id);
  requireValue(
    latest.pairAvailability !== 'expired' &&
      artifactsReady(latest) &&
      latest.state === status.state &&
      latest.pairVerifiedAt === status.pairVerifiedAt &&
      latest.helperCompletedAt === status.helperCompletedAt &&
      latest.configuration.sha256 === digest &&
      isDeepStrictEqual(latest.seed, status.seed),
    'paired-backup-changed',
  );
  return {
    pair: {
      format: 'system-backup-pair-export-v1',
      operation: id,
      startedAt: status.startedAt,
      completedAt,
      seed,
      configuration: { filename: archiveName, sha256: digest },
    },
    bytes,
  };
}

export function verifyBackupSeed(seedRoot: string, seed: CompletedSeed): string {
  seedIdentity(seed);
  const snapshot = matchingManifest(seedRoot, seed);
  const verified = verify(snapshot, false);
  requireValue(
    verified.completedAt === seed.completedAt &&
      verified.gitlabImage === seed.gitlabImage &&
      verified.gitlabImageId === seed.gitlabImageId,
    'completed-seed-manifest-mismatch',
  );
  matchingManifest(seedRoot, seed);
  return snapshot;
}

function matchingManifest(seedRoot: string, seed: CompletedSeed): string {
  const snapshot = path.join(seedRoot, 'snapshots', seed.generation);
  requireValue(fs.realpathSync(snapshot) === snapshot, 'unsafe-seed-generation');
  const manifest = readRecordFile(path.join(seedRoot, seed.manifest), 64 * 1024 ** 2, false);
  requireValue(sha256(manifest) === seed.manifestSha256, 'completed-seed-manifest-mismatch');
  const recorded = object(JSON.parse(manifest.toString()));
  requireValue(
    recorded.format === 'system-bootstrapper-seed-v2' &&
      recorded.consistency === 'gitlab-stopped' &&
      recorded.completedAt === seed.completedAt &&
      recorded.gitlabImage === seed.gitlabImage &&
      recorded.gitlabImageId === seed.gitlabImageId,
    'completed-seed-manifest-mismatch',
  );
  return snapshot;
}

export function pairedSeedForRestore(
  filename: string,
  seedRoot: string,
):
  | {
      generation: string;
      manifestSha256: string;
    }
  | undefined {
  const archive = new ConfigurationBackupArchive(readRecordFile(filename, archiveLimit, false));
  const names = archive.names();
  const metadata = (name: string) =>
    names.includes(name)
      ? object(JSON.parse(archive.read(name, archiveLimit).toString()))
      : undefined;
  const recovery = metadata('recovery.json');
  const configuration = metadata('bootstrapper.json');
  const association = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value !== 'object' || !value || Array.isArray(value)) {
      return undefined;
    }

    const seed = object(value).seed;
    return seed && typeof seed === 'object' && !Array.isArray(seed) ? object(seed) : undefined;
  };
  const portable = association(recovery);
  const embedded = association(configuration?.recovery);
  const bound = (value?: Record<string, unknown>) =>
    value &&
    (value.format === 'system-backup-pair-v1' ||
      value.status === 'matched-completed-seed' ||
      value.verified === true);

  if (!bound(portable) && !bound(embedded)) {
    return undefined;
  }

  requireValue(
    portable && typeof portable.operation === 'string' && /^[a-f0-9]{32}$/.test(portable.operation),
    'configuration-seed-pair-mismatch',
  );
  const identity = seedIdentity(portable);
  verifyArchive(archive, portable.operation, identity);
  matchingManifest(seedRoot, identity);
  return { generation: identity.generation, manifestSha256: identity.manifestSha256 };
}

export function eligiblePairedSeeds(
  state: string,
  replacement: CompletedSeed,
  seedRoot: string,
): PairedSeedEligibility {
  const eligible = new Map<string, { manifestSha256: string; expire(): void }>();
  const identities = new Set<string>();
  const conflict = new Set<string>();
  const idPattern = /^[a-f0-9]{32}$/;

  for (const id of fs.readdirSync(backupDirectory(state)).filter((name) => idPattern.test(name))) {
    try {
      const status = readBackupStatus(state, id);
      const generation = status.seed?.generation;

      if (!generation || generation === replacement.generation) {
        continue;
      }

      if (identities.has(generation)) {
        conflict.add(generation);
        continue;
      }

      identities.add(generation);

      if (!fs.lstatSync(path.join(seedRoot, 'snapshots', generation), { throwIfNoEntry: false })) {
        continue;
      }

      if (
        status.state !== 'ready' ||
        !validDate(status.helperCompletedAt) ||
        status.retention !== 'managed' ||
        !['available', 'expired'].includes(status.pairAvailability ?? '') ||
        !validDate(status.completedAt) ||
        Date.parse(status.completedAt) >= Date.parse(replacement.completedAt)
      ) {
        continue;
      }

      const { seed, sha256: digest } = readConfiguration(state, id, status);
      eligible.set(generation, {
        manifestSha256: seed.manifestSha256,
        expire() {
          const latest = readBackupStatus(state, id);
          const current = readConfiguration(state, id, latest);
          requireValue(
            latest.state === 'ready' &&
              validDate(latest.helperCompletedAt) &&
              latest.retention === 'managed' &&
              current.sha256 === digest &&
              isDeepStrictEqual(current.seed, seed),
            'paired-backup-changed',
          );
          writeStatus(operationDirectory(state, id), { ...latest, pairAvailability: 'expired' });
        },
      });
    } catch {
      // An unverified receipt does not authorize retiring its Seed.
    }
  }

  for (const generation of conflict) {
    eligible.delete(generation);
  }
  return eligible;
}
