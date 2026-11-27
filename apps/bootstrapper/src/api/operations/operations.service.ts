import { Inject, Injectable } from '@nestjs/common';
import {
  ManagedChildFailure,
  ManagedChildProcess,
  type LifecycleProcess,
} from '../../common/runtime/managedChild';
import { sourceCheckoutRoot, cliArguments } from '../../common/runtime/installationPaths';
import { RuntimeService } from '../runtime/runtime.service';
import {
  startBackupWorkflow,
  backupWorkflowStatus,
  backupWorkflowLatest,
  backupWorkflowDownload,
} from './coordinatedBackupWorkflow';
import { tokenOverview } from './tokenOverview';
import { operationFailed, SyncHttpError } from '../http/syncHttpError';

@Injectable()
export class OperationsService {
  constructor(
    private readonly runtime: RuntimeService,
    @Inject(ManagedChildProcess) private readonly child: LifecycleProcess,
  ) {}

  status() {
    return this.runtime.snapshot();
  }

  private ensureIdle() {
    if (this.runtime.operationBusy()) {
      throw new SyncHttpError(409, {
        message: 'Wait for the current platform operation to finish.',
      });
    }
  }

  credentials() {
    this.ensureIdle();
    try {
      return tokenOverview();
    } catch {
      throw new SyncHttpError(409, {
        message:
          'Credential metadata is unavailable. Check monitoring settings and GitLab readiness.',
      });
    }
  }

  backup(input?: unknown) {
    const body = input === undefined ? {} : input;

    if (
      body === null ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'protectSeed') ||
      ('protectSeed' in body && typeof body.protectSeed !== 'boolean')
    ) {
      throw new SyncHttpError(400, { message: 'Invalid coordinated backup options.' });
    }

    this.ensureIdle();
    this.runtime.status.harvestInProgress = true;
    try {
      return startBackupWorkflow(
        this.child,
        () => {
          this.runtime.status.harvestInProgress = false;
        },
        'protectSeed' in body && body.protectSeed === true,
      );
    } catch {
      this.runtime.status.harvestInProgress = false;
      throw new SyncHttpError(409, {
        message:
          'The coordinated backup could not be started. Check backup storage and operation status.',
      });
    }
  }

  backupLatest() {
    try {
      return backupWorkflowLatest();
    } catch {
      throw new SyncHttpError(409, { message: 'Backup status is unavailable.' });
    }
  }

  backupStatus(id: string) {
    try {
      return backupWorkflowStatus(id);
    } catch {
      throw new SyncHttpError(404, { message: 'Backup operation not found.' });
    }
  }

  backupDownload(id: string) {
    try {
      return backupWorkflowDownload(id);
    } catch {
      throw new SyncHttpError(409, {
        message: 'The matching configuration backup is not available for download.',
      });
    }
  }

  patch() {
    return this.maintenance('refresh-source', 'Repository updated.');
  }

  seed() {
    // The helper validates fresh storage and cold GitLab under its own lease.
    return this.maintenance('restore', 'Seed has been applied. Restarting system.');
  }

  restart() {
    return this.maintenance('stop-intermediate', 'Restarting system.');
  }

  private async maintenance(
    action: 'refresh-source' | 'restore' | 'stop-intermediate' | 'runner-unregister',
    message: string,
  ) {
    const finish = this.runtime.beginMaintenance();

    if (!finish) {
      throw new SyncHttpError(409, {
        message: 'Wait for the current platform operation to finish.',
      });
    }

    let confirmExit: (() => boolean) | undefined,
      restartPending = false;
    try {
      // The native operation owns its lease and deadlines, independently of HTTP.
      const cwd = sourceCheckoutRoot();
      const restoring = action === 'restore';
      const command = restoring ? 'storage' : 'lifecycle';
      const args = restoring ? ['launch', action] : [action, cwd];
      await this.child.run(process.execPath, cliArguments(command, args), {
        cwd,
        env: process.env,
        timeout: null,
      });

      if (restoring || action === 'refresh-source') {
        this.runtime.status.needRestart = true;
      }

      // Keep the admission guard through response delivery when Sync will restart.
      restartPending = restoring || action === 'stop-intermediate';
      return { message, status: this.runtime.status, output: '' };
    } catch (error) {
      if (error instanceof ManagedChildFailure && !error.terminationConfirmed()) {
        confirmExit = () => error.terminationConfirmed();
      }

      throw operationFailed();
    } finally {
      if (!restartPending) {
        finish(confirmExit);
      }
    }
  }

  async harvest() {
    this.runtime.status.harvestInProgress = true;
    try {
      const output = await this.child.run(
        process.execPath,
        cliArguments('storage', ['launch', 'harvest']),
        {
          cwd: sourceCheckoutRoot(),
          env: process.env,
          timeout: null,
        },
      );
      return { message: 'Harvesting complete.', status: this.runtime.status, output };
    } catch {
      throw new SyncHttpError(500, {
        message:
          'Harvest failed. Previous completed Seed remains available; check service restart and operation locks.',
      });
    } finally {
      this.runtime.status.harvestInProgress = false;
    }
  }

  async registerRunners() {
    this.runtime.status.runnerSetupInProgress = true;
    try {
      const output = await this.child.run(
        process.execPath,
        cliArguments('lifecycle', ['runner-start', sourceCheckoutRoot()]),
        { cwd: sourceCheckoutRoot(), env: process.env, timeout: 900000 },
      );
      return { message: 'Runner registration completed.', status: this.runtime.status, output };
    } catch {
      throw new SyncHttpError(500, {
        message: 'Runner setup failed. Check GitLab readiness, version and runner configuration.',
      });
    } finally {
      this.runtime.status.runnerSetupInProgress = false;
    }
  }

  unregisterRunners() {
    return this.maintenance('runner-unregister', 'Runner unregistered.');
  }
}
