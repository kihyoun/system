import path from 'node:path';
import { parseArgs } from 'node:util';
import { cleanupAuthority } from './authority';
import {
  bindRetentionInputs,
  isProtectedRetentionJob,
  takeRetentionInputs,
} from './retentionInputs';
import { cleanupScopes, type CleanupContext, type CleanupScope } from './types';

export function cleanupOptions(args: string[], env: NodeJS.ProcessEnv, cwd: string, now: number) {
  const inputs = takeRetentionInputs(env);
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'require-complete-remote': { type: 'boolean' },
      json: { type: 'boolean' },
      scope: { type: 'string', multiple: true },
      checkout: { type: 'string' },
      phase: { type: 'string' },
      'project-id': { type: 'string' },
      'retention-hours': { type: 'string' },
      'capacity-profile': { type: 'string' },
      report: { type: 'boolean' },
      'scratch-path': { type: 'boolean' },
    },
  });
  const phase = values.phase || 'manual';
  const project = values['project-id'] || env.CI_PROJECT_ID || env.SYSTEM_CLEANUP_PROJECT_ID;
  const hours = values['retention-hours'] ?? env.SYSTEM_CLEANUP_RETENTION_HOURS ?? '24';
  const root = values.checkout ?? env.CI_PROJECT_DIR ?? cwd;

  if (
    !project ||
    !/^[1-9]\d*$/.test(project) ||
    (env.CI_PROJECT_ID && project !== env.CI_PROJECT_ID) ||
    !/^(?:0|[1-9]\d{0,5})$/.test(hours) ||
    !path.isAbsolute(root) ||
    path.normalize(root) !== root ||
    !['manual', 'pre', 'post'].includes(phase) ||
    (values.apply && values['dry-run'])
  ) {
    throw Error('cleanup-invalid-project-path-retention-or-phase');
  }

  const jobId = env.GITLAB_CI === 'true' ? env.CI_JOB_ID : undefined;

  if (
    phase !== 'manual' &&
    (!jobId || !/^[1-9]\d*$/.test(jobId) || !/^[a-f0-9]{40}$/.test(env.CI_COMMIT_SHA || ''))
  ) {
    throw Error('cleanup-ci-job-identity-required');
  }

  cleanupAuthority(env);
  const context: CleanupContext = {
    root,
    env,
    projectId: project,
    jobId,
    phase: phase as CleanupContext['phase'],
    retentionHours: Number(hours),
    now,
  };
  const requested =
    values.scope?.flatMap((scope) => scope.split(',')) ??
    cleanupScopes.filter(
      (scope) => phase === 'manual' || !['artifacts', 'registry'].includes(scope),
    );

  if (
    requested.some((scope) => !cleanupScopes.includes(scope as CleanupScope)) ||
    !requested.length ||
    (values['capacity-profile'] && phase !== 'pre') ||
    (values.report && !jobId) ||
    (values['scratch-path'] && (values.apply || !jobId))
  ) {
    throw Error('invalid-cleanup-selection');
  }

  const scopes = [...new Set(requested)] as CleanupScope[];
  const fullRemoteSelection =
    phase === 'manual' &&
    scopes.length === 2 &&
    scopes.includes('artifacts') &&
    scopes.includes('registry') &&
    !values['scratch-path'];
  const strictPreview = values['require-complete-remote'] === true;

  if (strictPreview && (!values['dry-run'] || !fullRemoteSelection)) {
    throw Error('cleanup-strict-remote-dry-run-required');
  }

  context.requireCompleteRemote =
    strictPreview || (values.apply === true && fullRemoteSelection && isProtectedRetentionJob(env));

  if (inputs) {
    bindRetentionInputs(context, inputs);
  }

  return {
    context,
    scopes,
    apply: values.apply === true,
    json: values.json === true,
    capacity: values['capacity-profile'],
    writeReport: values.report === true,
    scratchPath: values['scratch-path'] === true,
  };
}
