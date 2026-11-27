import { failureMessage } from '../../common/runtime/operationError';
import { Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { wizardConfigPath } from '../../modules/configuration/statePaths';
import { projectBusy } from '../../modules/project-workflow/projectWorkflow';
import { environmentOwnsStorageLease } from '../../modules/wizard-environments/operationLease.adapter';
import { ensureDefaultWizard } from '../projects/defaultWizard';

@Injectable()
export class RuntimeService {
  readonly status = {
    needRestart: false,
    runnerSetupInProgress: false,
    harvestInProgress: false,
    defaultWizardSetupInProgress: false,
    defaultWizardProject: { state: 'not-started', message: '' },
  };
  private started = false;
  private maintenance?: { confirmExit?: () => boolean };

  environmentHelperBusy() {
    return fs.existsSync(wizardConfigPath() + '.environments.lock');
  }

  storageOperationBusy() {
    return fs.existsSync(
      path.join(process.env.SYSTEM_CONFIG_DIR || '/state', '.storage-operation-lock'),
    );
  }

  ownsEnvironmentOperation() {
    return environmentOwnsStorageLease(process.env.SYSTEM_CONFIG_DIR || '/state');
  }

  upgradeBusy() {
    return fs.existsSync(
      path.join(process.env.SYSTEM_CONFIG_DIR || '/state', '.gitlab-upgrade-lock'),
    );
  }

  operationBusy() {
    return (
      this.maintenanceBusy() ||
      this.storageOperationBusy() ||
      this.status.harvestInProgress ||
      this.status.runnerSetupInProgress ||
      this.status.defaultWizardSetupInProgress ||
      projectBusy() ||
      this.environmentHelperBusy()
    );
  }

  maintenanceBusy(): boolean {
    if (this.maintenance?.confirmExit?.()) {
      this.maintenance = undefined;
    }

    return this.maintenance !== undefined;
  }

  beginMaintenance(): ((confirmExit?: () => boolean) => void) | undefined {
    if (this.operationBusy() || this.upgradeBusy()) {
      return undefined;
    }

    const owner: { confirmExit?: () => boolean } = {};
    this.maintenance = owner;
    return (confirmExit) => {
      if (confirmExit) {
        owner.confirmExit = confirmExit;
      } else {
        this.maintenance = undefined;
      }
    };
  }

  snapshot() {
    return { ...this.status, projectOperationInProgress: projectBusy() };
  }

  /** Start registration only after the listening socket makes the interface available. */
  startDefaultWizard() {
    if (this.started) {
      return;
    }

    this.started = true;
    this.status.defaultWizardSetupInProgress = true;
    void ensureDefaultWizard()
      .then((result) => {
        this.status.defaultWizardProject = { state: result.state, message: '' };
        console.log('System Wizard project: ' + result.state);
      })
      .catch((error) => {
        this.status.defaultWizardProject = { state: 'failed', message: failureMessage(error) };
        console.error(
          'System Wizard registration failed: ' +
            failureMessage(error) +
            ' The existing interface remains available; restart to retry.',
        );
      })
      .finally(() => {
        this.status.defaultWizardSetupInProgress = false;
      });
  }

  restartAfterResponse(response: Response, options?: { onDisconnect: boolean }) {
    const restart = () => {
      response.off('finish', restart);
      response.off('close', restart);
      setImmediate(() => {
        console.log('Restarting System...');
        process.exit(0);
      });
    };

    if (options?.onDisconnect && response.destroyed) {
      restart();
      return;
    }

    response.once('finish', restart);

    if (options?.onDisconnect) {
      response.once('close', restart);
    }
  }
}
