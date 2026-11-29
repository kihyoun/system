import path from 'node:path';
import { readPrivateInput } from '../host/privateInput';
import { boundedResponse, requirePublication as requireValue } from '../release/githubTransport';
import { positive, record } from '../release/sourceIdentity';
import { isProtectedRetentionJob, retentionInputs } from './retentionInputs';
import type { CleanupContext } from './types';

export const gitlabId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && positive(Number(value));

const projectPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.includes('/') &&
  value.split('/').every((part) => /^(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/.test(part));

export class GitlabCleanupReadError extends Error {
  constructor(readonly status?: number) {
    super('gitlab-cleanup-read-unavailable');
  }
}

function apiBase(value: string): string {
  const url = new URL(value);
  requireValue(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      ['/api/v4', '/api/v4/'].includes(url.pathname),
    'cleanup-gitlab-https-api-required',
  );
  return url.origin + '/api/v4';
}

type Row = Record<string, unknown>;

/** A purpose-bound transport. Endpoints are relative to the configured numeric project. */
export class GitlabCleanupClient {
  private static readonly verifiedTokens = new WeakMap<CleanupContext, Promise<void>>();

  static connect(
    context: CleanupContext,
    request: typeof fetch,
    jobTokenOnly = false,
  ): GitlabCleanupClient | undefined {
    const { env, projectId } = context;
    const ci = env.GITLAB_CI === 'true';
    const maintenance = isProtectedRetentionJob(env);
    const tokenFile =
      (!ci || maintenance) && !jobTokenOnly ? env.SYSTEM_CLEANUP_GITLAB_TOKEN_FILE : undefined;
    const protectedToken =
      maintenance && !jobTokenOnly ? retentionInputs(context)?.token : undefined;
    const writable = Boolean(tokenFile || protectedToken);
    const jobToken = ci && env.CI_PROJECT_ID === projectId ? env.CI_JOB_TOKEN : undefined;

    if (!writable && !jobToken) {
      return;
    }

    const configuredApi = env.SYSTEM_CLEANUP_GITLAB_API;
    const api = apiBase((writable ? configuredApi : env.CI_API_V4_URL) || '');
    const namespace = writable ? env.SYSTEM_CLEANUP_GITLAB_PROJECT_PATH : env.CI_PROJECT_PATH;
    requireValue(
      gitlabId(projectId) &&
        projectPath(namespace) &&
        (!ci ||
          (env.CI_PROJECT_ID === projectId &&
            env.CI_PROJECT_PATH === namespace &&
            api === apiBase(env.CI_API_V4_URL || ''))),
      'cleanup-gitlab-project-identity-required',
    );
    let token = protectedToken ?? jobToken;

    if (tokenFile) {
      requireValue(
        path.isAbsolute(tokenFile) && !tokenFile.includes('\0'),
        'cleanup-private-gitlab-credential-required',
      );
      token = readPrivateInput(tokenFile, 16384).toString().trim();
    }

    requireValue(token && !/[^\x21-\x7e]/.test(token), 'cleanup-gitlab-credential-invalid');
    return new GitlabCleanupClient(context, namespace, api, token, writable, request);
  }

  private readonly prefix: string;

  private constructor(
    private readonly context: CleanupContext,
    readonly namespace: string,
    private readonly api: string,
    private readonly token: string,
    readonly writable: boolean,
    private readonly request: typeof fetch,
  ) {
    this.prefix = '/projects/' + context.projectId;
  }

  get(route = ''): Promise<unknown> {
    return this.exchange(route).then(({ bytes }) => JSON.parse(bytes.toString()) as unknown);
  }

  bytes(route: string): Promise<Buffer> {
    return this.exchange(route).then(({ bytes }) => bytes);
  }

  async pages(route: string, maximum = 100, stop?: (row: Row) => boolean): Promise<Row[]> {
    const initial = this.url(route);
    let next = new URL(initial);
    next.searchParams.set('per_page', '100');
    const keyset = next.searchParams.get('pagination') === 'keyset';

    if (!keyset) {
      next.searchParams.set('page', '1');
    }

    const rows: Row[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= maximum; page++) {
      requireValue(!seen.has(next.href), 'cleanup-gitlab-pagination-loop');
      seen.add(next.href);
      const result = await this.exchange(next.href.slice(this.api.length + this.prefix.length));
      const values: unknown = JSON.parse(result.bytes.toString());
      requireValue(Array.isArray(values), 'cleanup-gitlab-list-required');
      rows.push(...values.map(record));

      if (stop && rows.some(stop)) {
        return rows;
      }

      const link = result.headers
        .get('link')
        ?.split(',')
        .find((part) => /;\s*rel="next"\s*$/.test(part))
        ?.match(/<([^<>]+)>/)?.[1];
      const nextPage = result.headers.get('x-next-page');

      if (link) {
        next = new URL(link, next);
        requireValue(
          next.origin === initial.origin &&
            next.pathname === initial.pathname &&
            !next.username &&
            !next.password &&
            !next.hash &&
            [...initial.searchParams].every(([key, value]) => next.searchParams.get(key) === value),
          'cleanup-gitlab-pagination-origin-mismatch',
        );
      } else if (!keyset && (nextPage || (nextPage === null && values.length === 100))) {
        requireValue(!nextPage || nextPage === String(page + 1), 'cleanup-gitlab-pagination-gap');
        next.searchParams.set('page', String(page + 1));
      } else {
        return rows;
      }
    }
    throw Error('cleanup-gitlab-pagination-limit');
  }

  async project(): Promise<Row> {
    const project = record(await this.get());
    requireValue(
      project.id === Number(this.context.projectId) &&
        project.path_with_namespace === this.namespace &&
        typeof project.default_branch === 'string' &&
        project.default_branch.length > 0,
      'cleanup-gitlab-project-identity-mismatch',
    );
    return project;
  }

  async verifyMaintenance(project: Row): Promise<void> {
    requireValue(this.writable, 'cleanup-gitlab-read-only');
    const { env, projectId, jobId } = this.context;

    if (env.GITLAB_CI !== 'true') {
      await this.verifyStrictCredential();
      return;
    }

    requireValue(
      jobId === env.CI_JOB_ID &&
        gitlabId(jobId) &&
        gitlabId(env.CI_PIPELINE_ID) &&
        typeof env.CI_DEFAULT_BRANCH === 'string' &&
        project.default_branch === env.CI_COMMIT_BRANCH &&
        project.default_branch === env.CI_DEFAULT_BRANCH,
      'cleanup-gitlab-protected-maintenance-required',
    );
    const [pipeline, branch, job] = await Promise.all([
      this.get('/pipelines/' + env.CI_PIPELINE_ID).then(record),
      this.get('/repository/branches/' + encodeURIComponent(env.CI_DEFAULT_BRANCH)).then(record),
      this.get('/jobs/' + jobId).then(record),
    ]);
    const jobPipeline = record(job.pipeline);
    requireValue(
      pipeline.id === Number(env.CI_PIPELINE_ID) &&
        pipeline.project_id === Number(projectId) &&
        pipeline.source === env.CI_PIPELINE_SOURCE &&
        pipeline.tag === false &&
        pipeline.ref === branch.name &&
        branch.name === project.default_branch &&
        branch.protected === true &&
        record(branch.commit).id === pipeline.sha &&
        pipeline.sha === env.CI_COMMIT_SHA &&
        job.id === Number(jobId) &&
        job.name === 'cleanup:retention' &&
        jobPipeline.id === pipeline.id &&
        jobPipeline.project_id === pipeline.project_id &&
        record(job.commit).id === pipeline.sha &&
        job.status === 'running',
      'cleanup-gitlab-protected-maintenance-mismatch',
    );
    await this.verifyStrictCredential();
  }

  private async verifyStrictCredential(): Promise<void> {
    if (!this.context.requireCompleteRemote) {
      return;
    }

    const verified = GitlabCleanupClient.verifiedTokens;
    let outcome = verified.get(this.context);

    if (!outcome) {
      outcome = this.verifyProjectAccessToken();
      verified.set(this.context, outcome);
    }

    await outcome;
  }

  private async verifyProjectAccessToken(): Promise<void> {
    const { bytes } = await this.read(
      await this.send(new URL(this.api + '/personal_access_tokens/self'), 'GET'),
    );
    const self = record(JSON.parse(bytes.toString()));
    requireValue(
      positive(self.id) &&
        positive(self.user_id) &&
        self.active === true &&
        self.revoked === false &&
        Array.isArray(self.scopes) &&
        self.scopes.includes('api'),
      'cleanup-gitlab-maintenance-scope-unverified',
    );
    const token = record(await this.get('/access_tokens/' + self.id));
    requireValue(
      token.id === self.id &&
        token.user_id === self.user_id &&
        token.active === true &&
        token.revoked === false &&
        token.access_level === 40 &&
        Array.isArray(token.scopes) &&
        token.scopes.includes('api'),
      'cleanup-gitlab-maintenance-role-unverified',
    );
  }

  async remove(route: string, expected: number): Promise<void> {
    requireValue(this.writable, 'cleanup-gitlab-read-only');
    const response = await this.send(this.url(route), 'DELETE');

    if (response.status !== expected) {
      await response.body?.cancel();
      throw Error('cleanup-gitlab-delete-outcome-unverified');
    }

    await response.body?.cancel();
  }

  private url(route: string): URL {
    requireValue(
      (route === '' || (route.startsWith('/') && !route.startsWith('//'))) &&
        !/[\\#\r\n]/.test(route),
      'cleanup-gitlab-route-invalid',
    );
    const url = new URL(this.api + this.prefix + route);
    requireValue(
      (url.href === this.api + this.prefix || url.href.startsWith(this.api + this.prefix + '/')) &&
        ['https:'].includes(url.protocol),
      'cleanup-gitlab-route-outside-project',
    );
    return url;
  }

  reconciliation(): ReadbackClient {
    // The caller may cancel after a DELETE reached GitLab. Readback has a
    // separate deadline under the original project selector and credential.
    return new GitlabCleanupClient(
      { ...this.context, signal: AbortSignal.timeout(10000) },
      this.namespace,
      this.api,
      this.token,
      this.writable,
      this.request,
    );
  }

  async currentJob(): Promise<Row> {
    requireValue(!this.writable, 'cleanup-ci-job-token-required');
    const { bytes } = await this.read(await this.send(new URL(this.api + '/job'), 'GET'));
    return record(JSON.parse(bytes.toString()));
  }

  async runner(route: string): Promise<unknown> {
    requireValue(
      /^\/runners\/[1-9][0-9]*(?:\/managers\?per_page=100|\/jobs\?system_id=[rs]_[a-zA-Z0-9]{8,64}&status=(?:preparing|running|waiting_for_callback|canceling)&per_page=1)?$/.test(
        route,
      ),
      'cleanup-runner-read-route-invalid',
    );
    const { bytes } = await this.read(await this.send(new URL(this.api + route), 'GET'));
    return JSON.parse(bytes.toString()) as unknown;
  }

  private async send(url: URL, method: 'GET' | 'DELETE'): Promise<Response> {
    const signal = AbortSignal.timeout(10000);
    try {
      return await this.request(url, {
        method,
        ...(method === 'GET' ? { cache: 'no-store' } : {}),
        redirect: 'manual',
        signal: this.context.signal ? AbortSignal.any([this.context.signal, signal]) : signal,
        headers: {
          [this.writable ? 'PRIVATE-TOKEN' : 'JOB-TOKEN']: this.token,
          Accept: 'application/json',
        },
      });
    } catch {
      if (method === 'DELETE') {
        throw Error('cleanup-gitlab-delete-outcome-unverified');
      }

      throw new GitlabCleanupReadError();
    }
  }

  private async exchange(route: string): Promise<{ bytes: Buffer; headers: Headers }> {
    return this.read(await this.send(this.url(route), 'GET'));
  }

  private async read(response: Response): Promise<{ bytes: Buffer; headers: Headers }> {
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new GitlabCleanupReadError(response.status);
    }

    return { bytes: await boundedResponse(response), headers: response.headers };
  }
}

export type ReadbackClient = Pick<
  GitlabCleanupClient,
  'get' | 'namespace' | 'pages' | 'project' | 'writable'
>;
