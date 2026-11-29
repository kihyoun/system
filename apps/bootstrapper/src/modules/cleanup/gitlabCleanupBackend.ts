import { Injectable } from '@nestjs/common';
import { parseProof } from '../release/evidence';
import { publicationHash, requirePublication as requireValue } from '../release/githubTransport';
import { imageId, positive, readSourceIdentity, record, revision } from '../release/sourceIdentity';
import {
  GitlabCleanupClient,
  GitlabCleanupReadError,
  gitlabId,
  type ReadbackClient,
} from './gitlabCleanupClient';
import { ReleaseRetentionAuthority, type ReleaseRetention } from './releaseRetention';
import type { CleanupContext, CleanupResource } from './types';

type Row = Record<string, unknown>;
type RemoteScope = 'artifacts' | 'registry';
type JobState = 'active' | 'terminal' | 'unknown';
type ScopeStatus = {
  scope: RemoteScope;
  state: 'available' | 'read-only' | 'disabled' | 'unknown';
  reason?: string;
};

const remoteScopes: RemoteScope[] = ['artifacts', 'registry'];
const terminal = new Set(['success', 'failed', 'canceled', 'skipped']);
const active = new Set([
  'created',
  'pending',
  'preparing',
  'running',
  'canceling',
  'scheduled',
  'manual',
  'waiting_for_callback',
  'waiting_for_resource',
]);
const artifactJobs = new Set([
  'check:documentation',
  'prepare:wizard-source',
  'test:npm-package',
  'test:codeql',
  'test:candidate-image',
  'test:wizard-browser',
  'test:platform-candidate',
  'deploy:dockerhub',
  'deploy:github',
  'deploy:github-release',
]);
const componentJobs =
  /^test:isolated:\s*\[(?:gitlab|sync|gitlab-runner|bootstrapper|nginx|wizard|shared|performance)\]$/;
const registryTag = /^pipeline-([1-9][0-9]*)-job-([1-9][0-9]*)$/;
const successorArtifacts = '/artifacts/test-results/successor/';
const evidencePath = 'test-results/successor/candidate-results.json';

function state(status: unknown): JobState {
  if (typeof status !== 'string') {
    return 'unknown';
  }

  if (terminal.has(status)) {
    return 'terminal';
  }

  return active.has(status) ? 'active' : 'unknown';
}

function date(value: unknown): string | undefined {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function expired(dateValue: string | undefined, context: CleanupContext): boolean {
  return (
    dateValue !== undefined &&
    Date.parse(dateValue) <= context.now - context.retentionHours * 3600000
  );
}

function exactJob(job: Row, context: CleanupContext, id?: string): Row {
  const pipeline = record(job.pipeline);
  requireValue(
    positive(job.id) &&
      (id === undefined || job.id === Number(id)) &&
      positive(pipeline.id) &&
      pipeline.project_id === Number(context.projectId) &&
      revision(pipeline.sha) &&
      record(job.commit).id === pipeline.sha,
    'cleanup-gitlab-job-identity-mismatch',
  );
  return pipeline;
}

function artifactIdentity(job: Row, context: CleanupContext) {
  if (!Array.isArray(job.artifacts)) {
    return;
  }

  const descriptors = job.artifacts
    .map(record)
    .filter((item) => item.file_type !== 'trace')
    .map((item) => {
      const values = [item.file_type, item.filename, item.size];
      return { values, key: JSON.stringify(values) };
    });

  if (descriptors.length === 0) {
    return;
  }

  const pipeline = exactJob(job, context);
  // The job list and job detail endpoints need not return the same order.
  descriptors.sort((left, right) => {
    if (left.key === right.key) {
      return 0;
    }

    return left.key < right.key ? -1 : 1;
  });
  const values = descriptors.map((descriptor) => descriptor.values);
  const keys = new Set(values.map(([type, filename]) => JSON.stringify([type, filename])));
  const archive = record(job.artifacts_file ?? {});
  const fingerprint = publicationHash(
    JSON.stringify([
      job.id,
      job.name,
      pipeline.id,
      pipeline.sha,
      archive.filename,
      archive.size,
      job.finished_at,
      job.artifacts_expire_at,
      values,
    ]),
  );
  return {
    id: String(job.id) + ':' + fingerprint,
    pipeline,
    archiveFilename: archive.filename,
    sizes: values.map((descriptor) => descriptor[2]),
    duplicate: keys.size !== values.length,
  };
}

interface Repository {
  id: number;
  name: string;
  path: string;
  location: string;
}

interface Snapshot {
  client: GitlabCleanupClient;
  project: Row;
  retention?: ReleaseRetention;
  pipelines: Map<number, Promise<string | undefined>>;
  repositories?: Promise<Repository[]>;
}

interface ResourceAction {
  resource: CleanupResource;
  route: string;
  status: number;
  repository?: Repository;
}

@Injectable()
export class GitlabCleanupBackend {
  private readonly scopeStatuses = new WeakMap<CleanupContext, ScopeStatus[]>();

  // Properties keep the injection surface empty. Test clients can override these
  // two ports without changing the deployment's Nest provider setup.
  protected request: typeof fetch = (...args) => fetch(...args);
  protected authority = new ReleaseRetentionAuthority((...args) => this.request(...args));

  scopeStatus(context: CleanupContext): ScopeStatus[] {
    return (
      this.scopeStatuses.get(context) ??
      remoteScopes.map((scope) => ({
        scope,
        state: 'disabled',
        reason: 'gitlab-scope-not-inspected',
      }))
    );
  }

  completeRemoteInventory(context: CleanupContext): boolean {
    const statuses = this.scopeStatus(context);
    return remoteScopes.every((scope) =>
      statuses.some((status) => status.scope === scope && status.state === 'available'),
    );
  }

  async readProject(context: CleanupContext, route: string): Promise<unknown> {
    const client = this.connect(context);
    const job = /^\/jobs\/([1-9][0-9]*)$/.exec(route);

    if (job && gitlabId(job[1])) {
      return this.readJob(client, context, job[1]);
    }

    requireValue(route === '/runners?per_page=100', 'cleanup-gitlab-read-route-invalid');
    await client.project();
    return client.get(route);
  }

  async readRunner(context: CleanupContext, creatorJobId: string, route: string): Promise<unknown> {
    requireValue(gitlabId(creatorJobId), 'cleanup-gitlab-job-id-invalid');
    const client = this.connect(context);
    const job = await this.readJob(client, context, creatorJobId);
    const runner = record(job.runner);
    const routeRunner = /^\/runners\/([1-9][0-9]*)(?:\/|$)/.exec(route);
    requireValue(
      positive(runner.id) &&
        routeRunner?.[1] === String(runner.id) &&
        state(job.status) === 'terminal',
      'cleanup-runner-creator-identity-mismatch',
    );
    return client.runner(route);
  }

  async currentJob(context: CleanupContext): Promise<boolean> {
    try {
      if (context.env.CI_JOB_ID !== context.jobId || !gitlabId(context.jobId)) {
        return false;
      }

      const client = GitlabCleanupClient.connect(context, this.request, true);
      requireValue(client, 'cleanup-ci-job-token-required');
      const job = await client.currentJob();
      const pipeline = exactJob(job, context, context.jobId);
      return (
        pipeline.id === Number(context.env.CI_PIPELINE_ID) &&
        pipeline.sha === context.env.CI_COMMIT_SHA &&
        ['running', 'canceling'].includes(String(job.status))
      );
    } catch {
      return false;
    }
  }

  async jobState(context: CleanupContext, id: string): Promise<JobState> {
    try {
      requireValue(gitlabId(id), 'cleanup-gitlab-job-id-invalid');
      const job = await this.readJob(this.connect(context), context, id);
      return state(job.status);
    } catch {
      return 'unknown';
    }
  }

  async inventory(
    context: CleanupContext,
    scopes: readonly string[] = remoteScopes,
  ): Promise<CleanupResource[]> {
    const selected = remoteScopes.filter((scope) => scopes.includes(scope));

    if (selected.length === 0) {
      return [];
    }

    let client: GitlabCleanupClient | undefined;
    let snapshot: Snapshot;
    try {
      client = GitlabCleanupClient.connect(context, this.request);

      if (!client) {
        this.setStatus(context, selected, 'disabled', 'gitlab-credentials-unavailable');
        return [];
      }

      snapshot = await this.snapshot(client, context, false);
    } catch {
      this.setStatus(context, selected, 'unknown', 'gitlab-project-unverified');
      return [];
    }

    const inventories = await Promise.all(
      selected.map(async (scope) => {
        try {
          const actions =
            scope === 'artifacts'
              ? await this.artifacts(snapshot, context)
              : await this.registry(snapshot, context);
          const retention = snapshot.retention;
          const status = !retention
            ? 'unknown'
            : client.writable &&
                retention.externalDependenciesReviewed &&
                retention.nextMatchesDefault
              ? 'available'
              : 'read-only';
          const reason = !retention
            ? 'release-dependencies-unverified'
            : !client.writable
              ? 'gitlab-read-only'
              : !retention.externalDependenciesReviewed
                ? 'retained-recovery-dependencies-unreviewed'
                : !retention.nextMatchesDefault
                  ? 'next-default-checkout-mismatch'
                  : undefined;
          this.setStatus(context, [scope], status, reason);
          return actions.map(({ resource }) => ({
            ...resource,
            protectedReason: resource.protectedReason ?? reason,
          }));
        } catch {
          this.setStatus(context, [scope], 'unknown', 'gitlab-scope-inventory-unverified');
          return [];
        }
      }),
    );
    const resources = inventories.flat();

    if (context.requireCompleteRemote && !this.completeRemoteInventory(context)) {
      return resources.map((resource) => ({
        ...resource,
        protectedReason: resource.protectedReason ?? 'cleanup-remote-scope-unverified',
      }));
    }

    return resources;
  }

  async remove(resource: CleanupResource, context: CleanupContext): Promise<void> {
    requireValue(
      resource.projectId === context.projectId &&
        gitlabId(resource.jobId) &&
        !resource.protectedReason &&
        (resource.scope === 'artifacts' || resource.scope === 'registry'),
      'cleanup-gitlab-resource-not-owned',
    );
    const client = this.connect(context);
    const snapshot = await this.snapshot(client, context, true);
    let action: ResourceAction | undefined;

    if (resource.scope === 'artifacts') {
      const job = await this.readJob(client, context, resource.jobId);
      action = await this.artifact(snapshot, context, job);
    } else {
      const [repositoryId, tag] = resource.id.split(':');
      const repositories = await this.repositories(snapshot, context);
      const repository = repositories.find((item) => String(item.id) === repositoryId);

      if (repository && registryTag.test(tag ?? '')) {
        action = await this.registryTag(snapshot, context, repository, tag);
      }
    }

    requireValue(
      action &&
        action.resource.id === resource.id &&
        action.resource.name === resource.name &&
        action.resource.jobId === resource.jobId &&
        !action.resource.protectedReason &&
        expired(action.resource.createdAt, context),
      'cleanup-gitlab-resource-changed-or-retained',
    );
    // Re-read the owning job and pipeline after the retention and digest checks.
    // Job attempts and their per-attempt tags are never reused by the producers.
    const job = await this.readJob(client, context, resource.jobId);
    const jobPipeline = exactJob(job, context, resource.jobId);
    const pipeline = record(await client.get('/pipelines/' + jobPipeline.id));
    requireValue(
      state(job.status) === 'terminal' &&
        state(jobPipeline.status) === 'terminal' &&
        state(pipeline.status) === 'terminal' &&
        pipeline.id === jobPipeline.id &&
        pipeline.project_id === Number(context.projectId) &&
        pipeline.sha === jobPipeline.sha,
      'cleanup-gitlab-concurrent-dependency',
    );

    if (resource.scope === 'registry') {
      const tag = record(await client.get(action.route));
      requireValue(
        imageId(tag.digest) &&
          action.resource.id.endsWith(':' + tag.digest) &&
          tag.location === action.resource.name,
        'cleanup-registry-tag-changed-during-revalidation',
      );
    } else {
      const current = artifactIdentity(job, context);
      requireValue(
        current && !current.duplicate && current.id === resource.id,
        'cleanup-gitlab-resource-changed-or-retained',
      );
    }

    context.signal?.throwIfAborted();
    try {
      await client.remove(action.route, action.status);
    } catch {
      // A lost or erroneous response may follow an applied deletion. The exact
      // same readback below decides the outcome, and we never resend DELETE here.
    }

    await this.verifyRemoved(action, client.reconciliation(), context, job);
  }

  private async verifyRemoved(
    action: ResourceAction,
    client: ReadbackClient,
    context: CleanupContext,
    originalJob: Row,
  ): Promise<void> {
    try {
      if (action.repository) {
        try {
          await client.get(action.route);
          throw Error('cleanup-gitlab-registry-tag-still-present');
        } catch (error) {
          if (!(error instanceof GitlabCleanupReadError) || error.status !== 404) {
            throw error;
          }
        }

        // A missing, moved or no-longer-visible repository can also produce a 404.
        const project = await client.project();
        const repositories = await this.readRepositories(client, project, context);
        const expected = action.repository;
        requireValue(
          repositories.some(
            (row) =>
              row.id === expected.id &&
              row.name === expected.name &&
              row.path === expected.path &&
              row.location === expected.location,
          ),
          'cleanup-gitlab-registry-owner-unverified',
        );
        return;
      }

      const current = await this.readJob(client, context, String(originalJob.id));
      const before = exactJob(originalJob, context);
      const after = exactJob(current, context);
      requireValue(
        current.name === originalJob.name &&
          state(current.status) === 'terminal' &&
          current.erased_at === originalJob.erased_at &&
          after.id === before.id &&
          after.sha === before.sha &&
          after.ref === before.ref &&
          Object.keys(record(current.artifacts_file ?? {})).length === 0 &&
          Array.isArray(current.artifacts) &&
          current.artifacts.every((artifact) => record(artifact).file_type === 'trace'),
        'cleanup-gitlab-artifacts-still-present-or-owner-unverified',
      );
    } catch {
      throw Error('cleanup-gitlab-delete-outcome-unverified');
    }
  }

  private connect(context: CleanupContext): GitlabCleanupClient {
    const client = GitlabCleanupClient.connect(context, this.request);
    requireValue(client, 'cleanup-gitlab-unavailable');
    return client;
  }

  private async readJob(
    client: Pick<ReadbackClient, 'get' | 'pages' | 'writable'>,
    context: CleanupContext,
    id: string,
  ): Promise<Row> {
    let job: Row;
    try {
      job = record(await client.get('/jobs/' + id));
    } catch (error) {
      // Some GitLab distributions expose only the project list to a fine-grained
      // CI job token. The descending list is bounded; missing evidence is unknown.
      if (
        client.writable ||
        !(error instanceof GitlabCleanupReadError) ||
        ![401, 403, 404].includes(error.status ?? 0)
      ) {
        throw error;
      }

      const jobs = await client.pages(
        '/jobs?pagination=keyset&order_by=id&sort=desc',
        3,
        (row) => row.id === Number(id),
      );
      const candidates = jobs.filter((row) => row.id === Number(id));
      requireValue(candidates.length === 1, 'cleanup-gitlab-job-not-confirmed');
      job = candidates[0];
    }
    exactJob(job, context, id);
    return job;
  }

  private setStatus(
    context: CleanupContext,
    scopes: RemoteScope[],
    stateValue: ScopeStatus['state'],
    reason?: string,
  ): void {
    const statuses = new Map(this.scopeStatus(context).map((value) => [value.scope, value]));
    for (const scope of scopes) {
      statuses.set(scope, { scope, state: stateValue, reason });
    }
    this.scopeStatuses.set(context, [...statuses.values()]);
  }

  private async snapshot(
    client: GitlabCleanupClient,
    context: CleanupContext,
    writing: boolean,
  ): Promise<Snapshot> {
    const project = await client.project();
    try {
      if (client.writable) {
        await client.verifyMaintenance(project);
      }

      const retention = await this.authority.resolve(context, client, project);
      requireValue(
        !writing ||
          (client.writable &&
            retention.externalDependenciesReviewed &&
            retention.nextMatchesDefault),
        'cleanup-gitlab-write-authorization-unverified',
      );
      return { client, project, retention, pipelines: new Map() };
    } catch (error) {
      if (writing) {
        throw error;
      }

      return { client, project, pipelines: new Map() };
    }
  }

  private async artifacts(snapshot: Snapshot, context: CleanupContext): Promise<ResourceAction[]> {
    const { client } = snapshot;
    const jobs = await client.pages('/jobs?pagination=keyset&order_by=id&sort=desc');
    const actions: ResourceAction[] = [];
    for (const job of jobs) {
      const action = await this.artifact(snapshot, context, job);

      if (action) {
        actions.push(action);
      }
    }
    return actions;
  }

  private async artifact(
    snapshot: Snapshot,
    context: CleanupContext,
    job: Row,
  ): Promise<ResourceAction | undefined> {
    const name = job.name;

    if (
      typeof name !== 'string' ||
      (!artifactJobs.has(name) && !componentJobs.test(name)) ||
      !positive(job.id)
    ) {
      return;
    }

    const identity = artifactIdentity(job, context);

    if (!identity) {
      return;
    }

    const { pipeline } = identity;
    const createdAt = date(job.finished_at);
    const managed = 'system-operational-' + job.id + '.zip';
    let protectedReason = this.protection(snapshot, context, job, pipeline, createdAt);

    if (!protectedReason && identity.duplicate) {
      protectedReason = 'gitlab-artifact-descriptors-duplicate';
    }

    if (
      !protectedReason &&
      job.artifacts_expire_at == null &&
      identity.archiveFilename !== managed
    ) {
      protectedReason = 'gitlab-artifacts-kept';
    }

    if (!protectedReason) {
      protectedReason = await this.pipelineProtection(snapshot, context, pipeline);
    }

    if (!protectedReason && name === 'test:platform-candidate') {
      protectedReason = await this.candidateArtifactProtection(snapshot, context, job, pipeline);
    }

    const sizes = identity.sizes;
    const estimatedBytes = sizes.every((size) => Number.isSafeInteger(size) && Number(size) >= 0)
      ? sizes.reduce<number>((total, size) => total + Number(size), 0)
      : undefined;
    return {
      resource: {
        scope: 'artifacts',
        projectId: context.projectId,
        jobId: String(job.id),
        id: identity.id,
        name,
        createdAt,
        estimatedBytes,
        protectedReason,
      },
      route: '/jobs/' + job.id + '/artifacts',
      status: 204,
    };
  }

  private protection(
    snapshot: Snapshot,
    context: CleanupContext,
    job: Row,
    pipeline: Row,
    createdAt: string | undefined,
  ): string | undefined {
    const retention = snapshot.retention;

    if (!retention) {
      return 'release-dependencies-unverified';
    }

    if ([job.status, pipeline.status].some((status) => state(status) !== 'terminal')) {
      return 'gitlab-job-or-pipeline-active-or-unknown';
    }

    if (
      String(job.id) === context.jobId ||
      retention.revisions.has(String(pipeline.sha)) ||
      retention.pipelineIds.has(Number(pipeline.id)) ||
      retention.jobIds.has(Number(job.id)) ||
      job.tag !== false
    ) {
      return 'retained-release-or-protected-ref';
    }

    if (!expired(createdAt, context)) {
      return ['failed', 'canceled'].includes(String(job.status))
        ? 'gitlab-diagnostic-retention'
        : 'gitlab-retention-window';
    }

    return undefined;
  }

  private async pipelineProtection(
    snapshot: Snapshot,
    context: CleanupContext,
    owner: Row,
  ): Promise<string | undefined> {
    const id = Number(owner.id);
    let pending = snapshot.pipelines.get(id);

    if (!pending) {
      pending = this.readPipelineProtection(snapshot, context, owner);
      snapshot.pipelines.set(id, pending);
    }

    return pending;
  }

  private async readPipelineProtection(
    snapshot: Snapshot,
    context: CleanupContext,
    owner: Row,
  ): Promise<string | undefined> {
    const { client, project } = snapshot;
    const pipeline = record(await client.get('/pipelines/' + owner.id));

    if (
      pipeline.id !== owner.id ||
      pipeline.project_id !== Number(context.projectId) ||
      pipeline.sha !== owner.sha ||
      pipeline.ref !== owner.ref ||
      pipeline.tag !== false ||
      state(pipeline.status) !== 'terminal' ||
      !['merge_request_event', 'push'].includes(String(pipeline.source))
    ) {
      return 'gitlab-pipeline-active-or-unverified';
    }

    const jobs = await client.pages('/pipelines/' + pipeline.id + '/jobs?include_retried=false');

    if (
      jobs.some(
        (job) =>
          state(job.status) !== 'terminal' &&
          !(
            job.status === 'manual' &&
            job.allow_failure === true &&
            ['deploy:wizard-beta', 'stop:wizard-beta'].includes(String(job.name))
          ),
      )
    ) {
      return 'gitlab-pipeline-jobs-active-or-unknown';
    }

    if (pipeline.source === 'push') {
      const branch = await this.branch(client, String(pipeline.ref));

      if (branch && (branch.protected !== false || record(branch.commit).id === pipeline.sha)) {
        // The old default branch attempt has a separately verified publication gate.
        if (pipeline.ref !== project.default_branch || record(branch.commit).id === pipeline.sha) {
          return 'retained-release-or-protected-ref';
        }
      }

      if (pipeline.ref === project.default_branch) {
        const publishers = jobs.filter((job) =>
          ['deploy:dockerhub', 'deploy:github', 'deploy:github-release', 'deploy:npm'].includes(
            String(job.name),
          ),
        );
        const mandatory = ['deploy:dockerhub', 'deploy:github', 'deploy:github-release'];

        if (
          !mandatory.every((name) => publishers.some((job) => job.name === name)) ||
          publishers.some((job) => job.status !== 'success')
        ) {
          return 'publication-dependencies-required';
        }
      }
    }

    return undefined;
  }

  private async branch(client: GitlabCleanupClient, ref: string): Promise<Row | undefined> {
    try {
      const branch = record(await client.get('/repository/branches/' + encodeURIComponent(ref)));
      requireValue(
        branch.name === ref && revision(record(branch.commit).id),
        'cleanup-branch-identity-unverified',
      );
      return branch;
    } catch (error) {
      if (!(error instanceof GitlabCleanupReadError) || error.status !== 404) {
        throw error;
      }

      return undefined;
    }
  }

  private async candidateArtifactProtection(
    snapshot: Snapshot,
    context: CleanupContext,
    job: Row,
    pipeline: Row,
  ): Promise<string | undefined> {
    // A registry manifest links a tag to this exact artifact. Only remove the
    // artifact after both internal aliases have been retired or proven absent.
    const repositories = await this.repositories(snapshot, context);
    const tag = 'pipeline-' + pipeline.id + '-job-' + job.id;
    for (const repository of repositories) {
      try {
        await snapshot.client.get('/registry/repositories/' + repository.id + '/tags/' + tag);
        return 'registry-evidence-required';
      } catch (error) {
        if (!(error instanceof GitlabCleanupReadError) || error.status !== 404) {
          throw error;
        }
      }
    }
    return undefined;
  }

  private repositories(snapshot: Snapshot, context: CleanupContext): Promise<Repository[]> {
    snapshot.repositories ??= this.readRepositories(snapshot.client, snapshot.project, context);
    return snapshot.repositories;
  }

  private async readRepositories(
    client: Pick<ReadbackClient, 'namespace' | 'pages'>,
    project: Row,
    context: CleanupContext,
  ): Promise<Repository[]> {
    const prefix = project.container_registry_image_prefix;
    requireValue(
      typeof prefix === 'string' && prefix.endsWith('/' + client.namespace),
      'cleanup-gitlab-registry-prefix-unverified',
    );
    const rows = await client.pages('/registry/repositories');
    const repositories: Repository[] = [];
    for (const row of rows) {
      const names = ['successor', 'successor-wizard'];
      const name = names.find(
        (entry) =>
          row.name === entry ||
          row.path === client.namespace + '/' + entry ||
          row.location === prefix + '/' + entry,
      );

      if (!name) {
        continue;
      }

      requireValue(
        row.project_id === Number(context.projectId) &&
          positive(row.id) &&
          row.name === name &&
          row.path === client.namespace + '/' + name &&
          row.location === prefix + '/' + name,
        'cleanup-gitlab-registry-repository-owner-unverified',
      );
      repositories.push({ id: row.id, name, path: row.path, location: row.location });
    }
    requireValue(
      new Set(repositories.map((repository) => repository.name)).size === repositories.length,
      'cleanup-gitlab-registry-ambiguous',
    );
    return repositories;
  }

  private async registry(snapshot: Snapshot, context: CleanupContext): Promise<ResourceAction[]> {
    const repositories = await this.repositories(snapshot, context);
    const actions: ResourceAction[] = [];
    for (const repository of repositories) {
      const tags = await snapshot.client.pages('/registry/repositories/' + repository.id + '/tags');
      for (const tag of tags) {
        if (typeof tag.name === 'string' && registryTag.test(tag.name)) {
          const action = await this.registryTag(snapshot, context, repository, tag.name);

          if (action) {
            actions.push(action);
          }
        }
      }
    }
    return actions;
  }

  private async registryTag(
    snapshot: Snapshot,
    context: CleanupContext,
    repository: Repository,
    tag: string,
  ): Promise<ResourceAction | undefined> {
    const [, pipelineId, jobId] = registryTag.exec(tag) ?? [];

    if (!gitlabId(pipelineId) || !gitlabId(jobId)) {
      return;
    }

    const { client, retention } = snapshot;
    const route = '/registry/repositories/' + repository.id + '/tags/' + tag;
    let details: Row;
    try {
      details = record(await client.get(route));
    } catch (error) {
      if (error instanceof GitlabCleanupReadError && error.status === 404) {
        return;
      }

      throw error;
    }
    const digest = details.digest;
    requireValue(
      details.name === tag &&
        details.path === repository.path + ':' + tag &&
        details.location === repository.location + ':' + tag &&
        imageId(digest),
      'cleanup-gitlab-registry-tag-unverified',
    );
    const createdAt = date(details.created_at);
    const protectedReason = retention?.digests.has(digest)
      ? 'retained-release-digest'
      : await this.registryProtection(
          snapshot,
          context,
          repository,
          pipelineId,
          jobId,
          digest,
          createdAt,
        );
    return {
      resource: {
        scope: 'registry',
        projectId: context.projectId,
        jobId,
        id: repository.id + ':' + tag + ':' + digest,
        name: repository.location + ':' + tag,
        createdAt,
        // The per-tag size includes shared layers. Removing a tag does not
        // establish that GitLab's garbage collector reclaimed any blobs.
        protectedReason,
      },
      route,
      status: 200,
      repository,
    };
  }

  private async registryProtection(
    snapshot: Snapshot,
    context: CleanupContext,
    repository: Repository,
    pipelineId: string,
    jobId: string,
    digest: string,
    createdAt: string | undefined,
  ): Promise<string | undefined> {
    const { client, retention } = snapshot;

    if (!retention || !expired(createdAt, context)) {
      return !retention ? 'release-dependencies-unverified' : 'gitlab-retention-window';
    }

    try {
      const job = await this.readJob(client, context, jobId);
      const pipeline = exactJob(job, context, jobId);

      if (
        pipeline.id !== Number(pipelineId) ||
        job.name !== 'test:platform-candidate' ||
        job.status !== 'success'
      ) {
        return 'candidate-registry-ownership-unverified';
      }

      const retained =
        this.protection(snapshot, context, job, pipeline, date(job.finished_at)) ??
        (await this.pipelineProtection(snapshot, context, pipeline));

      if (retained) {
        return retained;
      }

      const artifact = '/jobs/' + jobId + successorArtifacts;
      const [releaseBytes, proofBytes] = await Promise.all([
        client.bytes(artifact + 'release.json'),
        client.bytes(artifact + 'candidate-results.json'),
      ]);
      const release = record(JSON.parse(releaseBytes.toString()));
      const proof = parseProof(JSON.parse(proofBytes.toString()));
      const source = readSourceIdentity(release);
      const field =
        repository.name === 'successor' ? 'registryReference' : 'wizardRegistryReference';

      if (
        release.format !== 'system-successor-release-v1' ||
        release.projectId !== Number(context.projectId) ||
        release.pipelineId !== Number(pipelineId) ||
        release.candidateJobId !== Number(jobId) ||
        source.sourceRevision !== pipeline.sha ||
        release.candidateEvidencePath !== evidencePath ||
        release.candidateEvidenceSha256 !== publicationHash(proofBytes) ||
        proof.fullAcceptance !== true ||
        proof.sourceRevision !== source.sourceRevision ||
        proof.images.candidate !== release.imageId ||
        proof.images.wizard !== release.wizardImageId ||
        !imageId(release.imageId) ||
        !imageId(release.wizardImageId) ||
        (source.sourceLayout !== undefined &&
          (source.sourceLayout !== proof.sourceLayout ||
            source.sourceTree !== proof.sourceTree ||
            source.wizardSourceTree !== proof.wizardSourceTree ||
            proof.ciIdentity?.projectId !== Number(context.projectId) ||
            proof.ciIdentity.pipelineId !== Number(pipelineId) ||
            proof.ciIdentity.candidateJobId !== Number(jobId))) ||
        release[field] !== repository.location + '@' + digest
      ) {
        return 'candidate-registry-digest-unverified';
      }

      return undefined;
    } catch {
      return 'candidate-registry-dependencies-unverified';
    }
  }
}
