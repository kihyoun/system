import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { DockerCleanupBackend } from '../cleanup/dockerCleanup';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';

/** Coordinates the existing candidate checks and removes only this job's images. */
@Injectable()
export class PlatformCheckService {
  constructor(private readonly process: LifecycleProcess = new ManagedChildProcess()) {}

  async execute(
    root: string,
    environment: NodeJS.ProcessEnv,
    cleanupOnly = false,
    signal?: AbortSignal,
  ) {
    if (
      ![environment.CI_PROJECT_ID, environment.CI_JOB_ID].every((id) =>
        /^[1-9][0-9]*$/.test(id || ''),
      )
    ) {
      throw new Error('numeric-ci-job-required');
    }

    const env = {
      ...environment,
      SYSTEM_DISPOSABLE_CANDIDATE: 'I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION',
    };
    const run = (
      binary: string,
      args: string[],
      inherit = false,
      timeout: number | null = 80000,
      activeSignal: AbortSignal | null | undefined = signal,
    ) =>
      this.process.run(binary, args, {
        cwd: root,
        env,
        inherit,
        timeout,
        signal: activeSignal ?? undefined,
      });
    const cleanup = async () => {
      let failure: unknown;
      try {
        await run(
          process.execPath,
          ['tests/e2e/candidate.js', 'cleanup-all', 'test-results/e2e'],
          true,
          null,
          null,
        );
      } catch (error) {
        failure = error;
      }
      try {
        const { identifiers } = require(path.join(root, 'tests/e2e/prepare-images.js')) as {
          identifiers(environment: NodeJS.ProcessEnv): Record<string, string>;
        };
        const targets = Object.values(identifiers(env)).map((name) => ({
          scope: 'images' as const,
          name,
        }));
        await new DockerCleanupBackend(this.process).removeCurrentJobResources(root, env, targets);
      } catch (error) {
        failure ??= error;
      }

      if (failure) {
        throw failure;
      }
    };

    if (cleanupOnly) {
      return cleanup();
    }

    let primary: unknown;
    try {
      fs.mkdirSync(path.join(root, 'test-results/successor'), { recursive: true });
      const report = await run(
        process.execPath,
        ['tests/bootstrapper/paused-controller-docker.js', '--allow-local-daemon'],
        false,
        null,
      );
      fs.writeFileSync(
        path.join(root, 'test-results/successor/controller-stop-primitive.json'),
        report,
      );
      process.stdout.write(report);
      await run(process.execPath, ['tests/e2e/prepare-images.js'], true, null);
      await run(
        process.execPath,
        ['tests/e2e/candidate.js', '.candidate-images/spec.json'],
        true,
        null,
      );
      await run(
        process.execPath,
        [path.join(__dirname, '../release/releaseEntry.js'), 'successor'],
        true,
        null,
      );
    } catch (error) {
      primary = error;
    }
    try {
      await cleanup();
    } catch (error) {
      primary ??= error;
    }

    if (primary) {
      throw primary;
    }
  }
}
