import { Inject, Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  type LifecycleProcess,
  ManagedChildProcess,
  ManagedChildFailure,
} from '../../common/runtime/managedChild';
import { validConfigurationSignature } from '../../common/configurationValidation';
import type { UploadedFile, FileArray } from 'express-fileupload';
import {
  mainConfigPath,
  projectsDirectory,
  projectConfigPath,
} from '../../modules/configuration/statePaths';
import { configurationImpact } from './configurationImpact';
import { recoveryObservation } from '../operations/recoveryObservation';
import { suggestConfig } from './configurationSuggestions';
import {
  validProjectKey,
  validateAliasProject,
  readReceipt,
} from '../../modules/project-workflow/projectWorkflow';
import { RuntimeService } from '../runtime/runtime.service';
import { SyncHttpError, operationFailed } from '../http/syncHttpError';
import * as wizardAliases from '../../modules/projects-routing/wizardAliases';
import * as applicationAliases from '../../modules/projects-routing/applicationAliases';
import {
  sourceCheckoutRoot,
  checkoutPath,
  cliArguments,
} from '../../common/runtime/installationPaths';
import { failureMessage } from '../../common/runtime/operationError';

@Injectable()
export class ConfigurationService {
  constructor(
    private readonly runtime: RuntimeService,
    @Inject(ManagedChildProcess) private readonly child: LifecycleProcess,
  ) {}

  main() {
    if (!fs.existsSync(mainConfigPath())) {
      throw new SyncHttpError(404);
    }

    const data = fs.readFileSync(mainConfigPath(), { encoding: 'utf8', flag: 'r' });
    return { filename: '.docker.env', data, recoveryObservation: recoveryObservation() };
  }

  suggestions(hostname: string) {
    if (fs.existsSync(mainConfigPath())) {
      throw new SyncHttpError(409, { message: 'Saved configuration exists. Fetch it instead.' });
    }

    try {
      const files = ['/templates/default.conf.template', '/synctemplates/default.conf.template'];
      const nginx = files
        .filter((file) => fs.existsSync(file))
        .map((file) => fs.readFileSync(file, 'utf8'))
        .join('\n');
      return suggestConfig(nginx, hostname, os.hostname(), process.env.SEED_DIR || '');
    } catch {
      throw new SyncHttpError(500, { message: 'Could not derive configuration suggestions.' });
    }
  }

  projects() {
    try {
      const dir = projectsDirectory();
      const fileNames = fs
        .readdirSync(dir)
        .sort((a, b) => (a === '.wizard.env' ? -1 : b === '.wizard.env' ? 1 : a.localeCompare(b)));
      return fileNames
        .filter((file) => file !== '.projects.env' && file.substr(-3, 3) === 'env')
        .map((filename) => {
          const data = fs.readFileSync(path.join(dir, filename), { encoding: 'utf8', flag: 'r' });
          const receipt = readReceipt(data);
          return {
            filename,
            data,
            repository: receipt?.repository,
            namespaceId: receipt?.namespaceId,
            template: receipt?.template,
            bootstrapPending: !!receipt && receipt.state !== 'complete',
          };
        });
    } catch {
      throw operationFailed();
    }
  }

  private upload(files: FileArray | null | undefined, field: string): UploadedFile {
    const file = files?.[field];

    if (!file || Array.isArray(file) || file.name !== field) {
      throw new SyncHttpError(400);
    }

    return file;
  }

  impact(files: FileArray | null | undefined) {
    const file = this.upload(files, 'bootstrapper.zip');
    try {
      return configurationImpact(file.data);
    } catch (error) {
      throw new SyncHttpError(400, { message: failureMessage(error) });
    }
  }

  private run(command: 'lifecycle' | 'configuration', args: string[], env = process.env) {
    return this.child.run(process.execPath, cliArguments(command, args), {
      cwd: sourceCheckoutRoot(),
      env,
      timeout: null,
    });
  }

  pushZip(files: FileArray | null | undefined, input: unknown) {
    const file = this.upload(files, 'bootstrapper.zip');
    const impact =
      typeof input === 'object' && input && 'impact' in input ? input.impact : undefined;
    return this.runtime.withMaintenance(
      async () => {
        if (impact && impact !== configurationImpact(file.data).fingerprint) {
          throw new SyncHttpError(409, {
            message: 'Configuration changed since impact review. Review Push again.',
          });
        }

        const output = await this.importArchive(
          file.data,
          typeof impact === 'string' ? impact : '',
        );
        const mode = /^APPLY_MODE=(none|routing|restart)$/m.exec(output)?.[1] || 'restart';
        this.runtime.status.needRestart = mode === 'restart';
        return {
          message: this.runtime.status.needRestart
            ? 'Config written. Restarting system.'
            : mode === 'routing'
              ? 'Application routing applied. GitLab remains available.'
              : 'Config written. No service restart required.',
          applyMode: mode,
          status: this.runtime.status,
          output: output
            .split(/\r?\n/)
            .filter((line) => /^(?:APPLY_MODE=(?:none|routing|restart)|Ready\.)$/.test(line))
            .map((line) => line + '\n')
            .join(''),
        };
      },
      (result) => result.applyMode === 'restart',
    );
  }

  private async importArchive(data: Buffer, impact: string): Promise<string> {
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'system-config-push-'));
    const archive = path.join(staging, 'bootstrapper.zip');
    let retain = false;
    try {
      fs.writeFileSync(archive, data, { flag: 'wx', mode: 0o600 });
      return await this.run(
        'configuration',
        [
          'push',
          sourceCheckoutRoot(),
          process.env.SYSTEM_CONFIG_DIR || checkoutPath('config/system'),
          archive,
        ],
        { ...process.env, SYSTEM_PUSH_IMPACT: impact },
      );
    } catch (error) {
      retain = error instanceof ManagedChildFailure && !error.terminationConfirmed();
      throw error;
    } finally {
      if (!retain) {
        try {
          fs.rmSync(staging, { recursive: true });
        } catch {
          // The import may already have committed. Preserve its result and restart decision.
          console.error('Private configuration upload cleanup failed.');
        }
      }
    }
  }

  private updateFile(message: string, write: () => void) {
    return this.runtime.withMaintenance(async () => {
      await this.run('lifecycle', ['stop-intermediate', sourceCheckoutRoot()]);
      write();
      this.runtime.status.needRestart = true;
      return { message, status: this.runtime.status, output: '' };
    });
  }

  writeProject(input: any) {
    try {
      if (typeof input.data !== 'string') {
        throw new TypeError('Invalid project configuration.');
      }

      if (!validConfigurationSignature(input.data) || !validProjectKey(input.projectKey)) {
        throw new SyncHttpError(400);
      }

      try {
        validateAliasProject(input.data, input.projectKey);
      } catch (error) {
        throw new SyncHttpError(400, { message: failureMessage(error) });
      }
      return this.updateFile('New Project added.', () => {
        fs.writeFileSync(projectConfigPath(input.projectKey), input.data);
      });
    } catch (error) {
      if (error instanceof SyncHttpError) {
        throw error;
      }

      throw operationFailed();
    }
  }

  writeMain(files: FileArray | null | undefined) {
    const file = this.upload(files, '.docker.env');
    try {
      try {
        const contents = wizardAliases
          .projectFiles(projectsDirectory())
          .map((project: { content: string }) => project.content);
        wizardAliases.validate(file.data.toString('utf8'), contents);
        applicationAliases.validate(
          file.data.toString('utf8'),
          contents,
          fs.existsSync(mainConfigPath()),
        );
      } catch (error) {
        throw new SyncHttpError(400, { message: failureMessage(error) });
      }
      return this.updateFile('Main config written.', () =>
        fs.writeFileSync(mainConfigPath(), file.data),
      );
    } catch (error) {
      if (error instanceof SyncHttpError) {
        throw error;
      }

      throw operationFailed();
    }
  }

  deleteProjects() {
    return this.runtime.withMaintenance(async () => {
      await this.run('configuration', [
        'delete-projects',
        sourceCheckoutRoot(),
        process.env.SYSTEM_CONFIG_DIR || checkoutPath('config/system'),
      ]);
      this.runtime.status.needRestart = true;
      return {
        message: 'Deleting project configuration done.',
        status: this.runtime.status,
        output: '',
      };
    });
  }

  deleteMain() {
    if (!fs.existsSync(mainConfigPath())) {
      throw new SyncHttpError(404, 'File does not exist.', true);
    }

    return this.updateFile('Main config deleted.', () => fs.unlinkSync(mainConfigPath()));
  }
}
