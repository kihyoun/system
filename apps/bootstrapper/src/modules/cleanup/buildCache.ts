import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildOptions, LifecycleProcess } from '../../common/runtime/managedChild';
import { cleanupAuthority } from './authority';
import { buildkitImage } from '../project-ci/deliveryPolicy';

const ownerLabel = 'org.system-bootstrapper.ci.build-cache';
export const buildCacheProjectLabel = 'org.system-bootstrapper.ci.build-cache.project';
const jobLabel = 'org.system-bootstrapper.ci.build-cache.job';
export const buildCacheAuthorityLabel = 'org.system-bootstrapper.cleanup-authority';
const policyLabel = 'org.system-bootstrapper.ci.build-cache.policy';
const stateDirectory = '/var/lib/buildkit';
const configFile = '/system-buildkitd.toml';
const gib = 1024 ** 3;
const dockerId = /^[a-f0-9]{64}$/;
const ownerId = /^[a-f0-9]{32}$/;
const cpus = 2;
const nanoCpus = cpus * 10 ** 9;
const pidsLimit = 512;
const bridge = 'bridge';
const memoryLimits = [2 * gib, 4 * gib, 6 * gib];

function buildMemory(jobName: string | undefined): number {
  switch (jobName) {
    case 'test:platform-candidate':
      return memoryLimits[2];
    case 'test:codeql':
    case 'test:candidate-image':
    case 'test:wizard-browser':
      return memoryLimits[1];
    default:
      return memoryLimits[0];
  }
}

export type BuildDocker = (args: string[], overrides?: Partial<ChildOptions>) => Promise<string>;

export function buildDocker(
  process: LifecycleProcess,
  { cwd, env, signal, inheritGroup }: Pick<ChildOptions, 'cwd' | 'env' | 'signal' | 'inheritGroup'>,
): BuildDocker {
  return (args, overrides = {}) =>
    process.run('docker', args, { cwd, env, signal, inheritGroup, timeout: 45000, ...overrides });
}

export function positiveId(value: string | undefined): value is string {
  return !!value && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
}

export function builderName(authority: string, project: string, job: string): string {
  return `system-ci-buildkit-${authority.slice(0, 16)}-${project}-${job}`;
}

export function volumeName(builder: string): string {
  return builder + '-state';
}

export function wholeNumber(value: string | undefined, fallback: number, maximum: number): number {
  if (value === undefined) {
    return fallback;
  }

  if (!/^[0-9]+$/.test(value) || Number(value) > maximum) {
    throw Error('invalid-ci-resource-threshold');
  }

  return Number(value);
}

function cachePolicy(env: NodeJS.ProcessEnv): string {
  const maximum = wholeNumber(env.SYSTEM_CI_BUILDKIT_MAX_GIB, 12, 256);
  const minimumFree = wholeNumber(env.SYSTEM_CI_BUILDKIT_FREE_GIB, 8, 256);
  const retention = wholeNumber(env.SYSTEM_CI_BUILDKIT_MAX_HOURS, 24, 168);

  if (!maximum || !retention) {
    throw Error('positive-ci-build-cache-limit-required');
  }

  return [
    '[worker.oci]',
    '  gc = true',
    `  max-parallelism = ${cpus}`,
    '  reservedSpace = 0',
    `  maxUsedSpace = ${maximum * gib}`,
    `  minFreeSpace = ${minimumFree * gib}`,
    '',
    '  [[worker.oci.gcpolicy]]',
    '    all = true',
    `    keepDuration = "${retention}h"`,
    '',
    '  [[worker.oci.gcpolicy]]',
    '    all = true',
    '    reservedSpace = 0',
    `    maxUsedSpace = ${maximum * gib}`,
    `    minFreeSpace = ${minimumFree * gib}`,
    '',
  ].join('\n');
}

export interface BuildCacheVolume {
  name: string;
  job: string;
  owner: string;
  createdAt: string;
}

export interface BuildCacheContainer {
  id: string;
  job: string;
  owner: string;
  policy: string;
  memoryBytes: number;
  running: boolean;
}

function record(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw Error('ci-build-cache-timestamp-unavailable');
  }

  return new Date(value).toISOString();
}

export function identifyVolume(
  input: unknown,
  authority: string,
  project: string,
): BuildCacheVolume | undefined {
  const volume = record(input);
  const labels = record(volume.Labels);
  const job = labels[jobLabel];
  const owner = labels[ownerLabel];

  if (
    labels[buildCacheAuthorityLabel] !== authority ||
    labels[buildCacheProjectLabel] !== project ||
    typeof job !== 'string' ||
    !positiveId(job) ||
    typeof owner !== 'string' ||
    !ownerId.test(owner) ||
    volume.Name !== volumeName(builderName(authority, project, job)) ||
    volume.Driver !== 'local' ||
    Object.keys(record(volume.Options)).length
  ) {
    return;
  }

  return { name: volume.Name, job, owner, createdAt: timestamp(volume.CreatedAt) };
}

export function identifyContainer(
  input: unknown,
  authority: string,
  project: string,
): BuildCacheContainer | undefined {
  const container = record(input);
  const config = record(container.Config);
  const host = record(container.HostConfig);
  const labels = record(config.Labels);
  const job = labels[jobLabel];
  const owner = labels[ownerLabel];
  const policy = labels[policyLabel];
  const running = record(container.State).Running;
  const mounts = Array.isArray(container.Mounts) ? container.Mounts : [];
  const mount = record(mounts[0]);

  if (
    labels[buildCacheAuthorityLabel] !== authority ||
    labels[buildCacheProjectLabel] !== project ||
    typeof job !== 'string' ||
    !positiveId(job) ||
    typeof owner !== 'string' ||
    !ownerId.test(owner) ||
    typeof policy !== 'string' ||
    !dockerId.test(policy) ||
    typeof container.Id !== 'string' ||
    !dockerId.test(container.Id) ||
    config.Image !== buildkitImage ||
    host.Privileged !== true ||
    host.NetworkMode !== bridge ||
    host.NanoCpus !== nanoCpus ||
    host.PidsLimit !== pidsLimit ||
    typeof host.Memory !== 'number' ||
    !memoryLimits.includes(host.Memory) ||
    host.MemorySwap !== host.Memory ||
    container.Name !== '/' + builderName(authority, project, job) ||
    !Array.isArray(config.Cmd) ||
    config.Cmd.length !== 2 ||
    config.Cmd[0] !== '--config' ||
    config.Cmd[1] !== configFile ||
    typeof running !== 'boolean' ||
    mounts.length !== 1 ||
    mount.Type !== 'volume' ||
    mount.RW !== true ||
    mount.Name !== volumeName(builderName(authority, project, job)) ||
    mount.Destination !== stateDirectory
  ) {
    return;
  }

  return {
    id: container.Id,
    job,
    owner,
    policy,
    memoryBytes: host.Memory,
    running,
  };
}

export async function inspectBuildCache(
  docker: BuildDocker,
  kind: 'container' | 'volume',
  ref: string,
): Promise<unknown> {
  const result: unknown = JSON.parse(await docker([kind, 'inspect', ref]));

  if (!Array.isArray(result) || result.length !== 1) {
    throw Error('ambiguous-ci-build-cache-inspection');
  }

  return result[0];
}

export function listBuildCaches(
  docker: BuildDocker,
  kind: 'container' | 'volume',
  filters: string[],
): Promise<string[]> {
  return docker([
    kind,
    'ls',
    ...(kind === 'container' ? ['--all', '--no-trunc'] : []),
    ...filters.flatMap((filter) => ['--filter', filter]),
    '--format',
    kind === 'container' ? '{{.ID}}' : '{{.Name}}',
  ]).then((output) => output.trim().split(/\s+/).filter(Boolean));
}

function labels(authority: string, project: string, job: string, owner: string): string[] {
  return [
    '--label',
    `${ownerLabel}=${owner}`,
    '--label',
    `${buildCacheAuthorityLabel}=${authority}`,
    '--label',
    `${buildCacheProjectLabel}=${project}`,
    '--label',
    `${jobLabel}=${job}`,
  ];
}

async function ensureBuilder(
  docker: BuildDocker,
  context: {
    authority: string;
    project: string;
    job: string;
    directory: string;
    policy: string;
    memoryBytes: number;
  },
): Promise<string> {
  const { authority, project, job, directory, policy, memoryBytes } = context;
  const name = builderName(authority, project, job);
  const state = volumeName(name);
  const policyHash = createHash('sha256').update(policy).digest('hex');
  const existingContainers = await listBuildCaches(docker, 'container', [`name=^/${name}$`]);
  const existingVolumes = await listBuildCaches(docker, 'volume', [`name=^${state}$`]);

  if (existingContainers.length > 1 || existingVolumes.length > 1) {
    throw Error('ambiguous-ci-build-cache');
  }

  const newOwner = randomBytes(16).toString('hex');

  if (!existingVolumes.length) {
    if (existingContainers.length) {
      throw Error('ci-build-cache-volume-missing');
    }

    await docker([
      'volume',
      'create',
      '--name',
      state,
      ...labels(authority, project, job, newOwner),
    ]);
  }

  const volume = identifyVolume(
    await inspectBuildCache(docker, 'volume', state),
    authority,
    project,
  );

  if (!volume || volume.job !== job || (!existingVolumes.length && volume.owner !== newOwner)) {
    throw Error('ci-build-cache-volume-owner-mismatch');
  }

  const id =
    existingContainers[0] ||
    (
      await docker(
        [
          'container',
          'create',
          '--name',
          name,
          '--privileged',
          '--init',
          '--network',
          bridge,
          '--cpus',
          String(cpus),
          '--memory',
          String(memoryBytes),
          '--memory-swap',
          String(memoryBytes),
          '--pids-limit',
          String(pidsLimit),
          '--log-driver',
          'local',
          '--log-opt',
          'max-size=10m',
          '--log-opt',
          'max-file=2',
          ...labels(authority, project, job, volume.owner),
          '--label',
          `${policyLabel}=${policyHash}`,
          '--mount',
          `type=volume,source=${state},target=${stateDirectory},volume-nocopy`,
          buildkitImage,
          '--config',
          configFile,
        ],
        { timeout: 300000 },
      )
    ).trim();

  if (!dockerId.test(id)) {
    throw Error('invalid-ci-build-cache-container-id');
  }

  const container = identifyContainer(
    await inspectBuildCache(docker, 'container', id),
    authority,
    project,
  );

  if (
    !container ||
    container.id !== id ||
    container.job !== job ||
    container.owner !== volume.owner ||
    container.policy !== policyHash ||
    container.memoryBytes !== memoryBytes
  ) {
    throw Error('ci-build-cache-container-owner-mismatch');
  }

  if (!container.running) {
    const filename = path.join(directory, 'buildkitd.toml');
    fs.writeFileSync(filename, policy, { mode: 0o600, flag: 'wx' });
    await docker(['container', 'cp', filename, id + ':' + configFile]);
    await docker(['container', 'start', id]);
  }

  return id;
}

/** Restrict persistent BuildKit state to the exact trusted GitLab project and job. */
export async function buildWithJobCache(
  process: LifecycleProcess,
  args: string[],
  options: ChildOptions,
): Promise<void> {
  if (options.env.GITLAB_CI !== 'true') {
    await process.run('docker', args, options);
    return;
  }

  const authority = cleanupAuthority(options.env);
  const project = options.env.CI_PROJECT_ID;
  const job = options.env.CI_JOB_ID;
  const withConfig = args[0] === '--config';
  const build = args.slice(withConfig ? 2 : 0);

  if (!positiveId(project) || !positiveId(job) || build[0] !== 'build') {
    throw Error('exact-outer-ci-build-identity-required');
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'system-ci-builder-'));
  const env: NodeJS.ProcessEnv = { ...options.env, BUILDX_CONFIG: path.join(directory, 'buildx') };

  if (withConfig) {
    env.DOCKER_CONFIG = args[1];
  }

  const docker = buildDocker(process, { ...options, env });
  let failed = false;
  try {
    const id = await ensureBuilder(docker, {
      authority,
      project,
      job,
      directory,
      policy: cachePolicy(env),
      memoryBytes: buildMemory(env.CI_JOB_NAME),
    });
    const client = builderName(authority, project, job);
    await docker([
      'buildx',
      'create',
      '--driver',
      'remote',
      '--name',
      client,
      `docker-container://${id}`,
    ]);
    await docker(['buildx', 'build', '--builder', client, '--load', ...build.slice(1)], {
      ...options,
      env,
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch (error) {
      if (!failed) {
        throw error;
      }
    }
  }
}
