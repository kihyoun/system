import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { addAbortListener } from 'node:events';
import type { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { merge, queueScheduler, ReplaySubject, Subject, type Observable } from 'rxjs';
import { ProcessFailure, processOperation, selectControlledFailureCode } from './process';
import { OwnedProcessGroup, processIdentity, ProcessGroupIdentityChanged } from './processGroup';

export interface ChildOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  input?: string;
  /** Stream a regular file directly to stdin without buffering an archive in memory. */
  inputFile?: string;
  /** Forward a native duplex protocol on the caller’s stdin without buffering it. */
  inheritStdin?: boolean;
  /** null omits a wall-clock deadline when the operation has its own lifecycle evidence. */
  timeout: number | null;
  maxBuffer?: number;
  /** Exact source-owned lines mapped only on a settled, unambiguous failure. */
  controlledFailureCodes?: Readonly<Record<string, string>>;
  inherit?: boolean;
  /** Forward both diagnostics streams to the caller's stderr when inheriting output. */
  stdoutToStderr?: boolean;
  /** Discard both native streams without retaining bytes or imposing an output limit. */
  discardOutput?: boolean;
  /** Local policy for settling the owned process after requesting termination. */
  termination?: Readonly<{ graceMs?: number; confirmationMs?: number }>;
  /** Receives bounded stdout/stderr for an owned diagnostic artifact. */
  output?: (chunk: Buffer, stream: 'stdout' | 'stderr') => void;
  /** Attach a binary stdout consumer immediately and await its backpressured settlement. */
  streamStdout?: (source: Readable, signal: AbortSignal) => Promise<void>;
  /** A verified upgrade supervisor already owns and journals this process group. */
  inheritGroup?: boolean;
}

export interface LifecycleProcess {
  run(binary: string, args: readonly string[], options: ChildOptions): Promise<string>;
}

type StopCause =
  | 'cancelled'
  | 'timeout'
  | 'output-limit'
  | 'output-handler'
  | 'descendants'
  | 'process-error'
  | 'cleanup-failure';

export type ManagedChildFailureCause =
  StopCause | 'input-failure' | 'spawn-failure' | 'nonzero-exit' | 'signal';

export type ManagedChildCleanupFailure =
  | 'input-close-failed'
  | 'group-identity-unavailable'
  | 'group-identity-changed'
  | 'group-inspection-failed'
  | 'signal-failed'
  | 'group-drain-unconfirmed'
  | 'leader-exit-unconfirmed'
  | 'stdio-drain-unconfirmed'
  | 'output-drain-unconfirmed';

type ManagedChildState =
  | { state: 'starting' }
  | { state: 'running' }
  | { state: 'stopping'; cause: StopCause }
  | { state: 'completed' }
  | {
      state: 'failed';
      cause: ManagedChildFailureCause;
      status: number | null;
      signal: NodeJS.Signals | null;
      uncertain: boolean;
      cleanupFailures: readonly ManagedChildCleanupFailure[];
    };

type ManagedChildStateEvent = { type: 'state' } & ManagedChildState;

export type ManagedChildEvent =
  ManagedChildStateEvent | { type: 'activity'; stream: 'stdout' | 'stderr'; bytes: number };

export type ManagedChildCancellationSignal = 'SIGTERM' | 'SIGINT' | 'SIGHUP';

export interface ManagedChildOperation {
  readonly events$: Observable<ManagedChildEvent>;
  readonly result: Promise<string>;
  cancel(signal?: ManagedChildCancellationSignal): void;
}

export class ManagedChildFailure extends ProcessFailure {
  readonly #ownedGroup?: OwnedProcessGroup;
  declare readonly outputFailure?: unknown;

  constructor(
    binary: string,
    status: number | null,
    signal: NodeJS.Signals | null,
    uncertain: boolean,
    controlledCode: string | undefined,
    readonly failureKind: ManagedChildFailureCause,
    readonly cleanupFailures: readonly ManagedChildCleanupFailure[],
    operation?: string,
    readonly spawned = false,
    ownedGroup?: OwnedProcessGroup,
    outputFailure?: unknown,
  ) {
    super(binary, status, signal, uncertain, controlledCode, operation);
    this.#ownedGroup = ownedGroup;

    if (outputFailure !== undefined) {
      Object.defineProperty(this, 'outputFailure', { value: outputFailure });

      if (failureKind === 'output-handler') {
        Object.defineProperty(this, 'cause', { value: outputFailure });
      }
    }
  }

  /** Recheck only the process group recorded at launch, without signalling it. */
  terminationConfirmed(): boolean {
    if (
      !this.cleanupFailures.includes('group-drain-unconfirmed') &&
      !this.cleanupFailures.includes('leader-exit-unconfirmed')
    ) {
      return true;
    }

    try {
      return this.#ownedGroup?.active() === false;
    } catch {
      return false;
    }
  }

  override diagnostic() {
    return {
      ...super.diagnostic(),
      reason: this.failureKind,
      cleanupFailures: this.cleanupFailures,
    };
  }
}

/** Own a process group unless a verified external supervisor already journals it. */
export class ManagedChildProcess implements LifecycleProcess {
  start(binary: string, args: readonly string[], options: ChildOptions): ManagedChildOperation {
    return new ChildExecution(binary, { ...options }, processOperation(binary, args)).start(args);
  }

  run(binary: string, args: readonly string[], options: ChildOptions): Promise<string> {
    return this.start(binary, args, options).result;
  }
}

const defaultBufferBytes = 1024 * 1024;
const terminationGraceMs = 5000;
const confirmationGraceMs = 2000;
const confirmationIntervalMs = 50;
const maximumTimerMs = 2_147_483_647;

interface Exit {
  status: number | null;
  signal: NodeJS.Signals | null;
}

function completion(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForClose(closed: Promise<void>, confirmationMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), confirmationMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

class ChildExecution {
  private readonly states = new ReplaySubject<ManagedChildStateEvent>(1);
  private readonly activity = new Subject<ManagedChildEvent>();
  private readonly stopped = completion();
  private readonly exited = completion();
  private readonly closed = completion();
  private readonly output: Buffer[] = [];
  private readonly stderr: Buffer[] = [];
  private readonly cleanupFailures = new Set<ManagedChildCleanupFailure>();
  private child?: ChildProcess;
  private group?: OwnedProcessGroup;
  private exit?: Exit;
  private cause?: ManagedChildFailureCause;
  private stopRequested = false;
  private terminationSignal: ManagedChildCancellationSignal = 'SIGTERM';
  private readonly graceMs: number;
  private readonly confirmationMs: number;
  private closeObserved = false;
  private spawnObserved = false;
  private done = false;
  private bytes = 0;
  private outputStopped = false;
  private streamAbort?: AbortController;
  private streamSettled?: Promise<void>;
  private outputFailure?: unknown;

  constructor(
    private readonly binary: string,
    private readonly options: ChildOptions,
    private readonly operationName: string,
  ) {
    this.graceMs = options.termination?.graceMs ?? terminationGraceMs;
    this.confirmationMs = options.termination?.confirmationMs ?? confirmationGraceMs;
  }

  start(args: readonly string[]): ManagedChildOperation {
    return operation(merge(this.activity, this.states), this.execute(args), (signal) =>
      this.stop('cancelled', signal),
    );
  }

  private state(state: ManagedChildState): void {
    // A subscriber can cancel synchronously. Deliver the current event to every
    // observer before delivering the stop that subscriber requested.
    queueScheduler.schedule(() => this.states.next(Object.freeze({ type: 'state', ...state })));
  }

  private stop(cause: StopCause, signal: ManagedChildCancellationSignal = 'SIGTERM'): void {
    if (this.done || this.stopRequested) {
      return;
    }

    this.cause ??= cause;
    this.stopRequested = true;
    this.terminationSignal = signal === 'SIGINT' || signal === 'SIGHUP' ? signal : 'SIGTERM';
    this.streamAbort?.abort();
    this.stopped.resolve();
    this.state({ state: 'stopping', cause });
  }

  private openInput(): number | undefined {
    if (
      (this.options.inputFile && this.options.input !== undefined) ||
      (this.options.inheritStdin &&
        (this.options.inputFile !== undefined || this.options.input !== undefined))
    ) {
      throw Error('ambiguous-process-input');
    }

    if (!this.options.inputFile) {
      return;
    }

    const fd = fs.openSync(
      this.options.inputFile,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );

    try {
      if (!fs.fstatSync(fd).isFile()) {
        throw Error('regular-process-input-required');
      }

      return fd;
    } catch (error) {
      this.closeInput(fd);
      throw error;
    }
  }

  private closeInput(fd: number): void {
    try {
      fs.closeSync(fd);
    } catch {
      this.cleanupFailures.add('input-close-failed');
    }
  }

  private spawn(args: readonly string[], inputFd: number | undefined): ChildProcess {
    const output = this.options.discardOutput
      ? 'ignore'
      : this.options.inherit
        ? 'inherit'
        : 'pipe';
    try {
      return spawn(this.binary, [...args], {
        cwd: this.options.cwd,
        env: this.options.env,
        detached: !this.options.inheritGroup,
        shell: false,
        stdio: [
          inputFd ?? (this.options.inheritStdin ? 'inherit' : 'pipe'),
          this.options.stdoutToStderr ? 2 : output,
          output,
        ],
      });
    } finally {
      if (inputFd !== undefined) {
        this.closeInput(inputFd);
      }
    }
  }

  private async execute(args: readonly string[]): Promise<string> {
    this.state({ state: 'starting' });
    let timer: NodeJS.Timeout | undefined;
    let abortListener: ReturnType<typeof addAbortListener> | undefined;

    try {
      if (this.options.signal?.aborted) {
        this.cause = 'cancelled';
        this.exit = { status: null, signal: 'SIGTERM' };
        throw this.failure();
      }

      if (
        !Number.isSafeInteger(this.graceMs) ||
        this.graceMs < 0 ||
        this.graceMs > maximumTimerMs ||
        !Number.isSafeInteger(this.confirmationMs) ||
        this.confirmationMs < confirmationIntervalMs ||
        this.confirmationMs > confirmationGraceMs
      ) {
        this.cause = 'cleanup-failure';
        throw this.failure();
      }

      if (
        (this.options.streamStdout && (this.options.inherit || this.options.output)) ||
        (this.options.discardOutput &&
          (this.options.inherit ||
            this.options.output ||
            this.options.streamStdout ||
            this.options.controlledFailureCodes)) ||
        (this.options.stdoutToStderr && !this.options.inherit)
      ) {
        this.cause = 'output-handler';
        throw Error('ambiguous-process-output');
      }

      let inputFd: number | undefined;
      try {
        inputFd = this.openInput();
      } catch (error) {
        this.cause = 'input-failure';
        throw error;
      }

      try {
        this.child = this.spawn(args, inputFd);
      } catch {
        this.cause = 'spawn-failure';
        throw this.failure();
      }

      this.observe(this.child);

      if (this.options.signal) {
        abortListener = addAbortListener(this.options.signal, () => this.stop('cancelled'));
      }

      if (this.options.timeout !== null) {
        timer = setTimeout(() => this.stop('timeout'), this.options.timeout);
      }

      if (this.cleanupFailures.size > 0) {
        this.stop('cleanup-failure');
      }

      await Promise.race([this.exited.promise, this.stopped.promise]);
      await this.confirmTermination();
      await this.drain(this.child);
      await this.drainOutput();

      if (this.cleanupFailures.size > 0) {
        this.cause ??= 'cleanup-failure';
      }

      if (this.cause) {
        throw this.failure();
      }

      return Buffer.concat(this.output).toString('utf8');
    } finally {
      clearTimeout(timer);
      abortListener?.[Symbol.dispose]();
      this.done = true;
      this.detach();
      this.finishEvents();
    }
  }

  private observe(child: ChildProcess): void {
    child.once('spawn', this.onSpawn);
    child.on('error', this.onError);
    child.once('exit', this.onExit);
    child.once('close', this.onClose);

    if (child.stdout && this.options.streamStdout) {
      this.streamAbort = new AbortController();
      this.streamSettled = this.forwardStdout(child.stdout, this.options.streamStdout);
      child.stdout.on('data', this.onForwardedStdout);
    } else {
      child.stdout?.on('data', this.onStdout).on('error', this.onStreamError);
    }

    child.stderr?.on('data', this.onStderr).on('error', this.onStreamError);
    child.stdin?.on('error', ignoreStdinError);

    if (child.pid && !this.options.inheritGroup) {
      try {
        const identity = processIdentity(child.pid);

        if (!identity || identity.group !== child.pid || identity.session !== child.pid) {
          throw Error('process-group-identity-unavailable');
        }

        this.group = new OwnedProcessGroup(child.pid, identity.start);
      } catch {
        this.cleanupFailures.add('group-identity-unavailable');
      }
    }

    child.stdin?.end(this.options.input);
  }

  private detach(): void {
    this.child
      ?.off('spawn', this.onSpawn)
      .off('error', this.onError)
      .off('exit', this.onExit)
      .off('close', this.onClose);
    this.child?.stdout
      ?.off('data', this.onStdout)
      .off('data', this.onForwardedStdout)
      .off('error', this.onStreamError);
    this.child?.stderr?.off('data', this.onStderr).off('error', this.onStreamError);
    // A pending stdin write can still emit EPIPE after its owner destroys the stream.
  }

  private readonly onSpawn = () => {
    this.spawnObserved = true;

    if (!this.stopRequested) {
      this.state({ state: 'running' });
    }
  };

  private readonly onError = () => {
    if (!this.spawnObserved) {
      this.cause ??= 'spawn-failure';
    } else {
      this.stop('process-error');
    }
  };

  private readonly onExit = (status: number | null, signal: NodeJS.Signals | null) => {
    if (this.exit) {
      return;
    }

    this.exit = { status, signal };

    if (signal !== null) {
      this.cause ??= 'signal';
    } else if (status !== 0) {
      this.cause ??= status === null ? 'process-error' : 'nonzero-exit';
    }

    this.exited.resolve();
  };

  private readonly onClose = (status: number | null, signal: NodeJS.Signals | null) => {
    this.onExit(status, signal);
    this.closeObserved = true;
    this.closed.resolve();
  };

  private readonly onStdout = (value: Buffer) => this.consume('stdout', value);
  private readonly onStderr = (value: Buffer) => this.consume('stderr', value);
  private readonly onForwardedStdout = (value: Buffer) =>
    this.reportActivity('stdout', value.length);
  private readonly onStreamError = () => this.stop('process-error');

  private reportActivity(stream: 'stdout' | 'stderr', bytes: number): void {
    queueScheduler.schedule(() =>
      this.activity.next(Object.freeze({ type: 'activity', stream, bytes })),
    );
  }

  private async forwardStdout(
    source: Readable,
    handler: NonNullable<ChildOptions['streamStdout']>,
  ): Promise<void> {
    const signal = this.streamAbort!.signal;
    try {
      await handler(source, signal);
    } catch (error) {
      if (!signal.aborted || !(error instanceof Error && error.name === 'AbortError')) {
        this.outputFailure = error;
        this.stop('output-handler');
      }
    }
  }

  private async drainOutput(): Promise<void> {
    if (!this.streamSettled) {
      return;
    }

    const completed = await Promise.race([
      this.streamSettled.then(() => true),
      this.stopped.promise.then(() => false),
    ]);

    if (!completed && !(await waitForClose(this.streamSettled, this.confirmationMs))) {
      this.cleanupFailures.add('output-drain-unconfirmed');
    }
  }

  private consume(stream: 'stdout' | 'stderr', value: Buffer): void {
    this.reportActivity(stream, value.length);

    if (this.outputStopped) {
      return;
    }

    this.bytes += value.length;

    if (this.bytes > (this.options.maxBuffer ?? defaultBufferBytes)) {
      this.outputStopped = true;
      this.stop('output-limit');
      return;
    }

    if (stream === 'stdout') {
      this.output.push(value);
    } else if (this.options.controlledFailureCodes) {
      this.stderr.push(value);
    }

    try {
      this.options.output?.(value, stream);
    } catch {
      this.outputStopped = true;
      this.stop('output-handler');
    }
  }

  private groupActive(): boolean | undefined {
    try {
      return this.group?.active();
    } catch (error) {
      this.cleanupFailures.add(
        error instanceof ProcessGroupIdentityChanged
          ? 'group-identity-changed'
          : 'group-inspection-failed',
      );
    }
  }

  private signalChild(signal: NodeJS.Signals, groupActive: boolean | undefined): void {
    try {
      if (groupActive) {
        this.group?.signal(signal);
      } else if (!this.exit && !this.cleanupFailures.has('group-identity-changed')) {
        this.child?.kill(signal);
      }
    } catch (error) {
      this.cleanupFailures.add(
        error instanceof ProcessGroupIdentityChanged ? 'group-identity-changed' : 'signal-failed',
      );
    }
  }

  private async confirmTermination(): Promise<void> {
    const escalateAt = performance.now() + this.graceMs;
    const confirmBy = escalateAt + this.confirmationMs;
    const attempted = new Set<string>();

    do {
      const groupActive = this.groupActive();

      if (this.exit && (groupActive === false || !this.group)) {
        if (this.cleanupFailures.has('group-identity-unavailable')) {
          this.cleanupFailures.add('group-drain-unconfirmed');
        }

        return;
      }

      if (this.exit && this.cleanupFailures.has('group-identity-changed')) {
        break;
      }

      if (groupActive && this.exit) {
        this.stop('descendants');
      }

      if (groupActive || (groupActive === undefined && !this.exit)) {
        const signal = performance.now() >= escalateAt ? 'SIGKILL' : this.terminationSignal;
        const attempt = (groupActive ? 'group' : 'leader') + ':' + signal;

        if (!attempted.has(attempt)) {
          attempted.add(attempt);
          this.signalChild(signal, groupActive);
        }
      }

      await delay(confirmationIntervalMs);
    } while (performance.now() < confirmBy);

    if (this.group || this.cleanupFailures.has('group-identity-unavailable')) {
      this.cleanupFailures.add('group-drain-unconfirmed');
    }
  }

  private async drain(child: ChildProcess): Promise<void> {
    if (this.closeObserved || (await waitForClose(this.closed.promise, this.confirmationMs))) {
      return;
    }

    if (!this.exit) {
      this.cleanupFailures.add('leader-exit-unconfirmed');
    }

    this.cleanupFailures.add('stdio-drain-unconfirmed');
    const streams = [child.stdin, child.stdout, child.stderr];
    const destroyed = Promise.all(
      streams.map(async (stream) => {
        if (stream && !stream.closed) {
          await new Promise<void>((resolve) => {
            stream.once('close', resolve);
            stream.destroy();
          });
        }
      }),
    );
    await waitForClose(
      destroyed.then(() => undefined),
      this.confirmationMs,
    );
    child.unref();
  }

  private uncertain(): boolean {
    return this.cause !== 'nonzero-exit' || this.stopRequested || this.cleanupFailures.size > 0;
  }

  private failure(): ManagedChildFailure {
    const status = this.exit?.status ?? null;
    const signal = this.exit?.signal ?? null;
    const uncertain = this.uncertain();
    const controlledCode =
      !uncertain && status !== null && status > 0
        ? selectControlledFailureCode(
            Buffer.concat(this.output).toString('utf8'),
            Buffer.concat(this.stderr).toString('utf8'),
            this.options.controlledFailureCodes,
          )
        : undefined;
    return new ManagedChildFailure(
      this.binary,
      status,
      signal,
      uncertain,
      controlledCode,
      this.cause ?? 'process-error',
      Object.freeze([...this.cleanupFailures]),
      this.operationName,
      this.spawnObserved || this.child?.pid !== undefined,
      this.group,
      this.outputFailure,
    );
  }

  private finishEvents(): void {
    const terminal: ManagedChildState = this.cause
      ? {
          state: 'failed',
          cause: this.cause,
          status: this.exit?.status ?? null,
          signal: this.exit?.signal ?? null,
          uncertain: this.uncertain(),
          cleanupFailures: Object.freeze([...this.cleanupFailures]),
        }
      : { state: 'completed' };
    this.state(terminal);
    queueScheduler.schedule(() => {
      this.activity.complete();
      this.states.complete();
    });
  }
}

function operation(
  events$: Observable<ManagedChildEvent>,
  result: Promise<string>,
  requestCancel: ((signal?: ManagedChildCancellationSignal) => void) | undefined,
): ManagedChildOperation {
  const settled = () => {
    requestCancel = undefined;
  };
  // Event-only observers may follow the result after it settles.
  void result.then(settled, settled);
  return { events$, result, cancel: (signal) => requestCancel?.(signal) };
}

function ignoreStdinError(): void {
  // EPIPE is settled by the child's exit result.
}
