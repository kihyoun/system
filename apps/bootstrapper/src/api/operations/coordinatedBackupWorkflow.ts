import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { LifecycleProcess } from '../../common/runtime/managedChild';
import { configDirectory } from '../../modules/configuration/statePaths';
import {
  operationDirectory,
  backupInterrupted,
  latestBackupId,
  readBackupStatus,
  writeStatus,
  type BackupStatus,
} from '../../modules/storage/backupRecord';
import {
  readBackupConfiguration,
  verifyBackupAvailability,
} from '../../modules/storage/backupPair';
import { checkoutRoot, cliArguments } from '../../common/runtime/installationPaths';

const active = new Set<string>();

/** Call only after authentication and ordinary operation-busy guards. */
export function startBackupWorkflow(
  child: LifecycleProcess,
  onFinished: () => void,
  protectSeed = false,
): BackupStatus {
  const state = configDirectory();

  if (active.size || fs.existsSync(path.join(state, '.storage-operation-lock'))) {
    throw Error('storage-operation-busy');
  }

  const id = crypto.randomBytes(16).toString('hex');
  const root = operationDirectory(state, id, true);
  writeStatus(root, {
    format: 'system-coordinated-backup-v1',
    id,
    state: 'working',
    phase: 'preflight',
    startedAt: new Date().toISOString(),
    seed: null,
    configuration: { status: 'pending' },
    retention: protectSeed ? 'protected' : 'managed',
  });
  active.add(id);
  const finish = () => {
    try {
      const status = readBackupStatus(state, id);

      if (status.state === 'working' || (status.state === 'ready' && !status.helperCompletedAt)) {
        writeStatus(root, backupInterrupted(status, 'backup-helper-completion-unconfirmed'));
      } else if (
        status.state === 'ready' &&
        (status.retentionPhase === 'pending' || status.retentionPhase === 'pruning')
      ) {
        writeStatus(
          root,
          backupInterrupted(
            {
              ...status,
              retentionPhase: 'incomplete',
              retentionError: 'seed-retention-incomplete',
            },
            'seed-retention-incomplete',
          ),
        );
      }
    } catch {
      // A removed or corrupt checkpoint remains unavailable to status readers.
    } finally {
      active.delete(id);
      onFinished();
    }
  };

  try {
    // The native storage operation owns the copy and its leases across HTTP disconnects.
    const result = child.run(process.execPath, cliArguments('storage', ['launch', 'harvest']), {
      cwd: checkoutRoot(),
      env: { ...process.env, SYSTEM_COORDINATED_BACKUP: id },
      timeout: null,
    });
    void result.then(finish, finish);
  } catch (error) {
    finish();
    throw error;
  }

  return backupWorkflowStatus(id);
}

export function backupWorkflowStatus(id: string): BackupStatus {
  const state = configDirectory();
  const status = readBackupStatus(state, id);
  const retaining = status.retentionPhase === 'pending' || status.retentionPhase === 'pruning';
  const unsettled =
    status.state === 'working' || (status.state === 'ready' && !status.helperCompletedAt);

  if (active.has(id)) {
    if (retaining && status.state === 'ready' && status.helperCompletedAt) {
      return {
        ...status,
        state: 'working',
        phase: 'retaining-seed',
        elapsedMs: Math.max(0, Date.now() - Date.parse(status.startedAt)),
      };
    }

    if (status.state === 'ready' && !status.helperCompletedAt) {
      return {
        ...status,
        state: 'working',
        phase: 'releasing-leases',
        elapsedMs: Math.max(0, Date.now() - Date.parse(status.startedAt)),
        configuration: { status: 'unavailable' },
      };
    }
  } else if (unsettled || (retaining && status.state === 'ready')) {
    if (unsettled && status.state === 'ready') {
      return backupInterrupted(
        { ...status, pairVerifiedAt: undefined },
        'backup-helper-completion-unconfirmed',
      );
    }

    return verifyBackupAvailability(
      state,
      backupInterrupted(
        status,
        retaining && status.helperCompletedAt
          ? 'seed-retention-incomplete'
          : 'backup-helper-completion-unconfirmed',
      ),
    );
  }

  return verifyBackupAvailability(state, status);
}

export function backupWorkflowLatest(): BackupStatus | null {
  const state = configDirectory();
  const id = [...active][0] ?? latestBackupId(state);
  return id ? backupWorkflowStatus(id) : null;
}

/** A response finish confirms transfer only; the browser must confirm saving. */
export function backupWorkflowDownload(id: string): {
  filename: string;
  sha256: string;
  bytes: Buffer;
} {
  return readBackupConfiguration(configDirectory(), id);
}
