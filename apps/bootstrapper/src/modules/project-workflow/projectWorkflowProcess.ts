import { cliArguments, sourceCheckoutRoot } from '../../common/runtime/installationPaths';
import {
  type LifecycleProcess,
  ManagedChildFailure,
  ManagedChildProcess,
} from '../../common/runtime/managedChild';
import type { NativeProjectRequest, NativeProjectResult } from './projectContracts';
import { readNativeProjectResult } from './projectDecoders';
import { inputRecord } from './projectInputs';

const commands = {
  project: ['namespaces', 'availability', 'create', 'pipeline'],
  activate: ['wizard-environments-primary', 'wizard-environments-primary-status'],
  'token-metadata': ['token-expiry-status'],
  'wizard-source': ['wizard-source', 'wizard-source-primary-status'],
  'managed-recipe': [
    'wizard-build',
    'wizard-build-status',
    'wizard-environments',
    'wizard-environments-status',
  ],
};

const mutations = new Set([
  'create',
  'pipeline',
  'preview-setup-project',
  'preview-setup-revoke',
  'wizard-environments-primary',
  'wizard-source',
  'wizard-build',
  'wizard-environments',
]);

function nativeCommand(action: string): string {
  if (action.startsWith('preview-setup-')) {
    return 'preview';
  }

  for (const [command, actions] of Object.entries(commands)) {
    if (actions.includes(action)) {
      return command;
    }
  }
  throw new Error('Unsupported GitLab action.');
}

function decodeProject(value: Record<string, unknown>): NativeProjectResult {
  if (!Object.keys(value).length) {
    throw Error('empty-project-result');
  }

  const { diagnostic, ...result } = value;

  if (Object.hasOwn(value, 'diagnostic')) {
    const record = inputRecord(diagnostic);

    if (
      !record ||
      Object.keys(record).length !== 2 ||
      record.phase !== 'managed-ci-commit' ||
      typeof record.httpStatus !== 'number' ||
      !Number.isInteger(record.httpStatus) ||
      record.httpStatus < 100 ||
      record.httpStatus > 599 ||
      record.httpStatus === 201 ||
      result.state !== 'failed' ||
      result.message !== 'CI installation failed; retry Save'
    ) {
      throw Error('invalid-project-diagnostic');
    }

    console.log('BOOTSTRAPPER_PROJECT_CI_COMMIT_HTTP:' + record.httpStatus);
  }

  return readNativeProjectResult(result);
}

function decode(command: string, stdout: string): NativeProjectResult {
  const value = inputRecord(JSON.parse(stdout));

  if (
    !value ||
    (command === 'activate' && !inputRecord(value.environments)) ||
    (command === 'token-metadata' && !Array.isArray(value.credentials))
  ) {
    throw Error('invalid-project-result');
  }

  return command === 'project' || command === 'preview'
    ? decodeProject(value)
    : readNativeProjectResult(value);
}

/** Two GitLab workers share native supervision with routing and retain unresolved local ownership. */
export class ProjectWorkflowProcess {
  private workers = 0;
  private readonly queue: (() => void)[] = [];
  private readonly unresolved = new Set<ManagedChildFailure>();

  constructor(private readonly runner: LifecycleProcess = new ManagedChildProcess()) {}

  terminationPending(): boolean {
    for (const failure of this.unresolved) {
      if (failure.terminationConfirmed()) {
        this.unresolved.delete(failure);
      }
    }
    return this.unresolved.size > 0;
  }

  private async execute(
    command: string,
    args: string[],
    timeout: number,
    input?: string,
  ): Promise<string> {
    if (this.terminationPending()) {
      throw Error('unconfirmed-project-process');
    }

    try {
      return await this.runner.run(process.execPath, cliArguments(command, args), {
        cwd: sourceCheckoutRoot(),
        env: process.env,
        timeout,
        input,
        maxBuffer: input === undefined ? 1024 * 1024 : 2 * 1024 * 1024,
      });
    } catch (error) {
      if (error instanceof ManagedChildFailure && !error.terminationConfirmed()) {
        this.unresolved.add(error);
      }

      throw error;
    }
  }

  async gitlab(input: NativeProjectRequest): Promise<NativeProjectResult> {
    const command = nativeCommand(input.action);

    if (this.queue.length >= 50) {
      throw new Error('GitLab setup queue is busy. Retry shortly.');
    }

    if (this.workers >= 2) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.workers++;
    }

    let launched = false;
    try {
      const stdout = await this.execute(
        'gitlab-provision',
        [command, '--checkout', sourceCheckoutRoot()],
        240000,
        JSON.stringify(input),
      );
      launched = true;
      return decode(command, stdout);
    } catch (error) {
      if (command === 'token-metadata') {
        throw new Error('GitLab token metadata is unavailable.');
      }

      const message =
        command === 'activate'
          ? 'GitLab activation completion was not confirmed; refresh the recorded operation.'
          : 'GitLab operation completion was not confirmed; inspect the recorded operation.';
      throw Object.assign(new Error(message), {
        uncertain:
          (launched || (error instanceof ManagedChildFailure && error.spawned)) &&
          mutations.has(input.action),
        action: input.action,
      });
    } finally {
      const next = this.queue.shift();

      if (next) {
        next();
      } else {
        this.workers--;
      }
    }
  }

  async applyRouting(): Promise<void> {
    try {
      await this.execute(
        'projects-routing',
        ['routing', 'apply', sourceCheckoutRoot(), '/templates'],
        180000,
      );
    } catch {
      throw new Error('Repository ready; routing failed. Retry Save.');
    }
  }
}
