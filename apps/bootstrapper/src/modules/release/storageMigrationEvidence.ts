import { imageId, positive } from './sourceIdentity';
import type { CandidateProof } from './types';

export const migrationWorkload = {
  format: 'system-candidate-migration-data-v1',
  objects: 4,
  objectBytes: 576 * 1024 ** 2,
  maxKiBps: 64 * 1024,
  interruptedKiBps: 8 * 1024,
  interruptionMilliseconds: 3000,
  boundedTransferMilliseconds: 15 * 60 * 1000,
} as const;

export const storageMigrationStages = [
  'selected-pair-isolated-restore',
  'gitlab-upgrade-representative-data',
  'gitlab-upgrade-representative-interrupted-checkpoint',
];

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const sha256 = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function selectedRestoreEvidence(input: unknown) {
  const row = object(input);

  if (
    !sha256(row.configurationSha256) ||
    !sha256(row.manifestSha256) ||
    !imageId(row.gitlabImageId) ||
    row.ready !== true ||
    row.revisionVerified !== true
  ) {
    return undefined;
  }

  return {
    configurationSha256: row.configurationSha256,
    manifestSha256: row.manifestSha256,
    gitlabImageId: row.gitlabImageId,
    ready: true,
    revisionVerified: true,
  };
}

export function representativeEvidence(input: unknown) {
  const row = object(input);
  const transfer = object(row.transfer);
  const interruption = object(row.interruption);
  const policy = migrationWorkload;
  const bytes = policy.objects * policy.objectBytes;

  if (
    row.format !== policy.format ||
    row.objects !== policy.objects ||
    row.bytes !== bytes ||
    !sha256(row.sha256) ||
    !['baselineVerified', 'migratedVerified', 'rollbackVerified'].every(
      (key) => row[key] === true,
    ) ||
    transfer.maxKiBps !== policy.maxKiBps ||
    !positive(transfer.bytes) ||
    transfer.bytes < bytes ||
    !positive(transfer.milliseconds) ||
    transfer.milliseconds < Math.floor((transfer.bytes / (policy.maxKiBps * 1024)) * 900) ||
    transfer.milliseconds > policy.boundedTransferMilliseconds ||
    interruption.maxKiBps !== policy.interruptedKiBps ||
    interruption.milliseconds !== policy.interruptionMilliseconds ||
    !positive(interruption.elapsedMilliseconds) ||
    interruption.elapsedMilliseconds < policy.interruptionMilliseconds - 250 ||
    interruption.elapsedMilliseconds > 30000 ||
    ![
      'nativeTimeout',
      'checkpointUnpublished',
      'leasesRetained',
      'previousGenerationResumed',
      'dataVerified',
    ].every((key) => interruption[key] === true)
  ) {
    return undefined;
  }

  return {
    format: policy.format,
    objects: policy.objects,
    bytes,
    sha256: row.sha256,
    transfer: {
      maxKiBps: policy.maxKiBps,
      bytes: transfer.bytes,
      milliseconds: transfer.milliseconds,
    },
    interruption: {
      maxKiBps: policy.interruptedKiBps,
      milliseconds: policy.interruptionMilliseconds,
      elapsedMilliseconds: interruption.elapsedMilliseconds,
      nativeTimeout: true,
      checkpointUnpublished: true,
      leasesRetained: true,
      previousGenerationResumed: true,
      dataVerified: true,
    },
    baselineVerified: true,
    migratedVerified: true,
    rollbackVerified: true,
  };
}

export function validateStorageMigration(proof: CandidateProof): void {
  const upgrade = proof.evidence.gitlabUpgrade;
  const restored = selectedRestoreEvidence(proof.evidence.selectedRestore);

  if (
    !restored ||
    restored.gitlabImageId !== upgrade.fromImageId ||
    !representativeEvidence(upgrade.representative) ||
    !storageMigrationStages.every(
      (name) =>
        proof.results.filter((row) => row.name === name && row.status === 'passed').length === 1,
    )
  ) {
    throw Error(
      'Verified isolated restore and representative GitLab migration receipts are required.',
    );
  }
}
