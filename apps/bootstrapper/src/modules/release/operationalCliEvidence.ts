import { serviceNames } from '../service-observation/serviceIdentity';
import { requirePublication } from './githubTransport';
import { originalCandidateProof } from './originalCandidateProof';
import { guidedPublicUpgradeRoute } from './publicUpgradeEvidence';
import { imageId, positive, record, revision } from './sourceIdentity';
import type { CandidateProof, PublicationContext, SourceIdentity } from './types';

export const operationalCliStage = 'operational-cli-observation';
export const operationalCliVersion = '2.1.0';
const readinessStage = 'gitlab-and-runner-ready';
const format = 'system-operational-cli-observation-v1';

export function readOperationalCliEvidence(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return undefined;
  }

  const value = record(input);
  const {
    runId,
    version,
    sourceRevision,
    sourceTree,
    wizardSourceTree,
    projectId,
    pipelineId,
    candidateJobId,
    controllerImageId,
    roles,
    absentRoles,
  } = value;

  if (
    value.format !== format ||
    typeof version !== 'string' ||
    !guidedPublicUpgradeRoute(version) ||
    typeof runId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(runId) ||
    value.sourceLayout !== 'system-monorepo-v2' ||
    !revision(sourceRevision) ||
    !revision(sourceTree) ||
    !revision(wizardSourceTree) ||
    !positive(projectId) ||
    !positive(pipelineId) ||
    !positive(candidateJobId) ||
    !imageId(controllerImageId) ||
    !Array.isArray(roles) ||
    roles.length !== serviceNames.length ||
    !serviceNames.every((service, index) => roles[index] === service) ||
    !Array.isArray(absentRoles) ||
    absentRoles.length !== 1 ||
    absentRoles[0] !== 'sync' ||
    value.statusJson !== true ||
    value.statusText !== true ||
    value.logsJson !== true ||
    value.logsText !== true
  ) {
    return undefined;
  }

  return {
    format,
    runId,
    version,
    sourceRevision,
    sourceTree,
    sourceLayout: value.sourceLayout,
    wizardSourceTree,
    projectId,
    pipelineId,
    candidateJobId,
    controllerImageId,
    roles: [...serviceNames],
    absentRoles: ['sync'],
    statusJson: true,
    statusText: true,
    logsJson: true,
    logsText: true,
  };
}

export function requireOperationalCliEvidence(
  root: string,
  source: SourceIdentity,
  ci: PublicationContext,
  selected: CandidateProof,
  version: string,
): void {
  if (!guidedPublicUpgradeRoute(version)) {
    return;
  }

  const original = originalCandidateProof(root, source, ci, selected);
  const evidence = readOperationalCliEvidence(original?.evidence.operationalCliObservation);
  const stages = original?.results.map((stage) => stage.name) ?? [];
  const verified = stages.indexOf(operationalCliStage);
  const ready = stages.indexOf(readinessStage);
  requirePublication(
    original &&
      source.sourceLayout === 'system-monorepo-v2' &&
      original.runId !== selected.runId &&
      original.evidence.recovery?.runId === selected.runId &&
      ready >= 0 &&
      verified > ready &&
      stages.lastIndexOf(readinessStage) === ready &&
      stages.lastIndexOf(operationalCliStage) === verified &&
      evidence &&
      evidence.runId === original.runId &&
      evidence.version === version &&
      evidence.sourceRevision === source.sourceRevision &&
      evidence.sourceTree === source.sourceTree &&
      evidence.wizardSourceTree === source.wizardSourceTree &&
      evidence.projectId === ci.projectId &&
      evidence.pipelineId === ci.pipelineId &&
      evidence.candidateJobId === ci.candidateJobId &&
      evidence.controllerImageId === original.images.candidate &&
      evidence.controllerImageId === selected.images.candidate,
    'Passing operational CLI evidence from the original candidate is required.',
  );
}
