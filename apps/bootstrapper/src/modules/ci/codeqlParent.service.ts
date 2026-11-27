import { DockerCleanupBackend } from '../cleanup/dockerCleanup';
import { cleanupAuthorityLabelArgs } from '../cleanup/dockerOwnership';
import { ProcessFailure } from '../../common/runtime/process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { Injectable } from '@nestjs/common';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { dockerBuild } from './dockerBuild';

/** Trusted Docker boundary: only the committed source archive enters the scanner. */
@Injectable()
export class CodeqlParentService {
  constructor(private readonly process: LifecycleProcess = new ManagedChildProcess()) {}

  async execute(root: string, env: NodeJS.ProcessEnv, cleanupOnly = false, signal?: AbortSignal) {
    if (![env.CI_PROJECT_ID, env.CI_JOB_ID].every((value) => /^\d+$/.test(value || ''))) {
      throw Error('numeric-ci-identities-required');
    }

    const owner = `${env.CI_PROJECT_ID}:${env.CI_JOB_ID}`;
    const cleanupIdentity = cleanupAuthorityLabelArgs(env);
    const resource = `system-codeql-${env.CI_PROJECT_ID}-${env.CI_JOB_ID}`;
    const image = `system-codeql:ci-${env.CI_PROJECT_ID}-${env.CI_JOB_ID}`;
    const label = 'org.system-bootstrapper.codeql-job';
    const report = path.join(root, 'test-results/codeql');
    fs.mkdirSync(report, { recursive: true });
    const run = (
      args: string[],
      timeout: number | null = null,
      inputFile?: string,
      cleanup = false,
    ) =>
      this.process.run('docker', args, {
        cwd: root,
        env,
        timeout,
        inputFile,
        signal: cleanup ? undefined : signal,
      });
    // OCI startup can fail before scanner logs exist. Keep private, bounded evidence.
    const startup = async (phase: 'create' | 'start', args: string[]): Promise<void> => {
      const chunks: Buffer[] = [];
      const limit = 16 * 1024;
      let bytes = 0;
      let failure: unknown;
      let failed = false;
      try {
        await this.process.run('docker', args, {
          cwd: root,
          env,
          timeout: null,
          signal,
          output: (chunk) => {
            const available = Math.max(0, limit - bytes);

            if (available) {
              chunks.push(chunk.subarray(0, available));
            }

            bytes += Math.min(chunk.length, available);
          },
        });
      } catch (error) {
        failure = error;
        failed = true;
      }

      let text = new StringDecoder('utf8').write(Buffer.concat(chunks));
      const secrets = Object.entries(env)
        .flatMap(([key, value]) =>
          /token|pass(?:word)?|secret|credential|auth/i.test(key) &&
          typeof value === 'string' &&
          value.length >= 4
            ? [value, encodeURIComponent(value)]
            : [],
        )
        .sort((a, b) => b.length - a.length);
      for (const secret of secrets) {
        text = text.split(secret).join('[REDACTED]');
        for (let size = Math.min(secret.length - 1, text.length); size > 0; size--) {
          if (text.endsWith(secret.slice(0, size))) {
            text = text.slice(0, -size) + '[REDACTED]';
            break;
          }
        }
      }
      text = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@');
      text = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]*$/gi, '$1[REDACTED]');
      text = new StringDecoder('utf8').write(Buffer.from(text).subarray(0, limit));
      const outcome = {
        phase,
        outcome: failed ? 'failed' : 'passed',
        status: failed ? (failure instanceof ProcessFailure ? failure.status : null) : 0,
        signal: failure instanceof ProcessFailure ? failure.signal : null,
        uncertain: failed ? !(failure instanceof ProcessFailure) || failure.uncertain : false,
      };
      for (const [extension, content] of [
        ['log', text],
        ['json', JSON.stringify(outcome) + '\n'],
      ]) {
        try {
          fs.writeFileSync(path.join(report, `startup-${phase}.${extension}`), content, {
            mode: 0o600,
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              stage: 'codeql',
              operation: 'write-startup-report',
              phase,
              reason: 'report-write-failed',
            }),
          );

          if (!failed) {
            failure = error;
            failed = true;
          }
        }
      }

      if (failed) {
        if (outcome.outcome === 'failed') {
          console.error(JSON.stringify({ stage: 'codeql', operation: phase, ...outcome }));
        }

        throw failure;
      }
    };
    const cleanup = async (phase: string) => {
      let failure: unknown;
      try {
        await new DockerCleanupBackend(this.process).removeCurrentJobResources(root, env, [
          { scope: 'containers', name: resource },
          { scope: 'images', name: image },
        ]);
      } catch (error) {
        failure = error;
      }
      fs.writeFileSync(
        path.join(report, `cleanup-${phase}.json`),
        JSON.stringify({ status: failure ? 'failed' : 'passed' }) + '\n',
      );

      if (failure) {
        throw failure;
      }
    };

    if (cleanupOnly) {
      return cleanup('after-script');
    }

    const context = path.join(root, '.codeql-context');

    if (
      !/^[0-9a-f]{40}$/.test(env.CI_COMMIT_SHA || '') ||
      fs.readFileSync(path.join(context, 'revision'), 'utf8').trim() !== env.CI_COMMIT_SHA
    ) {
      throw Error('stale-codeql-source-context');
    }

    const checksum = fs.readFileSync(path.join(context, 'sha256'), 'utf8').trim();
    const archive = path.join(context, 'context.tar');
    const digest = createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) {
      digest.update(chunk);
    }

    if (!/^[0-9a-f]{64}$/.test(checksum) || digest.digest('hex') !== checksum) {
      throw Error('codeql-source-context-checksum-mismatch');
    }

    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-parent-'));
    fs.chmodSync(temporary, 0o700);
    const config = path.join(temporary, 'docker-config');
    fs.mkdirSync(config, { mode: 0o700 });
    let primary: unknown;
    try {
      await dockerBuild(
        this.process,
        [
          '--config',
          config,
          'build',
          '--label',
          `${label}=${owner}`,
          ...cleanupIdentity,
          '-f',
          'source/tests/codeql/Dockerfile',
          '-t',
          image,
          '-',
        ],
        { cwd: root, env, timeout: null, inputFile: archive, signal },
        path.join(report, 'build.log'),
      );
      await startup('create', [
        '--config',
        config,
        'create',
        '--name',
        resource,
        '--label',
        `${label}=${owner}`,
        ...cleanupIdentity,
        '--init',
        '--user',
        '1000:1000',
        '--network',
        'none',
        '--memory',
        '6g',
        '--memory-swap',
        '6g',
        '--cpus',
        '2',
        '--pids-limit',
        '256',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        image,
      ]);
      await startup('start', ['start', resource]);
      try {
        const status = (await run(['wait', resource])).trim();

        if (status !== '0') {
          primary = /^\d+$/.test(status)
            ? new ProcessFailure(
                'codeql-scanner',
                Number(status),
                null,
                false,
                undefined,
                'codeql-scanner',
              )
            : Error('codeql-scanner-invalid-exit-status');
        }
      } catch (error) {
        primary = error;
      }
      // Collect available evidence even after cancellation; do not hide the original failure.
      try {
        const log = await run(['logs', resource], 150000, undefined, true);
        fs.writeFileSync(path.join(report, 'scan.log'), log);
        process.stdout.write(log);
      } catch (error) {
        console.error(
          JSON.stringify({
            stage: 'codeql',
            operation: 'collect-log',
            reason: 'scan-log-unavailable',
          }),
        );
        primary ??= error;
      }
      for (const file of ['tool.json', 'results.sarif', 'gate.json']) {
        try {
          await run(
            ['cp', `${resource}:/reports/${file}`, path.join(report, file)],
            150000,
            undefined,
            true,
          );
        } catch (error) {
          console.error(
            JSON.stringify({
              stage: 'codeql',
              operation: 'collect-report',
              report: file,
              reason: 'report-copy-failed',
            }),
          );
          primary ??= error;
        }
      }
      fs.copyFileSync(path.join(context, 'manifest.json'), path.join(report, 'source.json'));
    } catch (error) {
      primary ??= error;
    }
    try {
      await cleanup('on-exit');
    } catch (error) {
      console.error(
        JSON.stringify({ stage: 'codeql', operation: 'cleanup-scanner', reason: 'cleanup-failed' }),
      );
      primary ??= error;
    }
    try {
      fs.rmSync(temporary, { recursive: true, force: true });
    } catch (error) {
      console.error(
        JSON.stringify({
          stage: 'codeql',
          operation: 'cleanup-temporary-directory',
          reason: 'cleanup-failed',
        }),
      );
      primary ??= error;
    }

    if (primary) {
      throw primary;
    }
  }
}
