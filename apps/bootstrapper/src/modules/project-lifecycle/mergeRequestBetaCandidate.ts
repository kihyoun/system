import { accepted, pages, positive, revision, row, type EvidenceReader } from './evidenceCommon';
import { CanonicalReceipt } from './canonicalWizardReceipt';
import { environmentHash, validate } from './systemBetaBinding';
import { validRequest } from './state';
import type { DeploymentRequest } from './types';

export function mergeRequestJob(
  action: 'deploy' | 'stop',
  result: unknown,
  receipt: CanonicalReceipt,
) {
  const job = row(result);
  const pipeline = row(job.pipeline);
  const ref = /^refs\/merge-requests\/([1-9][0-9]*)\/head$/.exec(String(pipeline.ref));
  const environment = receipt.wizardWorkflow?.environments;
  const source = environment?.systemSource;
  accepted(
    environment?.managementMode === 'system-monorepo' &&
      environment.phase === 'ready' &&
      environment.settings.beta.enabled &&
      source &&
      positive(source.id) &&
      typeof source.path === 'string',
  );
  accepted(
    ref &&
      job.ref === pipeline.ref &&
      job.status === 'running' &&
      job.stage === 'deploy' &&
      job.name === action + ':wizard-beta' &&
      job.allow_failure === true &&
      job.tag === false &&
      positive(job.id) &&
      positive(pipeline.id) &&
      pipeline.project_id === source.id &&
      revision(pipeline.sha) &&
      row(job.commit).id === pipeline.sha &&
      positive(row(job.user).id),
  );
  const request = validRequest({
    action,
    kind: 'beta',
    delivery: 'system',
    operation: environment.operation,
    projectId: source.id,
    mrIid: Number(ref[1]),
    pipelineId: pipeline.id,
    jobId: job.id,
    sourceCommit: pipeline.sha,
    startedAt: Date.parse(String(job.started_at)),
  });
  return { request, projectPath: source.path, userId: Number(row(job.user).id) };
}

export async function mergeRequestCandidate(
  reader: Pick<EvidenceReader, 'get'>,
  receipt: CanonicalReceipt,
  request: DeploymentRequest,
) {
  const env = receipt.wizardWorkflow?.environments;
  const source = env?.systemSource;
  accepted(env && source && source.id === request.projectId && env.operation === request.operation);
  const prefix = 'projects/' + request.projectId + '/';
  const jobs = await pages(
    reader,
    prefix + 'pipelines/' + request.pipelineId + '/jobs?per_page=100&include_retried=false',
  );
  const candidates = jobs.filter((job) => job.name === 'test:platform-candidate');
  const job = candidates[0];
  accepted(
    candidates.length === 1 &&
      positive(job.id) &&
      job.status === 'success' &&
      job.allow_failure === false &&
      row(job.pipeline).id === request.pipelineId &&
      row(job.commit).id === request.sourceCommit,
  );
  const release = row(
    await reader.get(prefix + 'jobs/' + job.id + '/artifacts/test-results/successor/release.json'),
  );
  accepted(
    release.candidateJobId === job.id &&
      release.projectId === source.id &&
      release.pipelineId === request.pipelineId &&
      release.sourceRevision === request.sourceCommit,
  );
  return validate(
    {
      version: 2,
      sourceLayout: release.sourceLayout,
      mrIid: request.mrIid,
      operation: request.operation,
      projectId: source.id,
      projectPath: source.path,
      namespaceId: source.namespaceId,
      defaultBranch: source.defaultBranch,
      wizardProjectId: receipt.repository.id,
      wizardProjectPath: receipt.repository.path,
      wizardDefaultBranch: receipt.repository.defaultBranch,
      environmentHash: environmentHash(env),
      pipelineId: request.pipelineId,
      candidateJobId: job.id,
      sourceCommit: request.sourceCommit,
      wizardSourceTree: release.wizardSourceTree,
      helperImage: release.imageId,
      wizardImageId: release.wizardImageId,
      wizardImageRef: release.wizardRegistryReference,
    },
    { receipt },
    request,
  );
}
