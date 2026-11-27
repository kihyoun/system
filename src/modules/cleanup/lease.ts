import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ManagedChildFailure, type LifecycleProcess } from '../../common/runtime/managedChild';
import { processIdentity } from '../../common/runtime/processGroup';
import { cleanupAuthority } from './authority';
import type { CleanupContext, CleanupJobState } from './types';

const prefix = 'org.system-bootstrapper.cleanup-';
const image =
  'node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f';
const fullId = /^[0-9a-f]{64}$/;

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
    const command = async (args: string[], independent = false) => {
      try {
        return await this.process.run('docker', args, {
          cwd: context.root,
          env: context.env,
          timeout: 15000,
          signal: independent ? undefined : context.signal,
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
    const lookup = async (independent = false) => {
      const id = (
        await command(
          [
            'container',
            'ls',
            '--all',
            '--no-trunc',
            '--filter',
            'name=^/' + name + '$',
            '--format',
            '{{.ID}}',
          ],
          independent,
        )
      ).trim();

      if (id && !fullId.test(id)) {
        throw Error('cleanup-lock-identity-ambiguous');
      }

      return id;
    };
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
    let until = performance.now() + 180000;
    let observedOwner: string | undefined;
    let emptyAfterCreate = false;
    while (performance.now() < until) {
      context.signal?.throwIfAborted();
      let id = await lookup();

      if (!id) {
        let failure: unknown;
        try {
          id = (
            await command([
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
            ])
          ).trim();
        } catch (error) {
          failure = error;
        }

        if (!fullId.test(id)) {
          id = await lookup(true);
        }

        if (!id) {
          // A contender can release the name between a rejected create and readback.
          // Reuse the same name and nonce; even a delayed create cannot create a second lock.
          if (!emptyAfterCreate) {
            emptyAfterCreate = true;
            continue;
          }

          throw failure || Error('cleanup-lock-acquisition-unconfirmed');
        }
      }

      let held: Awaited<ReturnType<typeof inspect>>;
      try {
        held = await inspect(id);
      } catch (error) {
        if ((await lookup()) !== id) {
          continue;
        }

        throw error;
      }

      if (held.token === nonce) {
        return () => remove(id);
      }

      emptyAfterCreate = false;

      if (id !== observedOwner) {
        // A verified transfer is progress. Bound only a single unchanged holder.
        observedOwner = id;
        until = performance.now() + 180000;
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

      await delay(500 + Math.random() * 500, undefined, { signal: context.signal });
    }
    throw Error('cleanup-lock-busy-or-owner-unconfirmed');
  }
}
