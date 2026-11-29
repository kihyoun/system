import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { DockerCleanupBackend } from '../cleanup/dockerCleanup';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { ProcessFailure } from '../../common/runtime/process';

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
    const report = path.join(root, 'test-results/successor');
    let reportFailure: Error | undefined;
    const event = (phase: string, outcome: string, started: number, error?: unknown) => {
      const message = JSON.stringify({
        stage: 'platform-candidate',
        phase,
        outcome,
        elapsedMs: Math.round(performance.now() - started),
        failure:
          outcome === 'failed'
            ? error instanceof ProcessFailure
              ? error.diagnostic()
              : { reason: 'operation-failed' }
            : undefined,
      });
      console.error(message);
      try {
        fs.mkdirSync(report, { recursive: true });
        const output = fs.openSync(
          path.join(report, `stages-${environment.CI_JOB_ID}.jsonl`),
          fs.constants.O_WRONLY |
            fs.constants.O_APPEND |
            fs.constants.O_CREAT |
            fs.constants.O_NOFOLLOW,
          0o600,
        );
        try {
          fs.writeFileSync(output, message + '\n');
        } finally {
          fs.closeSync(output);
        }
      } catch {
        reportFailure ??= Error('candidate-stage-report-unavailable');
      }
    };
    const observe = async <T>(phase: string, work: () => Promise<T>) => {
      const started = performance.now();
      event(phase, 'started', started);
      try {
        const result = await work();
        event(phase, 'passed', started);
        return result;
      } catch (error) {
        event(phase, 'failed', started, error);
        throw error;
      }
    };
    const run = (
      phase: string,
      args: string[],
      inherit = false,
      timeout: number | null = 80000,
      activeSignal: AbortSignal | null | undefined = signal,
    ) =>
      observe(phase, () =>
        this.process.run(process.execPath, args, {
          cwd: root,
          env,
          inherit,
          timeout,
          signal: activeSignal ?? undefined,
        }),
      );
    const cleanup = async () => {
      let failure: unknown;
      try {
        await run(
          'cleanup-candidate-resources',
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
        await observe('cleanup-candidate-images', () =>
          new DockerCleanupBackend(this.process).removeCurrentJobResources(root, env, targets),
        );
      } catch (error) {
        failure ??= error;
      }

      if (failure) {
        throw failure;
      }
    };

    if (cleanupOnly) {
      await cleanup();

      if (reportFailure) {
        throw reportFailure;
      }

      return;
    }

    let primary: unknown;
    try {
      fs.mkdirSync(path.join(root, 'test-results/successor'), { recursive: true });
      const report = await run(
        'verify-controller-stop',
        ['tests/bootstrapper/paused-controller-docker.js', '--allow-local-daemon'],
        false,
        null,
      );
      fs.writeFileSync(
        path.join(root, 'test-results/successor/controller-stop-primitive.json'),
        report,
      );
      process.stdout.write(report);
      await run('prepare-candidate-images', ['tests/e2e/prepare-images.js'], true, null);
      await run(
        'verify-platform',
        ['tests/e2e/candidate.js', '.candidate-images/spec.json'],
        true,
        null,
      );
      await run(
        'verify-successor-release',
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

    if (reportFailure) {
      throw reportFailure;
    }
  }
}
