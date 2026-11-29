export interface WizardBuildMetadata {
  version: string;
  revision: string;
  createdAt: string;
  buildId?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function releaseVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 127 &&
    /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(value)
  );
}

export function readControllerVersion(value: unknown): string | undefined {
  const row = record(value);
  return row && Object.keys(row).length === 1 && releaseVersion(row.version)
    ? row.version
    : undefined;
}

export function readWizardBuildMetadata(value: unknown): WizardBuildMetadata | undefined {
  const row = record(value);
  if (
    !row ||
    !Object.keys(row).every((key) => ['version', 'revision', 'createdAt', 'buildId'].includes(key))
  ) {
    return undefined;
  }
  const { version, revision, createdAt, buildId } = row;
  if (
    !releaseVersion(version) ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    typeof createdAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt) ||
    !Number.isFinite(Date.parse(createdAt)) ||
    new Date(createdAt).toISOString() !== createdAt ||
    (buildId !== undefined &&
      (typeof buildId !== 'string' ||
        !/^[1-9][0-9]{0,15}$/.test(buildId) ||
        !Number.isSafeInteger(Number(buildId))))
  ) {
    return undefined;
  }

  return { version, revision, createdAt, ...(buildId === undefined ? {} : { buildId }) };
}
