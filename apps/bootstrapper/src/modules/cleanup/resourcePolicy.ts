import type { CleanupContext, CleanupResource } from './types';

export function protectedReason(
  resource: CleanupResource,
  context: CleanupContext,
  ownPost: boolean,
) {
  if (resource.protectedReason || resource.projectId !== context.projectId) {
    return resource.protectedReason || 'other-project';
  }

  if (!resource.jobId || !/^[1-9]\d*$/.test(resource.jobId)) {
    return 'job-ownership-unverified';
  }

  if (context.jobId === resource.jobId && !ownPost) {
    return 'current-job';
  }

  if (
    context.jobId === resource.jobId &&
    ownPost &&
    !['runner-cache', 'artifacts', 'registry'].includes(resource.scope)
  ) {
    return undefined;
  }

  return retentionReason(resource.createdAt, context);
}

export function retentionReason(
  createdAt: string | undefined,
  context: Pick<CleanupContext, 'now' | 'retentionHours'>,
) {
  const created = Date.parse(createdAt || '');

  if (!Number.isFinite(created) || created > context.now) {
    return 'creation-time-unverified';
  }

  return context.now - created < context.retentionHours * 3600000 ? 'within-retention' : undefined;
}
