import { cleanupAuthority } from './authority';
import type { DockerVolume } from './dockerInspection';
import { decimalId, runnerCacheName } from './dockerOwnership';
import type { CleanupContext } from './types';

const runnerPrefix = 'com.gitlab.gitlab-runner.';
const runnerSystemId = /^[rs]_[a-zA-Z0-9]{8,64}$/;
const terminal = ['canceled', 'failed', 'skipped', 'success'];

interface RunnerCacheGeneration {
  name: string;
  creatorJobId: string;
  webUrl: string;
  managerId: string;
}

export type RunnerCacheEligibility = (
  generation: RunnerCacheGeneration,
  context: CleanupContext,
) => Promise<boolean>;

interface RunnerCleanupReader {
  readProject(context: CleanupContext, route: string): Promise<unknown>;
  readRunner(context: CleanupContext, creatorJobId: string, route: string): Promise<unknown>;
}

function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function numericId(value: unknown): string {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

export function runnerCacheProject(volume: DockerVolume): string | undefined {
  const value = volume.labels[runnerPrefix + 'project.id'];
  return decimalId.test(value ?? '') ? value : undefined;
}

export function runnerCacheGeneration(
  volume: DockerVolume,
  context: CleanupContext,
): RunnerCacheGeneration | undefined {
  const match = runnerCacheName.exec(volume.name);
  const label = (key: string) => volume.labels[runnerPrefix + key];
  const creatorJobId = label('job.id');
  const managerId = label('runner.system_id');
  const webUrl = label('job.url');

  if (
    !match ||
    runnerCacheProject(volume) !== context.projectId ||
    label('type') !== 'cache' ||
    label('managed') !== 'true' ||
    label('destination') !== '/cache' ||
    label('reusable') !== 'true' ||
    label('protected') !== String(!!match[1]) ||
    !decimalId.test(creatorJobId ?? '') ||
    !runnerSystemId.test(managerId ?? '')
  ) {
    return undefined;
  }

  try {
    const url = new URL(webUrl);

    if (
      url.search ||
      url.hash ||
      !url.pathname.endsWith('/-/jobs/' + creatorJobId) ||
      cleanupAuthority({ CI_SERVER_URL: url.origin }) !== cleanupAuthority(context.env)
    ) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  return { creatorJobId, managerId, webUrl, name: volume.name };
}

function retiredReference(
  context: CleanupContext,
  generation: RunnerCacheGeneration,
  runnerId: string,
) {
  // Supplying an exact volume, runner, and manager attests that this generation
  // was retired on this daemon. GitLab activity is still verified independently.
  const selected = context.env.SYSTEM_CLEANUP_RETIRED_RUNNER_CACHES ?? '';
  return selected.split(',').includes(`${runnerId}:${generation.managerId}:${generation.name}`);
}

export function createRunnerCacheEligibility(reader: RunnerCleanupReader): RunnerCacheEligibility {
  return async (generation, context) => {
    const { creatorJobId, managerId } = generation;

    try {
      const job = jsonRecord(await reader.readProject(context, '/jobs/' + creatorJobId));
      const runnerId = numericId(jsonRecord(job?.runner)?.id);

      if (
        numericId(job?.id) !== creatorJobId ||
        job?.web_url !== generation.webUrl ||
        !terminal.includes(String(job?.status)) ||
        jsonRecord(job?.runner_manager)?.system_id !== managerId ||
        !runnerId
      ) {
        return false;
      }

      const prefix = '/runners/' + runnerId;
      const read = (route: string) => reader.readRunner(context, creatorJobId, prefix + route);
      const [details, managers] = await Promise.all([read(''), read('/managers?per_page=100')]);
      const runner = jsonRecord(details);

      if (numericId(runner?.id) !== runnerId || !Array.isArray(managers)) {
        return false;
      }

      const matching = managers
        .map(jsonRecord)
        .filter((manager) => manager?.system_id === managerId);

      if (
        matching.length !== 1 ||
        (runner?.paused !== true &&
          (!['offline', 'stale'].includes(String(matching[0]?.status)) ||
            !retiredReference(context, generation, runnerId)))
      ) {
        return false;
      }

      const results = await Promise.all(
        ['preparing', 'running', 'waiting_for_callback', 'canceling'].map((status) =>
          read(`/jobs?system_id=${managerId}&status=${status}&per_page=1`),
        ),
      );
      return results.every((jobs) => Array.isArray(jobs) && jobs.length === 0);
    } catch {
      return false;
    }
  };
}
