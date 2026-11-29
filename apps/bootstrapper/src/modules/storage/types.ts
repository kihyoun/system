import { uncertainFailure } from '../../common/runtime/operationError';
import { ProcessFailure } from '../../common/runtime/process';

export const storageHelperName = /^system-storage-(harvest|restore)-[a-f0-9]{24}$/;

export interface StorageSpec {
  PERSISTENCE_MODE?: string;
  PERSISTENT_MOUNT?: string;
  PERSISTENT_DIR?: string;
  PERSISTENT_UUID?: string;
  SEED_DIR?: string;
  SEED_MOUNT?: string;
  SEED_UUID?: string;
  SEED_RETENTION?: string;
  GITLAB_IMAGE?: string;
  SYSTEM_WIZARD_CANONICAL_CONTROLLER?: string;
  operation?: 'harvest' | 'restore';
  checkOnly?: boolean;
  backup?: boolean;
  retentionOnly?: boolean;
  helperName?: string;
  imageId?: string;
  coordinatedBackup?: string;
}
export interface MountRow {
  device: string;
  target: string;
  options: string[];
  type: string;
}
export function requireValue(value: unknown, code: string): asserts value {
  if (!value) {
    throw new StorageError(code);
  }
}
export class StorageError extends Error {
  constructor(
    readonly code: string,
    readonly uncertain = false,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'StorageError';
  }
}
export function preserveStorageFailure(primary: unknown, secondary: unknown, uncertain = false) {
  if (primary === undefined && !uncertain) {
    return secondary;
  }

  const first = primary ?? secondary;
  return Object.assign(
    new StorageError(
      first instanceof Error ? first.message : 'seed-operation-failed',
      uncertain || uncertainFailure(first) || uncertainFailure(secondary),
      { cause: first },
    ),
    {
      exitCode:
        first instanceof ProcessFailure
          ? (first.status ?? 1)
          : first instanceof Error && 'exitCode' in first
            ? first.exitCode
            : 1,
      secondaryFailure: primary === undefined ? undefined : secondary,
    },
  );
}
