import { positive, revision } from '../release/sourceIdentity';
import type { CleanupContext } from './types';

interface RetentionInputs {
  token: string;
  manifest: string;
}

const protectedInputs = new WeakMap<CleanupContext, RetentionInputs>();

export function isProtectedRetentionJob(env: NodeJS.ProcessEnv): boolean {
  return (
    env.GITLAB_CI === 'true' &&
    ['push', 'schedule'].includes(env.CI_PIPELINE_SOURCE || '') &&
    env.CI_JOB_NAME === 'cleanup:retention' &&
    env.CI_ENVIRONMENT_NAME === 'operational-retention' &&
    env.CI_COMMIT_REF_PROTECTED === 'true' &&
    Boolean(env.CI_DEFAULT_BRANCH) &&
    env.CI_COMMIT_BRANCH === env.CI_DEFAULT_BRANCH &&
    !env.CI_COMMIT_TAG &&
    !env.CI_MERGE_REQUEST_IID
  );
}

export function takeRetentionInputs(env: NodeJS.ProcessEnv): RetentionInputs | undefined {
  const token = env.SYSTEM_CLEANUP_GITLAB_TOKEN;
  const manifest = env.SYSTEM_CLEANUP_RETAIN_JSON;
  delete env.SYSTEM_CLEANUP_GITLAB_TOKEN;
  delete env.SYSTEM_CLEANUP_RETAIN_JSON;

  if (token === undefined && manifest === undefined) {
    return;
  }

  if (
    env.SYSTEM_CLEANUP_GITLAB_TOKEN_FILE !== undefined ||
    env.SYSTEM_CLEANUP_RETAIN_FILE !== undefined
  ) {
    throw Error('cleanup-retention-input-transport-conflict');
  }

  if (
    !token ||
    token.length > 16384 ||
    /[^\x21-\x7e]/.test(token) ||
    !manifest ||
    Buffer.byteLength(manifest) > 1024 * 1024 ||
    /\s/.test(manifest)
  ) {
    throw Error('cleanup-protected-retention-inputs-invalid');
  }

  return { token, manifest };
}

export function bindRetentionInputs(context: CleanupContext, inputs: RetentionInputs): void {
  const { env, jobId } = context;
  const validId = (id: string | undefined) =>
    id !== undefined && /^[1-9][0-9]*$/.test(id) && positive(Number(id));

  if (
    !context.requireCompleteRemote ||
    !isProtectedRetentionJob(env) ||
    env.CI_ENVIRONMENT_ACTION !== 'verify' ||
    env.CI_JOB_STAGE !== 'maintenance' ||
    ![undefined, '', 'false'].includes(env.CI_DEBUG_TRACE) ||
    ![undefined, '', 'false'].includes(env.CI_DEBUG_SERVICES) ||
    context.root !== env.CI_PROJECT_DIR ||
    context.projectId !== env.CI_PROJECT_ID ||
    !validId(context.projectId) ||
    jobId !== env.CI_JOB_ID ||
    !validId(jobId) ||
    !validId(env.CI_PIPELINE_ID) ||
    !revision(env.CI_COMMIT_SHA)
  ) {
    throw Error('cleanup-protected-retention-job-required');
  }

  protectedInputs.set(context, inputs);
}

export function retentionInputs(context: CleanupContext): RetentionInputs | undefined {
  return protectedInputs.get(context);
}
