import fs from 'node:fs';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { availableMemory, availableFilesystem } from '../ci/candidateCapacity';
import { cleanupAuthority } from './authority';
import { buildDocker, wholeNumber } from './buildCache';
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

interface CapacityVerdict {
  requiredBytes: number;
  availableBytes?: number;
  status: 'ready' | 'insufficient' | 'unverified';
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
    return String(stat.bavail * stat.bsize);
  };
  process.stdout.write(
    JSON.stringify({
      volume: free('/ci-storage'),
      snapshot: free('/'),
      memory: fs.readFileSync('/proc/meminfo', 'utf8'),
    }),
  );
}

async function measureDaemon(context: CleanupContext, process: LifecycleProcess) {
  const docker = buildDocker(process, {
    cwd: context.root,
    env: context.env,
    signal: context.signal,
  });
  try {
    const authority = cleanupAuthority(context.env);
    const volume = 'system-ci-capacity-' + authority.slice(0, 24) + '-' + context.projectId;
    const label = 'org.system-bootstrapper.capacity-owner';
    const owner = authority + '/' + context.projectId;
    // One empty project-owned volume measures the daemon's volume filesystem across jobs.
    // Docker's idempotent create does not establish ownership if the name already exists.
    await docker(['volume', 'create', '--driver', 'local', '--label', label + '=' + owner, volume]);
    const format =
      '{{.Name}}|{{.Driver}}|{{.Scope}}|{{len .Options}}|{{index .Labels "' + label + '"}}';
    const identity = (await docker(['volume', 'inspect', '--format', format, volume])).trim();

    if (identity !== [volume, 'local', 'local', '0', owner].join('|')) {
      throw Error('cleanup-capacity-volume-unverified');
    }

    const output = await docker(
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
      { timeout: 120000, input: '(' + daemonCapacityProbe.toString() + ')()' },
    );
    const result = JSON.parse(output);
    const bytes = (input: unknown) =>
      typeof input === 'string' && /^\d+$/.test(input) && Number.isSafeInteger(Number(input))
        ? Number(input)
        : undefined;
    return {
      volumeAvailableBytes: bytes(result.volume),
      snapshotAvailableBytes: bytes(result.snapshot),
      memoryAvailableBytes:
        typeof result.memory === 'string'
          ? observe(() => availableMemory(result.memory))
          : undefined,
    };
  } catch {
    context.signal?.throwIfAborted();
    return {};
  }
}

export async function measureDockerStorage(
  context: CleanupContext,
  process: LifecycleProcess = new ManagedChildProcess(),
): Promise<DockerStorage> {
  const result = await measureDaemon(context, process);
  return {
    ...(result.volumeAvailableBytes === undefined
      ? {}
      : { volumeAvailableBytes: result.volumeAvailableBytes }),
    ...(result.snapshotAvailableBytes === undefined
      ? {}
      : { snapshotAvailableBytes: result.snapshotAvailableBytes }),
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
  const daemonMemory = verdict(memory.requiredBytes, storage.memoryAvailableBytes);
  const dockerVolumes = verdict(dockerRequired, storage.volumeAvailableBytes);
  const dockerSnapshots = verdict(dockerRequired, storage.snapshotAvailableBytes);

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
