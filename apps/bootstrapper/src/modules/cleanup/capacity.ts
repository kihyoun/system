import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ManagedChildFailure,
  ManagedChildProcess,
  type ChildOptions,
  type LifecycleProcess,
  type ManagedChildFailureCause,
} from '../../common/runtime/managedChild';
import { availableMemory, availableFilesystem } from '../ci/candidateCapacity';
import { cleanupAuthority } from './authority';
import { buildDocker, positiveId, wholeNumber, type BuildDocker } from './buildCache';
import { cleanupJobScratchPath } from './files';
import type { CleanupContext } from './types';

const gib = 1024 ** 3;
const probeImage =
  'node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f';
const volumeTarget = '/ci-storage';

const profiles = {
  documentation: { memory: 2, workspace: 2, docker: 3 },
  isolated: { memory: 4, workspace: 6, docker: 10 },
  codeql: { memory: 8, workspace: 8, docker: 14 },
  'wizard-browser': { memory: 6, workspace: 8, docker: 14 },
  'candidate-image': { memory: 6, workspace: 8, docker: 18 },
  platform: { memory: 14, workspace: 40, docker: 40 },
  build: { memory: 4, workspace: 4, docker: 8 },
};

export type CapacityProfile = keyof typeof profiles;

export interface DockerStorage {
  volumeAvailableBytes?: number;
  snapshotAvailableBytes?: number;
}

type DaemonOperation =
  'selector' | 'volume-inspect' | 'volume-list' | 'volume-create' | 'probe-run' | 'probe-read';

const childFailureKinds = new Set<ManagedChildFailureCause>([
  'cancelled',
  'timeout',
  'output-limit',
  'output-handler',
  'descendants',
  'process-error',
  'cleanup-failure',
  'input-failure',
  'spawn-failure',
  'nonzero-exit',
  'signal',
]);

const milestones = ['reported', 'memory', 'snapshot', 'volume', 'started'] as const;
type ProbeMilestone = (typeof milestones)[number];
const daemonEvents = {
  create: 'created',
  start: 'started',
  die: 'exited',
  destroy: 'removed',
} as const;
type ProbeEvent = (typeof daemonEvents)[keyof typeof daemonEvents];

interface ProbeObservation {
  pullRequested?: true;
  creationAcknowledged?: true;
  milestone?: ProbeMilestone;
  events?: ProbeEvent[];
}

interface DaemonDiagnostic {
  probe?: ProbeObservation;
  operation: DaemonOperation;
  failureKind:
    | ManagedChildFailureCause
    | 'process-failed'
    | 'invalid-selector'
    | 'invalid-output'
    | 'ownership-unverified';
}

interface CapacityVerdict {
  requiredBytes: number;
  availableBytes?: number;
  status: 'ready' | 'insufficient' | 'unverified';
  diagnostic?: DaemonDiagnostic;
}

type DaemonReading = { availableBytes: number } | { diagnostic: DaemonDiagnostic };
interface DaemonReadings {
  memory: DaemonReading;
  volume: DaemonReading;
  snapshot: DaemonReading;
}

class DaemonMeasurementFailure extends Error {
  constructor(
    readonly diagnostic: DaemonDiagnostic,
    readonly settledNonzero = false,
  ) {
    super('cleanup-daemon-capacity-unverified');
  }
}

export interface CapacityReport {
  ready: boolean;
  profile: CapacityProfile;
  memory: CapacityVerdict;
  daemonMemory: CapacityVerdict;
  workspace: CapacityVerdict;
  dockerVolumes: CapacityVerdict;
  dockerSnapshots: CapacityVerdict;
}

export function isCapacityProfile(value: string): value is CapacityProfile {
  return Object.hasOwn(profiles, value);
}

/** Sent as source to the pinned Node probe so measurements run on the selected daemon. */
function daemonCapacityProbe() {
  const mark = (phase: string) => process.stderr.write('system-capacity-probe:' + phase + '\n');
  mark('started');
  const fs: typeof import('node:fs') = require('node:fs');
  const free = (directory: string) => {
    const stat = fs.statfsSync(directory, { bigint: true });
    return stat.bavail >= 0n && stat.bsize > 0n ? String(stat.bavail * stat.bsize) : undefined;
  };
  mark('volume');
  const volume = free('/ci-storage');
  mark('snapshot');
  const snapshot = free('/');
  mark('memory');
  const memory = fs.readFileSync('/proc/meminfo', 'utf8');
  process.stdout.write(JSON.stringify({ volume, snapshot, memory }));
  mark('reported');
}

function failure(
  operation: DaemonOperation,
  failureKind: DaemonDiagnostic['failureKind'],
): DaemonMeasurementFailure {
  return new DaemonMeasurementFailure({ operation, failureKind });
}

function checkCancellation(operation: DaemonOperation, signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw failure(operation, 'cancelled');
  }
}

async function daemonCommand(
  docker: BuildDocker,
  operation: DaemonOperation,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
  onOutput?: ChildOptions['output'],
): Promise<string> {
  checkCancellation(operation, signal);

  if (timeout <= 0) {
    throw failure(operation, 'timeout');
  }

  let output: string;
  try {
    output = await docker(args, { timeout, output: onOutput, maxBuffer: 64 * 1024 });
  } catch (error) {
    checkCancellation(operation, signal);

    if (error instanceof ManagedChildFailure && childFailureKinds.has(error.failureKind)) {
      throw new DaemonMeasurementFailure(
        { operation, failureKind: error.failureKind },
        error.failureKind === 'nonzero-exit' &&
          typeof error.status === 'number' &&
          error.status > 0 &&
          !error.uncertain &&
          error.cleanupFailures.length === 0,
      );
    }

    throw failure(operation, 'process-failed');
  }
  checkCancellation(operation, signal);

  if (typeof output !== 'string') {
    throw failure(operation, 'invalid-output');
  }

  return output;
}

async function selectVolume(
  docker: BuildDocker,
  volume: string,
  owner: string,
  signal?: AbortSignal,
): Promise<void> {
  const label = 'org.system-bootstrapper.capacity-owner';
  const template =
    '{{.Name}}|{{.Driver}}|{{.Scope}}|{{len .Options}}|{{index .Labels "' + label + '"}}';
  const expected = [volume, 'local', 'local', '0', owner].join('|');
  // Keep the original aggregate metadata budget, including absence confirmation and readback.
  const deadline = performance.now() + 90_000;
  const command = (operation: DaemonOperation, args: string[]) =>
    daemonCommand(
      docker,
      operation,
      args,
      Math.min(45_000, Math.floor(deadline - performance.now())),
      signal,
    );
  const inspect = async () => {
    const identity = await command('volume-inspect', [
      'volume',
      'inspect',
      '--format',
      template,
      volume,
    ]);

    if (identity.trim() !== expected) {
      throw failure('volume-inspect', 'ownership-unverified');
    }
  };
  try {
    // Healthy jobs only read the existing owner. Repeated idempotent create
    // requests still contend on Docker's volume metadata under parallel builds.
    await inspect();
    return;
  } catch (error) {
    if (!(error instanceof DaemonMeasurementFailure) || !error.settledNonzero) {
      throw error;
    }
  }

  // A failing inspect alone cannot establish absence. The exact volume may
  // have appeared while the first inspection was in flight.
  const names = (
    await command('volume-list', [
      'volume',
      'ls',
      '--filter',
      'name=^' + volume + '$',
      '--format',
      '{{.Name}}',
    ])
  ).trim();

  if (names === volume) {
    await inspect();
    return;
  }

  if (names !== '') {
    throw failure('volume-list', 'invalid-output');
  }

  let creationFailure: unknown;
  try {
    await command('volume-create', [
      'volume',
      'create',
      '--driver',
      'local',
      '--label',
      label + '=' + owner,
      volume,
    ]);
  } catch (error) {
    if (error instanceof DaemonMeasurementFailure && error.diagnostic.failureKind === 'cancelled') {
      throw error;
    }

    creationFailure = error;
  }

  // An idempotent create can lose the response or race another job that
  // created the exact shared volume. Its response never authorizes the mount.
  try {
    await inspect();
  } catch (error) {
    throw creationFailure && error instanceof DaemonMeasurementFailure && error.settledNonzero
      ? creationFailure
      : error;
  }
}

function readProbe(output: string): DaemonReadings {
  let payload: unknown;
  try {
    payload = JSON.parse(output);
  } catch {
    throw failure('probe-read', 'invalid-output');
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw failure('probe-read', 'invalid-output');
  }

  const { memory, volume, snapshot } = payload as Record<string, unknown>;
  const bytes = (input: unknown) =>
    typeof input === 'string' && /^\d+$/.test(input) && Number.isSafeInteger(Number(input))
      ? Number(input)
      : undefined;
  const reading = (amount: number | undefined): DaemonReading =>
    amount === undefined
      ? { diagnostic: { operation: 'probe-read', failureKind: 'invalid-output' } }
      : { availableBytes: amount };
  return {
    memory: reading(
      typeof memory === 'string' ? observe(() => availableMemory(memory)) : undefined,
    ),
    volume: reading(bytes(volume)),
    snapshot: reading(bytes(snapshot)),
  };
}

function acknowledgedId(cidfile: string): string | undefined {
  try {
    const stat = fs.lstatSync(cidfile);

    if (stat.isFile() && stat.size === 64) {
      const id = fs.readFileSync(cidfile, 'utf8');
      return /^[a-f0-9]{64}$/.test(id) ? id : undefined;
    }
  } catch {
    // Docker may have failed before recording a successful create response.
  }
}

async function observedEvents(
  docker: BuildDocker,
  container: string,
  started: number,
): Promise<ProbeEvent[]> {
  try {
    const output = await docker(
      [
        'events',
        '--since',
        String(Math.floor(started / 1000)),
        '--until',
        String(Math.ceil(Date.now() / 1000)),
        '--filter',
        'type=container',
        '--filter',
        'container=' + container,
        '--format',
        '{{.Type}}|{{.Actor.ID}}|{{.Action}}',
      ],
      { timeout: 3000, maxBuffer: 8192 },
    );
    const observed = new Set<ProbeEvent>();
    for (const line of output.split('\n')) {
      const [type, id, action, ...extra] = line.split('|');

      if (
        type === 'container' &&
        id === container &&
        Object.hasOwn(daemonEvents, action) &&
        extra.length === 0
      ) {
        observed.add(daemonEvents[action as keyof typeof daemonEvents]);
      }
    }
    return [...observed];
  } catch {
    // Bounded best-effort readback must never replace the measurement error.
    return [];
  }
}

function missingJobScratch(context: CleanupContext, temporary: string): boolean {
  if (
    context.phase !== 'post' ||
    !positiveId(context.jobId) ||
    temporary !== cleanupJobScratchPath(context)
  ) {
    return false;
  }

  try {
    return fs.lstatSync(temporary, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

async function runProbe(
  docker: BuildDocker,
  volume: string,
  context: CleanupContext,
): Promise<DaemonReadings> {
  const { signal } = context;
  checkCancellation('probe-run', signal);
  const temporary = os.tmpdir();
  let directory: string | undefined;
  try {
    directory = fs.mkdtempSync(path.join(temporary, 'system-capacity-probe-'));
  } catch (error) {
    // Post-cleanup may have just removed the job's exported TMPDIR. Only the
    // optional create acknowledgment depends on local scratch.
    if (
      (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
      !missingJobScratch(context, temporary)
    ) {
      throw failure('probe-run', 'process-failed');
    }
  }

  const cidfile = directory && path.join(directory, 'container-id');
  const started = Date.now();
  let stderr = '';
  let truncated = false;
  try {
    const output = await daemonCommand(
      docker,
      'probe-run',
      [
        'run',
        '--rm',
        ...(cidfile ? ['--cidfile', cidfile] : []),
        '--network',
        'none',
        '--read-only',
        '--memory',
        '64m',
        '--cpus',
        '0.25',
        '--pids-limit',
        '32',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--mount',
        'type=volume,source=' + volume + ',target=' + volumeTarget + ',readonly,volume-nocopy',
        '--entrypoint',
        'node',
        probeImage,
        '-e',
        '(' + daemonCapacityProbe.toString() + ')()',
      ],
      120_000,
      signal,
      (chunk, stream) => {
        if (stream === 'stderr') {
          stderr += chunk.toString();

          if (stderr.length > 8192) {
            truncated = true;
            stderr = stderr.slice(-8192);
          }
        }
      },
    );
    return readProbe(output);
  } catch (error) {
    if (
      !(error instanceof DaemonMeasurementFailure) ||
      signal?.aborted ||
      error.diagnostic.failureKind === 'cancelled'
    ) {
      throw error;
    }

    const lines = new Set(stderr.split(/\r?\n/).slice(truncated ? 1 : 0, -1));
    const container = cidfile && acknowledgedId(cidfile);
    const stage = milestones.find((phase) => lines.has('system-capacity-probe:' + phase));
    const events = container ? await observedEvents(docker, container, started) : [];
    const observation: ProbeObservation = {
      ...(lines.has("Unable to find image '" + probeImage + "' locally")
        ? { pullRequested: true }
        : {}),
      ...(container ? { creationAcknowledged: true } : {}),
      ...(stage ? { milestone: stage } : {}),
      ...(events.length ? { events } : {}),
    };

    if (Object.keys(observation).length) {
      error.diagnostic.probe = observation;
    }

    throw error;
  } finally {
    try {
      if (directory) {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    } catch {
      // This private scratch holds only the local acknowledgment. Do not mask the result.
    }
  }
}

async function measureDaemon(
  context: CleanupContext,
  process: LifecycleProcess,
): Promise<DaemonReadings> {
  const docker = buildDocker(process, {
    cwd: context.root,
    env: context.env,
    signal: context.signal,
  });
  try {
    checkCancellation('selector', context.signal);
    let authority: string;
    try {
      authority = cleanupAuthority(context.env);
    } catch {
      throw failure('selector', 'invalid-selector');
    }

    if (!positiveId(context.projectId)) {
      throw failure('selector', 'invalid-selector');
    }

    const volume = 'system-ci-capacity-' + authority.slice(0, 24) + '-' + context.projectId;
    await selectVolume(docker, volume, authority + '/' + context.projectId, context.signal);
    return await runProbe(docker, volume, context);
  } catch (error) {
    const diagnostic: DaemonDiagnostic =
      error instanceof DaemonMeasurementFailure
        ? error.diagnostic
        : { operation: 'probe-read', failureKind: 'invalid-output' };
    return { memory: { diagnostic }, volume: { diagnostic }, snapshot: { diagnostic } };
  }
}

export async function measureDockerStorage(
  context: CleanupContext,
  process: LifecycleProcess = new ManagedChildProcess(),
): Promise<DockerStorage> {
  const result = await measureDaemon(context, process);
  checkCancellation('probe-run', context.signal);
  return {
    ...('availableBytes' in result.volume
      ? { volumeAvailableBytes: result.volume.availableBytes }
      : {}),
    ...('availableBytes' in result.snapshot
      ? { snapshotAvailableBytes: result.snapshot.availableBytes }
      : {}),
  };
}

function verdict(requiredBytes: number, availableBytes?: number): CapacityVerdict {
  return {
    requiredBytes,
    availableBytes,
    status:
      availableBytes === undefined
        ? 'unverified'
        : availableBytes >= requiredBytes
          ? 'ready'
          : 'insufficient',
  };
}

function daemonVerdict(requiredBytes: number, reading: DaemonReading): CapacityVerdict {
  return 'availableBytes' in reading
    ? verdict(requiredBytes, reading.availableBytes)
    : { requiredBytes, status: 'unverified', diagnostic: reading.diagnostic };
}

function observe(measure: () => number): number | undefined {
  try {
    return measure();
  } catch {
    return;
  }
}

export async function checkCapacity(
  context: CleanupContext,
  profile: CapacityProfile,
  process?: LifecycleProcess,
): Promise<CapacityReport> {
  if (!isCapacityProfile(profile)) {
    throw Error('unknown-ci-capacity-profile');
  }

  const defaults = profiles[profile];
  const memory = verdict(
    wholeNumber(context.env.SYSTEM_CI_MIN_MEMORY_GIB, defaults.memory, 1024) * gib,
    observe(() => availableMemory(fs.readFileSync('/proc/meminfo', 'utf8'))),
  );
  const workspace = verdict(
    wholeNumber(context.env.SYSTEM_CI_MIN_WORKSPACE_GIB, defaults.workspace, 1024) * gib,
    observe(() => availableFilesystem(fs.statfsSync(context.root, { bigint: true }))),
  );
  const dockerRequired =
    wholeNumber(context.env.SYSTEM_CI_MIN_DOCKER_GIB, defaults.docker, 1024) * gib;
  const storage = await measureDaemon(context, process ?? new ManagedChildProcess());
  const daemonMemory = daemonVerdict(memory.requiredBytes, storage.memory);
  const dockerVolumes = daemonVerdict(dockerRequired, storage.volume);
  const dockerSnapshots = daemonVerdict(dockerRequired, storage.snapshot);

  return {
    ready: [memory, daemonMemory, workspace, dockerVolumes, dockerSnapshots].every(
      (item) => item.status === 'ready',
    ),
    profile,
    memory,
    daemonMemory,
    workspace,
    dockerVolumes,
    dockerSnapshots,
  };
}
