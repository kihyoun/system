import fs from 'node:fs';
import path from 'node:path';
import { productVersion } from './productVersion';

interface CandidateBuildMetadata {
  version: string;
  revision: string;
  createdAt: string;
  buildId: string;
}

export function candidateBuildMetadata(
  versionFile: string,
  revision: string,
  env: NodeJS.ProcessEnv,
): CandidateBuildMetadata {
  const version = productVersion(versionFile),
    buildId = env.CI_JOB_ID ?? '',
    jobStarted = env.CI_JOB_STARTED_AT ?? '',
    timestamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(
      jobStarted,
    );

  if (
    !/^[a-f0-9]{40}$/.test(revision) ||
    !/^[1-9][0-9]*$/.test(buildId) ||
    !Number.isSafeInteger(Number(buildId)) ||
    !timestamp
  ) {
    throw Error('candidate-build-metadata-invalid');
  }

  const createdAt = timestamp[1] + '.' + (timestamp[2] ?? '').padEnd(3, '0') + 'Z';
  const created = new Date(createdAt);

  if (!Number.isFinite(created.valueOf()) || created.toISOString() !== createdAt) {
    throw Error('candidate-build-metadata-invalid');
  }

  return { version, revision, createdAt, buildId };
}

export function installWizardBuildInput(context: string, metadata: CandidateBuildMetadata): string {
  const filename = path.join(context, '.wizard-build-input.json');
  fs.writeFileSync(filename, JSON.stringify(metadata) + '\n', { flag: 'wx', mode: 0o644 });
  return filename;
}

export function candidateBuildLabels(metadata: CandidateBuildMetadata): Record<string, string> {
  return {
    'org.opencontainers.image.version': metadata.version,
    'org.opencontainers.image.revision': metadata.revision,
    'org.opencontainers.image.created': metadata.createdAt,
    'org.system-bootstrapper.build-id': metadata.buildId,
  };
}

export function buildMetadataLabelArguments(metadata: CandidateBuildMetadata): string[] {
  return Object.entries(candidateBuildLabels(metadata)).flatMap(([key, value]) => [
    '--label',
    key + '=' + value,
  ]);
}

export function verifyCandidateBuildLabels(value: unknown, metadata: CandidateBuildMetadata): void {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.entries(candidateBuildLabels(metadata)).some(
      ([key, label]) => (value as Record<string, unknown>)[key] !== label,
    )
  ) {
    throw Error('candidate-build-labels-mismatch');
  }
}

export function verifyWizardBuildOutput(value: unknown, metadata: CandidateBuildMetadata): void {
  const keys = Object.keys(metadata);

  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== keys.length ||
    Object.entries(metadata).some(
      ([key, field]) => (value as Record<string, unknown>)[key] !== field,
    )
  ) {
    throw Error('wizard-build-output-mismatch');
  }
}
