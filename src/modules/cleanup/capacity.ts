import fs from 'node:fs';
import {
  ManagedChildFailure,
  ManagedChildProcess,
  type LifecycleProcess,
  type ManagedChildFailureCause,
} from '../../common/runtime/managedChild';
import { availableMemory, availableFilesystem } from '../ci/candidateCapacity';
import { cleanupAuthority } from './authority';
import { buildDocker, positiveId, wholeNumber, type BuildDocker } from './buildCache';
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

interface DaemonDiagnostic {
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
  const fs: typeof import('node:fs') = require('node:fs');
  const free = (directory: string) => {
    const stat = fs.statfsSync(directory, { bigint: true });
    return stat.bavail >= 0n && stat.bsize > 0n ? String(stat.bavail * stat.bsize) : undefined;
  };
  process.stdout.write(
    JSON.stringify({
      volume: free('/ci-storage'),
      snapshot: free('/'),
      memory: fs.readFileSync('/proc/meminfo', 'utf8'),
    }),
  );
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
  input?: string,
): Promise<string> {
  checkCancellation(operation, signal);

  if (timeout <= 0) {
    throw failure(operation, 'timeout');
  }

  let output: string;
  try {
    output = await docker(args, { timeout, input, maxBuffer: 64 * 1024 });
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
    const output = await daemonCommand(
      docker,
      'probe-run',
      [
        'run',
        '--rm',
        '--interactive',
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
        '-',
      ],
      120_000,
      context.signal,
      '(' + daemonCapacityProbe.toString() + ')()',
    );
    return readProbe(output);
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
