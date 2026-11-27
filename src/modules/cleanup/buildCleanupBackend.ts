import { Injectable } from '@nestjs/common';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { cleanupAuthority } from './authority';
import {
  buildCacheAuthorityLabel,
  buildCacheProjectLabel,
  buildDocker,
  builderName,
  identifyContainer,
  identifyVolume,
  inspectBuildCache,
  listBuildCaches,
  positiveId,
  volumeName,
  type BuildCacheContainer,
  type BuildCacheVolume,
  type BuildDocker,
} from './buildCache';
import type { CleanupBackend, CleanupContext, CleanupResource, CleanupScope } from './types';

interface OwnedCache {
  volume: BuildCacheVolume;
  container?: BuildCacheContainer;
}

interface Snapshot {
  resource: CleanupResource;
  cache: OwnedCache;
}

async function cacheUsage(
  docker: BuildDocker,
  container: BuildCacheContainer,
  estimate: boolean,
): Promise<{ estimatedBytes?: number; protectedReason?: string }> {
  if (!container.running) {
    return {};
  }

  const du = (args: string[]) => docker(['exec', container.id, 'buildctl', 'du', ...args]);
  try {
    const active = (await du(['--filter', 'inuse', '--format', '{{len .}}'])).trim();

    if (!/^\d+$/.test(active)) {
      throw Error('unexpected-ci-cache-usage-record');
    }

    if (Number(active) > 0) {
      return { protectedReason: 'BuildKit reports cache records in use' };
    }
  } catch {
    return { protectedReason: 'BuildKit activity could not be verified' };
  }

  if (!estimate) {
    return {};
  }

  try {
    const sizes = (await du(['--format', '{{range .}}{{.Size}}{{"\\n"}}{{end}}'])).trim();
    const estimatedBytes = sizes.split('\n').reduce((sum, size) => {
      if (size && !/^-?\d+$/.test(size)) {
        throw Error('unexpected-ci-cache-usage-size');
      }

      return sum + Math.max(0, Number(size));
    }, 0);
    return { estimatedBytes: Number.isSafeInteger(estimatedBytes) ? estimatedBytes : undefined };
  } catch {
    // An unavailable estimate does not override the separate activity check.
    return {};
  }
}

@Injectable()
export class BuildCleanupBackend implements CleanupBackend {
  constructor(private readonly process: LifecycleProcess = new ManagedChildProcess()) {}

  async inventory(
    context: CleanupContext,
    scopes?: readonly CleanupScope[],
  ): Promise<CleanupResource[]> {
    if (scopes && !scopes.includes('build-cache')) {
      return [];
    }

    const docker = this.docker(context);
    const authority = cleanupAuthority(context.env);
    const filters = [
      `label=${buildCacheProjectLabel}=${context.projectId}`,
      `label=${buildCacheAuthorityLabel}=${authority}`,
    ];
    const volumes = await listBuildCaches(docker, 'volume', filters);
    const snapshots: CleanupResource[] = [];
    for (const name of volumes) {
      const volume = identifyVolume(
        await inspectBuildCache(docker, 'volume', name),
        authority,
        context.projectId,
      );

      if (volume) {
        snapshots.push((await this.snapshot(docker, authority, context, volume, true)).resource);
      }
    }

    return snapshots;
  }

  async remove(resource: CleanupResource, context: CleanupContext): Promise<void> {
    const authority = cleanupAuthority(context.env);

    if (
      resource.scope !== 'build-cache' ||
      resource.projectId !== context.projectId ||
      !positiveId(resource.jobId) ||
      resource.name !== builderName(authority, context.projectId, resource.jobId)
    ) {
      throw Error('ci-build-cache-scope-mismatch');
    }

    const docker = this.docker(context);
    const volume = identifyVolume(
      await inspectBuildCache(docker, 'volume', volumeName(resource.name)),
      authority,
      context.projectId,
    );

    if (!volume || volume.job !== resource.jobId) {
      throw Error('ci-build-cache-volume-owner-changed');
    }

    const { resource: fresh, cache } = await this.snapshot(
      docker,
      authority,
      context,
      volume,
      false,
    );

    if (fresh.id !== resource.id || fresh.name !== resource.name || fresh.protectedReason) {
      throw Error('ci-build-cache-identity-or-activity-changed');
    }

    if (cache.container) {
      const { id, running } = cache.container;

      if (running) {
        await docker(['container', 'stop', '--time', '10', id]);
      }

      await docker(['container', 'rm', id]);
    }

    const current = identifyVolume(
      await inspectBuildCache(docker, 'volume', cache.volume.name),
      authority,
      context.projectId,
    );

    if (
      !current ||
      current.owner !== cache.volume.owner ||
      current.createdAt !== cache.volume.createdAt
    ) {
      throw Error('ci-build-cache-volume-identity-changed');
    }

    await docker(['volume', 'rm', current.name]);
  }

  private docker(context: CleanupContext): BuildDocker {
    return buildDocker(this.process, {
      cwd: context.root,
      env: context.env,
      signal: context.signal,
    });
  }

  private async snapshot(
    docker: BuildDocker,
    authority: string,
    context: CleanupContext,
    volume: BuildCacheVolume,
    estimate: boolean,
  ): Promise<Snapshot> {
    const name = builderName(authority, context.projectId, volume.job);
    const ids = await listBuildCaches(docker, 'container', [`name=^/${name}$`]);
    const container =
      ids.length === 1
        ? identifyContainer(
            await inspectBuildCache(docker, 'container', ids[0]),
            authority,
            context.projectId,
          )
        : undefined;
    const exact = container?.owner === volume.owner && container.id === ids[0];
    const usage =
      ids.length && !exact
        ? { protectedReason: 'BuildKit container and state ownership differ' }
        : container
          ? await cacheUsage(docker, container, estimate)
          : {};

    context.signal?.throwIfAborted();

    return {
      cache: { volume, container },
      resource: {
        scope: 'build-cache',
        id: `${exact ? container.id : 'volume'}:${volume.owner}:${volume.createdAt}`,
        name,
        projectId: context.projectId,
        jobId: volume.job,
        createdAt: volume.createdAt,
        ...usage,
      },
    };
  }
}
