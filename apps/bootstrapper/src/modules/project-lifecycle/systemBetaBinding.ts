import {
  isMonorepoSourceLayout,
  type MonorepoSourceLayout,
} from '../../common/runtime/sourceLayout';
import crypto from 'node:crypto';
import type { CanonicalReceipt } from './canonicalWizardReceipt';
import { DeploymentRequest } from './types';
import { EnvironmentReservation } from './upgradeTypes';
import { isMergeRequestBeta, sameCandidate } from './state';
export interface BetaBinding extends Record<string, unknown> {
  version: number;
  sourceLayout: MonorepoSourceLayout;
  mrIid: number;
  operation: string;
  environmentHash: string;
  wizardProjectId: number;
  wizardProjectPath: string;
  wizardDefaultBranch: string;
  namespaceId: number;
  projectId: number;
  projectPath: string;
  defaultBranch: string;
  pipelineId: number;
  candidateJobId: number;
  sourceCommit: string;
  wizardSourceTree: string;
  helperImage: string;
  wizardImageId: string;
  wizardImageRef: string;
}

interface BindingContext {
  receipt: {
    repository: Pick<
      CanonicalReceipt['repository'],
      'id' | 'path' | 'defaultBranch' | 'namespaceId'
    >;
    wizardWorkflow?: CanonicalReceipt['wizardWorkflow'];
  };
}

export const sha = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
export function environmentHash(environment: EnvironmentReservation) {
  const value = { ...environment };
  delete value.deployments;
  delete value.historicalDeployments;
  return sha(JSON.stringify(value));
}

export function requireAvailableBeta(environment: EnvironmentReservation, binding: BetaBinding) {
  const legacy = environment.deployments?.review;

  if (legacy?.active || legacy?.pending || legacy?.retired?.length) {
    throw new Error('Stop and clean owned legacy System Review resources before Beta migration.');
  }

  const slot = environment.deployments?.beta;

  if (slot?.active || slot?.pending || slot?.retired?.length) {
    throw new Error('Stop and reconcile the active Beta before binding another candidate.');
  }

  if (
    (slot?.lastPipelineId || 0) > binding.pipelineId ||
    (slot?.stoppedThroughPipelineId || 0) >= binding.pipelineId
  ) {
    throw new Error('Cannot bind a stale System Beta candidate.');
  }
}

export function validate(
  input: unknown,
  context: BindingContext,
  request?: DeploymentRequest,
): BetaBinding {
  const value = input as BetaBinding;
  const environment = context.receipt.wizardWorkflow?.environments;
  const repository = context.receipt.repository;

  if (
    !value ||
    value.version !== 2 ||
    !isMonorepoSourceLayout(value.sourceLayout) ||
    !Number.isSafeInteger(value.mrIid) ||
    value.mrIid < 0 ||
    !environment ||
    environment.phase !== 'ready' ||
    !environment.settings?.beta?.enabled ||
    environment.controller !== 'system_bootstrapper_1' ||
    value.operation !== environment.operation ||
    value.environmentHash !== environmentHash(environment) ||
    value.wizardProjectId !== repository.id ||
    value.wizardProjectPath !== repository.path ||
    value.wizardDefaultBranch !== repository.defaultBranch ||
    !['projectId', 'namespaceId', 'pipelineId', 'candidateJobId', 'wizardProjectId'].every(
      (key) => Number.isSafeInteger(value[key]) && typeof value[key] === 'number' && value[key] > 0,
    ) ||
    !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+$/.test(value.projectPath || '') ||
    value.projectPath.split('/').some((part) => part === '.' || part === '..') ||
    typeof value.defaultBranch !== 'string' ||
    !value.defaultBranch ||
    /[\s\x00-\x1f]/.test(value.defaultBranch) ||
    !['sourceCommit', 'wizardSourceTree'].every((key) =>
      /^[a-f0-9]{40}$/.test(String(value[key] || '')),
    ) ||
    !['helperImage', 'wizardImageId'].every((key) =>
      /^sha256:[a-f0-9]{64}$/.test(String(value[key] || '')),
    ) ||
    !/^\S+@sha256:[a-f0-9]{64}$/.test(value.wizardImageRef || '')
  ) {
    throw new Error(
      'Explicit System Beta binding does not match the canonical Wizard reservation.',
    );
  }

  if (
    request &&
    (request.kind !== 'beta' ||
      request.delivery !== 'system' ||
      (['projectId', 'mrIid', 'pipelineId', 'sourceCommit', 'operation'] as const).some(
        (key) => request[key] !== value[key],
      ))
  ) {
    throw new Error('System Beta job does not match its explicitly authorized candidate.');
  }

  if (
    environment.managementMode !== 'system-monorepo' &&
    (value.mrIid !== 0 || value.namespaceId !== repository.namespaceId)
  ) {
    throw Error('A merge request requires an explicitly configured shared System project.');
  }

  if (
    environment.managementMode === 'system-monorepo' &&
    (!environment.systemSource ||
      ['id', 'path', 'namespaceId', 'defaultBranch'].some(
        (key, index) =>
          environment.systemSource![key] !==
          value[['projectId', 'projectPath', 'namespaceId', 'defaultBranch'][index]],
      ))
  ) {
    throw Error('System Beta source differs from its explicitly configured shared project.');
  }

  return value;
}

export function validateDefaultBranchBinding(input: unknown, context: BindingContext): BetaBinding {
  const binding = validate(input, context);

  if (binding.mrIid !== 0) {
    throw new Error('Merge request Beta binds through its manual GitLab deployment job.');
  }

  return binding;
}

export function betaBindingForRequest(
  context: BindingContext,
  request: DeploymentRequest,
): BetaBinding {
  const slot = context.receipt.wizardWorkflow?.environments?.deployments?.beta;
  const owned = slot?.active || slot?.tombstone;

  if (
    request.action !== 'stop' ||
    !isMergeRequestBeta(request) ||
    !owned?.systemBetaBinding ||
    !sameCandidate(owned, request)
  ) {
    throw new Error('Stop must match the owned merge request Beta deployment.');
  }

  return validate(owned.systemBetaBinding, context, request);
}
