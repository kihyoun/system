import { Inject, Injectable } from '@nestjs/common';
import type {
  CleanupBackend,
  CleanupContext,
  CleanupJobState,
  CleanupResource,
  CleanupScope,
} from './types';
import { cleanupScopes } from './types';

export interface CleanupUsage {
  workspaceAvailableBytes?: number;
  volumeAvailableBytes?: number;
  snapshotAvailableBytes?: number;
}

export interface CleanupPorts {
  backends: Record<CleanupScope, CleanupBackend>;
  acquire(context: CleanupContext): Promise<() => Promise<void>>;
  currentJob(context: CleanupContext): Promise<boolean>;
  jobState(context: CleanupContext, job: string): Promise<CleanupJobState>;
  usage(context: CleanupContext, scopes: readonly CleanupScope[]): Promise<CleanupUsage>;
}

export const cleanupPorts = Symbol('cleanupPorts');

interface CleanupItem {
  scope: CleanupScope;
  id: string;
  name: string;
  action: 'retained' | 'would-remove' | 'removed' | 'unconfirmed';
  reason: string;
  estimatedBytes?: number;
}

export interface CleanupReport {
  format: 'system-cleanup-report-v1';
  projectId: string;
  phase: CleanupContext['phase'];
  dryRun: boolean;
  complete: boolean;
  items: CleanupItem[];
  estimatedBytes: number;
  unknownEstimates: number;
  availableBefore?: CleanupUsage;
  availableAfter?: CleanupUsage;
  observedFreeBytesChange?: CleanupUsage;
}

export class CleanupExecutionFailure extends Error {
  constructor(
    readonly report: CleanupReport,
    cause: unknown,
  ) {
    super('cleanup-removal-unconfirmed', { cause });
  }
}

function protectedReason(resource: CleanupResource, context: CleanupContext, ownPost: boolean) {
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

  const created = Date.parse(resource.createdAt || '');

  if (!Number.isFinite(created) || created > context.now) {
    return 'creation-time-unverified';
  }

  return context.now - created < context.retentionHours * 3600000 ? 'within-retention' : undefined;
}

function usageDelta(before: CleanupUsage, after: CleanupUsage) {
  const result: CleanupUsage = {};
  for (const key of Object.keys(before) as (keyof CleanupUsage)[]) {
    if (Number.isSafeInteger(before[key]) && Number.isSafeInteger(after[key])) {
      result[key] = after[key]! - before[key]!;
    }
  }
  return result;
}

@Injectable()
export class CleanupService {
  constructor(@Inject(cleanupPorts) private readonly ports: CleanupPorts) {}

  async execute(
    context: CleanupContext,
    scopes: readonly CleanupScope[],
    apply = false,
  ): Promise<CleanupReport> {
    if (
      !/^[1-9]\d*$/.test(context.projectId) ||
      !Number.isSafeInteger(context.retentionHours) ||
      context.retentionHours < 0 ||
      !Number.isFinite(context.now) ||
      !scopes.length ||
      scopes.some((scope) => !cleanupScopes.includes(scope))
    ) {
      throw Error('invalid-cleanup-selection');
    }

    const ownPost =
      context.phase === 'post' && !!context.jobId && (await this.ports.currentJob(context));

    if (context.phase === 'post' && !ownPost) {
      throw Error('cleanup-current-job-unverified');
    }

    const release = apply ? await this.ports.acquire(context) : undefined;
    let failure: unknown;
    try {
      return await this.processScopes(context, scopes, apply, ownPost);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        await release?.();
      } catch (error) {
        throw failure === undefined
          ? error
          : new AggregateError([failure, error], 'cleanup-and-lock-release-failed');
      }
    }
  }

  private async processScopes(
    context: CleanupContext,
    scopes: readonly CleanupScope[],
    apply: boolean,
    ownPost: boolean,
  ) {
    const report: CleanupReport = {
      format: 'system-cleanup-report-v1',
      projectId: context.projectId,
      phase: context.phase,
      dryRun: !apply,
      complete: true,
      items: [],
      estimatedBytes: 0,
      unknownEstimates: 0,
    };
    const terminal = new Set<string>();
    let removalFailure: unknown;
    // A container removed in the first pass can release volumes, images and networks.
    // Group later scopes by backend so a daemon-wide inventory is read once per pass.
    const batches: { backend: CleanupBackend; scopes: CleanupScope[] }[] = [];
    for (const scope of cleanupScopes.filter((scope) => scopes.includes(scope))) {
      const backend = this.ports.backends[scope];
      const existing = batches.find(
        (batch) => batch.backend === backend && !batch.scopes.includes('containers'),
      );

      if (existing) {
        existing.scopes.push(scope);
      } else {
        batches.push({ backend, scopes: [scope] });
      }
    }
    for (const batch of batches) {
      context.signal?.throwIfAborted();
      const resources = (await batch.backend.inventory(context, batch.scopes)).filter((row) =>
        batch.scopes.includes(row.scope),
      );
      const identities = new Set(resources.map((resource) => resource.scope + '/' + resource.id));

      if (identities.size !== resources.length) {
        throw Error('cleanup-inventory-duplicate-identity');
      }

      for (const resource of resources) {
        context.signal?.throwIfAborted();
        let reason = protectedReason(resource, context, ownPost);
        const ownDisposable =
          ownPost &&
          resource.jobId === context.jobId &&
          !['runner-cache', 'artifacts', 'registry'].includes(resource.scope);

        if (!reason && !ownDisposable && !terminal.has(resource.jobId!)) {
          const state = await this.ports.jobState(context, resource.jobId!);

          if (state === 'terminal') {
            terminal.add(resource.jobId!);
          } else {
            reason = state === 'active' ? 'active-job' : 'job-state-unverified';
          }
        }

        const item: CleanupItem = {
          id: resource.id,
          name: resource.name,
          scope: resource.scope,
          action: reason ? 'retained' : 'would-remove',
          reason: reason || 'verified-disposable-owner',
        };
        report.items.push(item);

        if (reason) {
          continue;
        }

        if (Number.isSafeInteger(resource.estimatedBytes) && resource.estimatedBytes! >= 0) {
          item.estimatedBytes = resource.estimatedBytes;
          report.estimatedBytes += resource.estimatedBytes!;
        } else {
          report.unknownEstimates++;
        }

        if (apply) {
          report.availableBefore ??= await this.ports.usage(context, scopes);
          try {
            await batch.backend.remove(resource, context);
            item.action = 'removed';
          } catch (error) {
            item.action = 'unconfirmed';
            item.reason = 'removal-failed-or-identity-changed';
            report.complete = false;
            removalFailure = error;
            break;
          }
        }
      }

      if (!report.complete) {
        break;
      }
    }

    if (report.availableBefore) {
      try {
        report.availableAfter = await this.ports.usage(context, scopes);
        report.observedFreeBytesChange = usageDelta(report.availableBefore, report.availableAfter);
      } catch (error) {
        if (report.complete) {
          throw error;
        }

        removalFailure = new AggregateError(
          [removalFailure, error],
          'cleanup-removal-and-measurement-failed',
        );
      }
    }

    if (!report.complete) {
      throw new CleanupExecutionFailure(report, removalFailure);
    }

    return report;
  }
}
