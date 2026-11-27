import type { LifecycleProcess } from '../../common/runtime/managedChild';
import { cleanupAuthority } from './authority';
import {
  candidateNetworkProtection,
  candidateOwner,
  candidateVolumeId,
  candidateVolumeProtection,
  protectionForContainer,
} from './dockerCandidate';
import { DockerInspection, type DockerImage, type DockerSnapshot } from './dockerInspection';
import {
  candidateName,
  cleanupAuthorityLabel,
  decimalId,
  hasProtectedLabel,
  jobDockerName,
  legacyRunnerCacheName,
  provesJobOwner,
  testProjectLabel,
} from './dockerOwnership';
import {
  runnerCacheGeneration,
  runnerCacheProject,
  type RunnerCacheEligibility,
} from './dockerRunnerCache';
import type { CleanupBackend, CleanupContext, CleanupResource, CleanupScope } from './types';

const dockerScopes: CleanupScope[] = [
  'containers',
  'images',
  'networks',
  'volumes',
  'runner-cache',
];
const unverifiedOwner = 'docker-ownership-unverified';
const protectedLabels = 'docker-protected-labels';

function imageReferenceProtection(item: DockerImage): string | undefined {
  if (hasProtectedLabel(item.labels)) {
    return protectedLabels;
  }

  // The containerd image store also derives a digest from each stored tag.
  // An independently stored digest appears as another stored reference.
  const repository = item.tags[0]?.split(':')[0];
  const ownDigest = repository && repository + '@' + item.id;

  if (item.tags.length !== 1 || item.digests.some((digest) => digest !== ownDigest)) {
    return 'docker-image-has-other-references';
  }

  return undefined;
}

function identityMatches(first: CleanupResource, second: CleanupResource): boolean {
  return (
    first.scope === second.scope &&
    first.id === second.id &&
    first.name === second.name &&
    first.projectId === second.projectId &&
    first.jobId === second.jobId &&
    first.createdAt === second.createdAt
  );
}

type OwnedTarget = Pick<CleanupResource, 'scope' | 'name'>;

export class DockerCleanupBackend implements CleanupBackend {
  private readonly docker: DockerInspection;

  constructor(
    process: LifecycleProcess,
    private readonly runnerEligible?: RunnerCacheEligibility,
  ) {
    this.docker = new DockerInspection(process);
  }

  async inventory(
    context: CleanupContext,
    scopes: readonly CleanupScope[] = dockerScopes,
  ): Promise<CleanupResource[]> {
    const authority = cleanupAuthority(context.env);
    const snapshot = await this.docker.snapshot(context, scopes);
    const resources: CleanupResource[] = [];

    if (scopes.includes('containers')) {
      resources.push(...this.containers(context, authority, snapshot));
    }

    if (scopes.includes('images')) {
      resources.push(...this.images(context, authority, snapshot));
    }

    if (scopes.includes('networks')) {
      resources.push(...this.networks(context, authority, snapshot));
    }

    if (scopes.includes('volumes')) {
      resources.push(...this.volumes(context, authority, snapshot));
    }

    if (scopes.includes('runner-cache')) {
      resources.push(...(await this.runnerCaches(context, snapshot)));
    }

    return resources;
  }

  private containers(
    context: CleanupContext,
    authority: string,
    snapshot: DockerSnapshot,
  ): CleanupResource[] {
    return snapshot.containers.flatMap((item): CleanupResource[] => {
      const known = jobDockerName('container', item.name);
      const candidate = candidateOwner(item, authority);

      if (
        (known?.projectId ?? item.labels[testProjectLabel]) !== context.projectId ||
        (!known && !candidateName.test(item.name))
      ) {
        return [];
      }

      const ownsJobObject =
        known !== undefined &&
        item.labels[cleanupAuthorityLabel] === authority &&
        provesJobOwner(known, item.labels);
      return [
        {
          scope: 'containers',
          id: item.id,
          name: item.name,
          projectId: context.projectId,
          jobId: known?.jobId ?? candidate?.jobId,
          createdAt: item.createdAt,
          protectedReason:
            candidate || ownsJobObject
              ? protectionForContainer(item, snapshot, authority, candidate)
              : unverifiedOwner,
        },
      ];
    });
  }

  private images(
    context: CleanupContext,
    authority: string,
    snapshot: DockerSnapshot,
  ): CleanupResource[] {
    return snapshot.images.flatMap((item: DockerImage): CleanupResource[] => {
      const name = item.tags.find(
        (tag) => jobDockerName('image', tag)?.projectId === context.projectId,
      );
      const known = name && jobDockerName('image', name);

      if (!name || !known) {
        return [];
      }

      const protectedReason =
        !provesJobOwner(known, item.labels) || item.labels[cleanupAuthorityLabel] !== authority
          ? unverifiedOwner
          : this.imageProtection(item, snapshot);
      return [
        {
          scope: 'images',
          id: item.id,
          name,
          projectId: context.projectId,
          jobId: known.jobId,
          createdAt: item.createdAt,
          estimatedBytes: item.size,
          protectedReason,
        },
      ];
    });
  }

  private imageProtection(item: DockerImage, snapshot: DockerSnapshot): string | undefined {
    const protection = imageReferenceProtection(item);

    if (protection) {
      return protection;
    }

    const aliases = new Set([
      item.id,
      ...item.tags,
      ...item.digests,
      ...item.tags.map((tag) => 'docker.io/library/' + tag),
    ]);

    if (
      snapshot.containers.some(
        (container) =>
          container.image === item.id || container.imageReferences.some((ref) => aliases.has(ref)),
      )
    ) {
      return 'docker-image-in-use';
    }

    return undefined;
  }

  private networks(
    context: CleanupContext,
    authority: string,
    snapshot: DockerSnapshot,
  ): CleanupResource[] {
    return snapshot.networks.flatMap((item): CleanupResource[] => {
      if (item.labels[testProjectLabel] !== context.projectId) {
        return [];
      }

      const owner = candidateOwner(item, authority);
      return [
        {
          scope: 'networks',
          id: item.id,
          name: item.name,
          projectId: context.projectId,
          jobId: owner?.jobId,
          createdAt: item.createdAt,
          protectedReason:
            !owner || !['platform-daemon', 'platform-acme-authority'].includes(owner.role)
              ? unverifiedOwner
              : hasProtectedLabel(item.labels)
                ? protectedLabels
                : candidateNetworkProtection(item, snapshot),
        },
      ];
    });
  }

  private volumes(
    context: CleanupContext,
    authority: string,
    snapshot: DockerSnapshot,
  ): CleanupResource[] {
    return snapshot.volumes.flatMap((item): CleanupResource[] => {
      if (!candidateName.test(item.name) || item.labels[testProjectLabel] !== context.projectId) {
        return [];
      }

      const owner = candidateOwner(item, authority);
      return [
        {
          scope: 'volumes',
          id: candidateVolumeId(item),
          name: item.name,
          projectId: context.projectId,
          jobId: owner?.jobId,
          createdAt: item.createdAt,
          protectedReason:
            !owner ||
            !['platform-daemon', 'platform-seed-fixture', 'platform-acme-authority'].includes(
              owner.role,
            )
              ? unverifiedOwner
              : hasProtectedLabel(item.labels)
                ? protectedLabels
                : candidateVolumeProtection(item, snapshot),
        },
      ];
    });
  }

  private async runnerCaches(
    context: CleanupContext,
    snapshot: DockerSnapshot,
  ): Promise<CleanupResource[]> {
    const result: CleanupResource[] = [];

    for (const item of snapshot.volumes) {
      const legacy = legacyRunnerCacheName.exec(item.name);

      if (runnerCacheProject(item) !== context.projectId && legacy?.[1] !== context.projectId) {
        continue;
      }

      const generation = runnerCacheGeneration(item, context);
      const extraLabels = { ...item.labels };
      delete extraLabels['com.gitlab.gitlab-runner.protected'];

      let protection = legacy
        ? 'docker-runner-cache-legacy'
        : candidateVolumeProtection(item, snapshot);

      if (!protection && hasProtectedLabel(extraLabels)) {
        protection = protectedLabels;
      }

      if (!protection && (!generation || !(await this.runnerEligible?.(generation, context)))) {
        protection = 'docker-runner-generation-not-verified-idle';
      }

      result.push({
        scope: 'runner-cache',
        id: candidateVolumeId(item),
        name: legacy ? 'legacy-runner-cache' : item.name,
        projectId: context.projectId,
        jobId: generation?.creatorJobId,
        createdAt: item.createdAt,
        protectedReason: protection,
      });
    }

    return result;
  }

  async remove(resource: CleanupResource, context: CleanupContext): Promise<void> {
    if (
      !dockerScopes.includes(resource.scope) ||
      resource.projectId !== context.projectId ||
      resource.protectedReason
    ) {
      throw Error('docker-cleanup-resource-ineligible');
    }

    const authority = cleanupAuthority(context.env);

    // Get GitLab runner evidence before the mutation-boundary daemon inspection.
    // Re-read the exact binding and generation after the external request as well.
    if (resource.scope === 'runner-cache') {
      await this.revalidate(resource, context);
      const fresh = await this.docker.snapshot(context, ['runner-cache']);
      const item = fresh.volumes.find((entry) => entry.name === resource.name);
      const labels = { ...item?.labels };
      delete labels['com.gitlab.gitlab-runner.protected'];

      if (
        !item ||
        candidateVolumeId(item) !== resource.id ||
        !runnerCacheGeneration(item, context) ||
        hasProtectedLabel(labels) ||
        candidateVolumeProtection(item, fresh)
      ) {
        throw Error('docker-cleanup-resource-changed');
      }
    } else if (resource.scope === 'containers') {
      const fresh = await this.docker.snapshot(context, ['containers']);
      const owned = this.containers(context, authority, fresh).find((item) =>
        identityMatches(resource, item),
      );

      if (!owned || owned.protectedReason) {
        throw Error('docker-cleanup-resource-changed');
      }

      if (fresh.containers.find((item) => item.id === resource.id)?.running) {
        // No forced signal on expiry. An uncertain graceful stop retains the object.
        await this.docker.run(
          ['container', 'stop', '--signal', 'SIGTERM', '--timeout', '-1', resource.id],
          context,
        );
        const stopped = await this.docker.snapshot(context, ['containers']);
        const stillOwned = this.containers(context, authority, stopped).find((item) =>
          identityMatches(resource, item),
        );

        if (
          !stillOwned ||
          stillOwned.protectedReason ||
          stopped.containers.find((item) => item.id === resource.id)?.running !== false
        ) {
          throw Error('docker-cleanup-resource-changed');
        }
      }
    } else {
      await this.revalidate(resource, context);
    }

    if (resource.scope === 'images') {
      // Read aliases last. The immutable selector and Docker's non-forced
      // reference checks remain required across the remaining API boundary.
      const image = await this.docker.inspectImage(resource.id, context);
      const owner = jobDockerName('image', resource.name);

      if (
        !owner ||
        !image.tags.includes(resource.name) ||
        image.createdAt !== resource.createdAt ||
        !provesJobOwner(owner, image.labels) ||
        image.labels[cleanupAuthorityLabel] !== authority ||
        imageReferenceProtection(image)
      ) {
        throw Error('docker-cleanup-resource-changed');
      }
    }

    if (resource.scope === 'volumes' || resource.scope === 'runner-cache') {
      const volume = await this.docker.inspectVolume(resource.name, context);

      if (candidateVolumeId(volume) !== resource.id || volume.hasOptions) {
        throw Error('docker-cleanup-resource-changed');
      }
    }

    const commands: Partial<Record<CleanupScope, string[]>> = {
      containers: ['container', 'rm', resource.id],
      images: ['image', 'rm', '--no-prune', resource.id],
      volumes: ['volume', 'rm', resource.name],
      networks: ['network', 'rm', resource.id],
      'runner-cache': ['volume', 'rm', resource.name],
    };
    const command = commands[resource.scope];

    if (!command) {
      throw Error('docker-cleanup-resource-ineligible');
    }

    await this.docker.run(command, context);
  }

  private async revalidate(resource: CleanupResource, context: CleanupContext): Promise<void> {
    const fresh = (await this.inventory(context, [resource.scope])).find((item) =>
      identityMatches(resource, item),
    );

    if (!fresh || fresh.protectedReason) {
      throw Error('docker-cleanup-resource-changed');
    }
  }

  async removeCurrentJobResources(
    root: string,
    env: NodeJS.ProcessEnv,
    targets: readonly OwnedTarget[],
  ): Promise<void> {
    const projectId = env.CI_PROJECT_ID ?? '';
    const jobId = env.CI_JOB_ID ?? '';

    if (!decimalId.test(projectId) || !decimalId.test(jobId)) {
      throw Error('docker-cleanup-current-job-unverified');
    }

    const context: CleanupContext = {
      root,
      env,
      projectId,
      jobId,
      phase: 'post',
      now: Date.now(),
      retentionHours: 0,
    };
    let failure: unknown;

    for (const target of targets) {
      try {
        const planned = (await this.inventory(context, [target.scope])).find(
          (item) => item.name === target.name,
        );

        if (planned) {
          if (
            planned.jobId !== jobId ||
            (planned.protectedReason !== undefined &&
              planned.protectedReason !== 'docker-image-has-other-references')
          ) {
            throw Error('docker-cleanup-current-job-unverified');
          }

          if (!planned.protectedReason) {
            await this.remove(planned, context);
          }
        }
      } catch (error) {
        failure ??= error;
      }
    }

    if (failure) {
      throw failure;
    }
  }
}
