import {
  spawn,
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from 'node:child_process';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { OwnedProcessGroup } from '../../common/runtime/processGroup';
import { uptime, stat, record } from './childJournal';
import {
  nativeFailureFacts,
  failureMarker,
  type UpgradeNativeFailureFacts,
} from './commandFailurePolicy';
export { uptime, stat, activeGroup } from './childJournal';
export interface WorkerJob {
  binary: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
}
export interface ChildJob extends WorkerJob {
  timeout: number | null;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('operation-payload-invalid');
  }

  return value as Record<string, unknown>;
}
export function parseWorkerJob(value: unknown): WorkerJob {
  const job = object(value);

  if (
    typeof job.binary !== 'string' ||
    !job.binary ||
    !Array.isArray(job.args) ||
    job.args.some((arg) => typeof arg !== 'string') ||
    (job.cwd !== undefined && typeof job.cwd !== 'string')
  ) {
    throw Error('operation-owner-invalid');
  }

  if (job.env !== undefined) {
    for (const entry of Object.values(object(job.env))) {
      if (entry !== undefined && typeof entry !== 'string') {
        throw Error('operation-payload-invalid');
      }
    }
  }

  if (job.input !== undefined && typeof job.input !== 'string' && !Buffer.isBuffer(job.input)) {
    // JSON serializes an existing Buffer as {type:'Buffer',data:[...] }.
    const input = object(job.input);

    if (
      input.type !== 'Buffer' ||
      !Array.isArray(input.data) ||
      input.data.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
    ) {
      throw Error('operation-payload-invalid');
    }

    job.input = Buffer.from(input.data);
  }

  return job as unknown as WorkerJob;
}
export function parseJob(value: unknown): ChildJob {
  const job = parseWorkerJob(value),
    timeout = object(value).timeout;

  if (timeout === null && ['du', 'rsync'].includes(job.binary)) {
    return { ...job, timeout };
  }

  if (
    typeof timeout !== 'number' ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 1800000
  ) {
    throw Error('operation-owner-invalid');
  }

  return { ...job, timeout };
}
export function input(): Promise<ChildJob> {
  return new Promise((resolve, reject) => {
    let raw = '';
    process.stdin.on('data', (chunk: Buffer) => {
      raw += chunk.toString();

      if (raw.length > 12 * 1024 * 1024) {
        reject(Error('operation-payload-too-large'));
      }
    });
    process.stdin.on('end', () => {
      try {
        resolve(parseJob(JSON.parse(raw) as unknown));
      } catch {
        reject(Error('operation-payload-invalid'));
      }
    });
    process.stdin.on('error', reject);
  });
}
type WorkerExecute = (
  binary: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => SpawnSyncReturns<string>;
export async function worker(
  read: () => Promise<WorkerJob> = input,
  execute: WorkerExecute = spawnSync,
): Promise<void> {
  const job = parseWorkerJob(await read());
  const result = execute(job.binary, job.args, {
    cwd: job.cwd,
    env: job.env,
    input: job.input,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });

  if (result.error || result.signal || result.status !== 0) {
    process.stderr.write(
      failureMarker(nativeFailureFacts(result.error, result.status, result.signal)) + '\n',
    );
  } else {
    if (result.stdout) {
      process.stdout.write(result.stdout);
    }

    if (result.stderr) {
      process.stderr.write(result.stderr);
    }
  }

  process.exitCode = !result.error && Number.isInteger(result.status) ? result.status! : 1;
}
function registerWorker(
  directory: string,
  operation: string,
  group: number | undefined,
  timeout: number | null,
) {
  if (!group) {
    throw Error('operation-child-start-failed');
  }

  const watchdogIdentity = stat(process.pid),
    workerIdentity = stat(group);

  if (!watchdogIdentity || !workerIdentity) {
    throw Error('operation-child-identity-unavailable');
  }

  const witness = {
    format: 'system-gitlab-upgrade-child-v1',
    operation,
    watchdogPid: process.pid,
    watchdogStart: watchdogIdentity.start,
    group,
    workerStart: workerIdentity.start,
    deadline: timeout === null ? null : uptime() + timeout / 1000 + 3,
    phase: 'running',
  };
  const filename = path.join(directory, 'child.json');
  record(filename, witness);
  return { filename, witness, owned: new OwnedProcessGroup(group, workerIdentity.start) };
}

export async function watchdog(directory: string): Promise<void> {
  const job = await input(),
    owner = object(
      JSON.parse(fs.readFileSync(path.join(directory, 'upgrade-owner.json'), 'utf8')) as unknown,
    );

  if (
    owner.format !== 'system-gitlab-upgrade-lock-v1' ||
    typeof owner.operation !== 'string' ||
    !/^[a-f0-9]{32}$/.test(owner.operation)
  ) {
    throw Error('operation-owner-invalid');
  }

  const child = spawn(process.execPath, [path.join(__dirname, 'childEntry.js'), 'worker'], {
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let outcome: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let primary: UpgradeNativeFailureFacts | undefined;
  const exited = new Promise<true>((resolve) => {
    child.once('exit', (code, signal) => {
      outcome = { code, signal };
      resolve(true);
    });
    child.once('error', (error) => {
      primary ??= nativeFailureFacts(error, null, null);
      resolve(true);
    });
  });
  const closed = new Promise<true>((resolve) => child.once('close', () => resolve(true)));
  const waitForPipes = () => Promise.race([closed, sleep(2000, false, { ref: false })]);
  const closePipes = () => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  let registered: ReturnType<typeof registerWorker>;
  try {
    registered = registerWorker(directory, owner.operation, child.pid, job.timeout);
  } catch (error) {
    // The worker has received no job. Closing stdin revokes its only start
    // permission. Only the directly spawned child may be signalled here.
    closePipes();
    try {
      child.kill('SIGKILL');
    } catch {
      // EOF still prevents startup if delivery of the signal fails.
    }
    await waitForPipes();
    child.unref();
    throw error;
  }
  const { filename, witness, owned } = registered;
  const detachOutput = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') {
      throw error;
    }
  };
  process.stdout.on('error', detachOutput);
  process.stderr.on('error', detachOutput);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on('data', (bytes: Buffer) => stdout.push(bytes));
  child.stderr.on('data', (bytes: Buffer) => stderr.push(bytes));

  let hardKillTimer: NodeJS.Timeout | undefined;
  let drainTimer: NodeJS.Timeout | undefined;
  let stopUnconfirmed: () => void;
  const settlement = new Promise<false>((resolve) => {
    stopUnconfirmed = () => resolve(false);
  });
  const cleanupFailure: UpgradeNativeFailureFacts = {
    kind: 'native-error',
    exitCode: 1,
    signal: null,
  };
  const requestStop = (reason: UpgradeNativeFailureFacts) => {
    if (!outcome || outcome.code === 0) {
      primary ??= reason;
    }

    if (drainTimer) {
      return;
    }

    drainTimer = setTimeout(() => stopUnconfirmed(), 4000);
    try {
      owned.signal('SIGTERM');
      hardKillTimer = setTimeout(() => {
        try {
          owned.signal('SIGKILL');
        } catch {
          stopUnconfirmed();
        }
      }, 2000);
    } catch {
      stopUnconfirmed();
    }
  };
  const terminate = (signal: NodeJS.Signals) =>
    requestStop(nativeFailureFacts(undefined, null, signal));
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
  for (const signal of signals) {
    process.on(signal, terminate);
  }
  const timer =
    job.timeout === null
      ? undefined
      : setTimeout(() => {
          requestStop({ kind: 'timeout', exitCode: 124, signal: null, systemCode: 'ETIMEDOUT' });
        }, job.timeout);
  child.stdin.on('error', (error) => requestStop(nativeFailureFacts(error, null, null)));
  child.stdin.end(JSON.stringify(job));
  let settled = false;
  try {
    if (await Promise.race([exited, settlement])) {
      clearTimeout(timer);

      if (owned.active()) {
        if (outcome?.code === 0) {
          // A clean leader exit cannot account for descendants that outlive it.
          primary ??= cleanupFailure;
        }

        owned.signal('SIGTERM');
        await sleep(100);
        const until = performance.now() + 2000;
        while (owned.active() && performance.now() < until) {
          owned.signal('SIGKILL');
          await sleep(20);
        }
      }

      if (!owned.active()) {
        // The local group can drain while an escaped process still owns a
        // descriptor. Only the local transport is closed on expiry.
        settled = await Promise.race([waitForPipes(), settlement]);
      }
    }
  } catch {
    // The result below keeps any earlier stop reason or the native exit status.
  } finally {
    clearTimeout(timer);
    clearTimeout(hardKillTimer);
    clearTimeout(drainTimer);
    for (const signal of signals) {
      process.off(signal, terminate);
    }
  }

  if (!settled) {
    child.unref();
    closePipes();

    if (!outcome || outcome.code === 0) {
      primary ??= cleanupFailure;
    }
  }

  if (outcome?.signal) {
    primary ??= nativeFailureFacts(undefined, null, outcome.signal);
  }

  const failed = () => (primary ? (primary.exitCode ?? 1) : (outcome?.code ?? 1));

  if (settled) {
    try {
      record(filename, { ...witness, phase: 'completed', exitCode: failed() });
    } catch {
      if (failed() === 0) {
        primary = cleanupFailure;
      }
    }
  }

  // Cancellation and transport failures discard any raced command output. A
  // command which failed first retains its own validated worker failure record.
  if (primary) {
    process.stderr.write(failureMarker(primary) + '\n');
  } else {
    process.stdout.write(Buffer.concat(stdout));
    process.stderr.write(Buffer.concat(stderr));
  }

  process.exitCode = failed();
}
