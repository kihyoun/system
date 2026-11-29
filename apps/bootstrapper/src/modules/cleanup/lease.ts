import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type ChildOptions,
  ManagedChildFailure,
  type LifecycleProcess,
} from '../../common/runtime/managedChild';
import { processIdentity } from '../../common/runtime/processGroup';
import { cleanupAuthority } from './authority';
import type { CleanupContext, CleanupJobState } from './types';

const prefix = 'org.system-bootstrapper.cleanup-';
const image =
  'node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f';
const fullId = /^[0-9a-f]{64}$/;
const conflictLine =
  /^Error response from daemon: Conflict\. The container name "([^"\r\n]+)" is already in use by container "([a-f0-9]{64})"\. You have to remove \(or rename\) that container to be able to reuse that name\.\r?\n?$/;
const lockHorizon = 180000;
const conflictDiagnosticBytes = 512;

function conflictOwner(error: unknown, stderr: string, name: string): string | undefined {
  if (
    !(error instanceof ManagedChildFailure) ||
    error.failureKind !== 'nonzero-exit' ||
    error.uncertain ||
    error.status !== 1
  ) {
    return;
  }

  const match = conflictLine.exec(stderr);
  return match?.[1] === '/' + name ? match[2] : undefined;
}

function processOwner() {
  const start = processIdentity(process.pid)?.start;

  if (!start || !/^\d+$/.test(start)) {
    throw Error('cleanup-process-identity-unavailable');
  }

  return {
    boot: fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    namespace: fs.readlinkSync('/proc/self/ns/pid'),
    pid: String(process.pid),
    start,
  };
}

type JobState = (context: CleanupContext, id: string) => Promise<CleanupJobState>;

/** Docker's unique container name serializes clients across different runner filesystems. */
export class CleanupLease {
  constructor(
    private readonly process: LifecycleProcess,
    private readonly jobState: JobState,
  ) {}

  async currentExecutor(context: CleanupContext): Promise<string> {
    const job = context.jobId || '';
    const ids = new Set(
      [
        ...fs
          .readFileSync('/proc/self/mountinfo', 'utf8')
          .matchAll(/\/containers\/([a-f0-9]{64})\/(?:hostname|hosts|resolv\.conf) \/etc\//g),
      ].map((match) => match[1]),
    );
    const jobUrl = context.env.CI_JOB_URL;

    if (job && jobUrl && !/[\r\n\0]/.test(jobUrl) && ids.size === 1) {
      const [candidate] = ids;
      const listed = await this.readExecutor(
        [
          'container',
          'ls',
          '--no-trunc',
          '--filter',
          'id=' + candidate,
          '--filter',
          'label=com.gitlab.gitlab-runner.managed=true',
          '--filter',
          'label=com.gitlab.gitlab-runner.project.id=' + context.projectId,
          '--filter',
          'label=com.gitlab.gitlab-runner.job.id=' + job,
          '--filter',
          'label=com.gitlab.gitlab-runner.job.url=' + jobUrl,
          '--format',
          '{{.ID}}',
        ],
        { cwd: context.root, env: context.env, timeout: 15000, signal: context.signal },
      );

      if (listed.trim() === candidate) {
        return candidate;
      }
    }

    return '';
  }

  private async readExecutor(
    args: string[],
    options: Parameters<LifecycleProcess['run']>[2],
  ): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.process.run('docker', args, options);
      } catch (error) {
        options.signal?.throwIfAborted();

        if (!(error instanceof ManagedChildFailure)) {
          throw error;
        }

        if (attempt || error.failureKind !== 'timeout') {
          throw Error('cleanup-executor-inspection-' + error.failureKind, { cause: error });
        }
      }
    }
  }

  async acquire(context: CleanupContext): Promise<() => Promise<void>> {
    const authority = cleanupAuthority(context.env);
    const name = 'system-cleanup-lock-' + authority.slice(0, 24) + '-' + context.projectId;
    const nonce = randomBytes(16).toString('hex');
    const owner = processOwner();
    const command = async (
      args: string[],
      independent = false,
      output?: ChildOptions['output'],
    ) => {
      try {
        return await this.process.run('docker', args, {
          cwd: context.root,
          env: context.env,
          timeout: 15000,
          signal: independent ? undefined : context.signal,
          output,
        });
      } catch (error) {
        if (error instanceof ManagedChildFailure) {
          throw Error('cleanup-lock-' + args[1] + '-' + error.failureKind, { cause: error });
        }

        throw error;
      }
    };
    const job = context.jobId || '';
    const executor = await this.currentExecutor(context);
    const labels = {
      format: 'system-cleanup-lock-v1',
      authority,
      project: context.projectId,
      ...owner,
      nonce,
      job,
      executor,
    };
    const list = async (filter: string, independent = false) => {
      const id = (
        await command(
          ['container', 'ls', '--all', '--no-trunc', '--filter', filter, '--format', '{{.ID}}'],
          independent,
        )
      ).trim();

      if (id && !fullId.test(id)) {
        throw Error('cleanup-lock-identity-ambiguous');
      }

      return id;
    };
    const lookup = (independent = false) => list('name=^/' + name + '$', independent);
    const inspect = async (id: string) => {
      // Project only the public coordination fields. Never retrieve a container's environment.
      const fmt = [
        '{{.Name}}',
        '{{.Config.Image}}',
        '{{.State.Status}}',
        ...Object.keys(labels).map((key) => '{{index .Config.Labels "' + prefix + key + '"}}'),
      ].join('|');
      const [
        identified,
        selected,
        state,
        format,
        server,
        project,
        boot,
        namespace,
        pid,
        start,
        token,
        job,
        executor,
      ] = (await command(['container', 'inspect', '--format', fmt, id])).trim().split('|');

      if (
        identified !== '/' + name ||
        selected !== image ||
        state !== 'created' ||
        format !== labels.format ||
        server !== authority ||
        project !== context.projectId ||
        !/^[0-9a-f-]{36}$/.test(boot) ||
        !/^pid:\[\d+\]$/.test(namespace) ||
        !/^[1-9]\d*$/.test(pid) ||
        !/^\d+$/.test(start) ||
        !/^[a-f0-9]{32}$/.test(token) ||
        (job && !/^[1-9]\d*$/.test(job)) ||
        (executor && !fullId.test(executor))
      ) {
        throw Error('cleanup-lock-owner-unrecognized');
      }

      return { boot, namespace, pid, start, token, job, executor };
    };
    const remove = async (id: string) => {
      let failure: unknown;
      try {
        await command(['container', 'rm', id], true);
      } catch (error) {
        failure = error;
      }

      if ((await lookup(true)) === id) {
        throw failure || Error('cleanup-lock-release-unconfirmed');
      }
    };
    const waitForChange = () =>
      delay(500 + Math.random() * 500, undefined, { signal: context.signal });
    const observeCreate = async (
      primary: Error,
      conflictId: string | undefined,
      waitForOwn: boolean,
      until: number,
    ) => {
      try {
        do {
          context.signal?.throwIfAborted();
          const id = (await lookup()) || conflictId;

          if (id) {
            const held = await inspect(id);
            context.signal?.throwIfAborted();
            return held.token === nonce || conflictId ? { id, held } : undefined;
          }

          if (!waitForOwn || performance.now() >= until) {
            return;
          }

          await waitForChange();
        } while (performance.now() < until);
      } catch (readbackFailure) {
        const failures = [primary, readbackFailure];

        if (conflictId && !context.signal?.aborted && performance.now() < until) {
          try {
            // A settled 409 had no effect. Verify both the alias and its former occupant.
            if (!(await lookup()) && !(await list('id=' + conflictId))) {
              context.signal?.throwIfAborted();
              return { released: true } as const;
            }
          } catch (absenceFailure) {
            failures.push(absenceFailure);
          }
        }

        throw new AggregateError(failures, primary.message, { cause: primary });
      }
    };
    let until = performance.now() + lockHorizon;
    let observedOwner: string | undefined;
    while (performance.now() < until) {
      context.signal?.throwIfAborted();
      let id = await lookup();
      let held: Awaited<ReturnType<typeof inspect>> | undefined;

      if (!id) {
        let failure: Error | undefined;
        let native: unknown;
        let stderr = '';
        let excess = false;
        const output: NonNullable<ChildOptions['output']> = (chunk, stream) => {
          if (stream !== 'stderr' || excess) {
            return;
          }

          if (Buffer.byteLength(stderr) + chunk.length > conflictDiagnosticBytes) {
            stderr = '';
            excess = true;
          } else {
            stderr += chunk.toString('utf8');
          }
        };

        try {
          id = (
            await command(
              [
                'container',
                'create',
                '--name',
                name,
                '--network',
                'none',
                '--read-only',
                '--cap-drop',
                'ALL',
                ...Object.entries(labels).flatMap(([key, value]) => [
                  '--label',
                  prefix + key + '=' + value,
                ]),
                '--entrypoint',
                '/bin/false',
                image,
              ],
              false,
              output,
            )
          ).trim();
        } catch (error) {
          native = error instanceof Error ? error.cause : undefined;
          failure =
            native instanceof ManagedChildFailure && error instanceof Error
              ? error
              : Error('cleanup-lock-acquisition-unconfirmed', { cause: error });
        }

        if (!fullId.test(id)) {
          const conflictId = conflictOwner(native, stderr, name);

          if (conflictId) {
            failure = Error('cleanup-lock-create-name-conflict', { cause: failure });
          }

          const primary = failure ?? Error('cleanup-lock-acquisition-unconfirmed');
          // A spawned Docker request can still commit after its client times out.
          // Reconcile by name and original ownership nonce without another create.
          const waitForOwn =
            native instanceof ManagedChildFailure &&
            native.failureKind === 'timeout' &&
            native.spawned;
          const observed = await observeCreate(primary, conflictId, waitForOwn, until);

          if (!observed) {
            throw primary;
          }

          if ('released' in observed) {
            continue;
          }

          ({ id, held } = observed);
        }
      }

      if (!held) {
        try {
          held = await inspect(id);
        } catch (error) {
          if ((await lookup()) !== id) {
            continue;
          }

          throw error;
        }
      }

      if (held.token === nonce) {
        return () => remove(id);
      }

      if (id !== observedOwner) {
        // A verified transfer is progress. Bound only a single unchanged holder.
        observedOwner = id;
        until = performance.now() + lockHorizon;
      }

      const sameNamespace = held.boot === owner.boot && held.namespace === owner.namespace;
      const previous = sameNamespace ? processIdentity(Number(held.pid)) : undefined;
      let ownerGone = sameNamespace
        ? !previous || previous.start !== held.start || ['Z', 'X'].includes(previous.state)
        : false;

      if (!sameNamespace && held.executor) {
        const listed = await command([
          'container',
          'ls',
          '--all',
          '--no-trunc',
          '--filter',
          'id=' + held.executor,
          '--format',
          '{{.ID}}',
        ]);
        // Query GitLab only after the exact executor disappears.
        ownerGone = !listed.trim() && (await this.jobState(context, held.job)) === 'terminal';
      }

      if (ownerGone) {
        await remove(id);
        continue;
      }

      await waitForChange();
    }
    throw Error('cleanup-lock-busy-or-owner-unconfirmed');
  }
}
