import fs from 'node:fs';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { availableMemory, availableFilesystem } from '../ci/candidateCapacity';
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
  workspace: CapacityVerdict;
  dockerVolumes: CapacityVerdict;
  dockerSnapshots: CapacityVerdict;
}

export function isCapacityProfile(value: string): value is CapacityProfile {
  return Object.hasOwn(profiles, value);
}

export async function measureDockerStorage(
  context: CleanupContext,
  process: LifecycleProcess = new ManagedChildProcess(),
): Promise<DockerStorage> {
  const docker = buildDocker(process, {
    cwd: context.root,
    env: context.env,
    signal: context.signal,
  });

  try {
    // The daemon creates the empty local volume and mounts it read-only. The second
    // path measures the filesystem hosting container snapshots on the same daemon.
    const output = await docker(
      [
        'run',
        '--rm',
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
        `type=volume,target=${volumeTarget},readonly,volume-nocopy`,
        '--entrypoint',
        '/bin/busybox',
        probeImage,
        'stat',
        '-f',
        '-c',
        '%a %S',
        volumeTarget,
        '/',
      ],
      { timeout: 120000 },
    );
    const lines = output.trim().split('\n');

    if (lines.length !== 2) {
      return {};
    }

    const [volumeAvailableBytes, snapshotAvailableBytes] = lines.map((line) => {
      const match = /^(\d+) (\d+)$/.exec(line.trim());
      return match
        ? observe(() => availableFilesystem({ bavail: BigInt(match[1]), bsize: BigInt(match[2]) }))
        : undefined;
    });
    return { volumeAvailableBytes, snapshotAvailableBytes };
  } catch {
    context.signal?.throwIfAborted();
    return {};
  }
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
  const storage = await measureDockerStorage(context, process);
  const dockerVolumes = verdict(dockerRequired, storage.volumeAvailableBytes);
  const dockerSnapshots = verdict(dockerRequired, storage.snapshotAvailableBytes);

  return {
    ready: [memory, workspace, dockerVolumes, dockerSnapshots].every(
      (item) => item.status === 'ready',
    ),
    profile,
    memory,
    workspace,
    dockerVolumes,
    dockerSnapshots,
  };
}
