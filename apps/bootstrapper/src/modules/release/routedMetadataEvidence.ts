import {
  candidateBuildMetadata,
  verifyWizardBuildOutput,
} from '../../common/runtime/buildMetadata';
import { originalCandidateProof } from './originalCandidateProof';
import { guidedPublicUpgradeRoute, sanitizePublicUpgradeEvidence } from './publicUpgradeEvidence';
import { imageId, positive, revision, wizardImageRevision } from './sourceIdentity';
import type { CandidateProof, PublicationContext, SourceIdentity } from './types';

export const routedBuildStage = 'routed-build-metadata';
const format = 'system-routed-metadata-v1';
const phases = [
  'original',
  'predecessor',
  'successor',
  'paired-rollback',
  'restarted',
  'recovered',
];

type WizardBuild = ReturnType<typeof candidateBuildMetadata>;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function observation(value: unknown) {
  const row = object(value);
  const {
    phase,
    sourceRevision,
    controllerImageId,
    wizardImageId,
    indexSha256,
    controllerVersion,
  } = row;

  if (
    typeof phase !== 'string' ||
    !phases.includes(phase) ||
    !revision(sourceRevision) ||
    !imageId(controllerImageId) ||
    !imageId(wizardImageId)
  ) {
    return;
  }

  const pair = { phase, sourceRevision, controllerImageId, wizardImageId };

  if (indexSha256 !== undefined) {
    if (
      ['predecessor', 'paired-rollback', 'restarted'].includes(phase) &&
      typeof indexSha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(indexSha256) &&
      controllerVersion === undefined &&
      row.wizard === undefined
    ) {
      return { ...pair, indexSha256 };
    }

    return;
  }

  const wizard = object(row.wizard);
  const { version: wizardVersion, revision: wizardRevision, createdAt, buildId } = wizard;

  if (
    typeof controllerVersion === 'string' &&
    guidedPublicUpgradeRoute(controllerVersion) &&
    wizardVersion === controllerVersion &&
    revision(wizardRevision) &&
    typeof createdAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt) &&
    typeof buildId === 'string' &&
    /^[1-9][0-9]*$/.test(buildId)
  ) {
    return {
      ...pair,
      controllerVersion,
      wizard: { version: wizardVersion, revision: wizardRevision, createdAt, buildId },
    };
  }
}

/** Allowlist evidence independently of any captured response or runtime diagnostics. */
export function readRoutedMetadataEvidence(input: unknown) {
  const row = object(input);
  const {
    runId,
    sourceRevision,
    sourceTree,
    sourceLayout,
    wizardSourceTree,
    projectId,
    pipelineId,
    candidateJobId,
    observations,
  } = row;

  if (
    row.format !== format ||
    typeof runId !== 'string' ||
    !/^[a-f0-9]{24}$/.test(runId) ||
    !revision(sourceRevision) ||
    !revision(sourceTree) ||
    sourceLayout !== 'system-monorepo-v2' ||
    !revision(wizardSourceTree) ||
    !positive(projectId) ||
    !positive(pipelineId) ||
    !positive(candidateJobId) ||
    !Array.isArray(observations) ||
    observations.length < 1 ||
    observations.length >= phases.length
  ) {
    return;
  }

  const checked = observations.map(observation);

  if (checked.every((item) => item !== undefined)) {
    return {
      format,
      runId,
      sourceRevision,
      sourceTree,
      sourceLayout,
      wizardSourceTree,
      projectId,
      pipelineId,
      candidateJobId,
      observations: checked,
    };
  }
}

function tiedTo(
  receipt: ReturnType<typeof readRoutedMetadataEvidence>,
  candidate: CandidateProof,
  source: SourceIdentity,
  ci: PublicationContext,
) {
  return (
    receipt &&
    receipt.runId === candidate.runId &&
    receipt.sourceLayout === source.sourceLayout &&
    receipt.sourceRevision === source.sourceRevision &&
    receipt.sourceTree === source.sourceTree &&
    receipt.wizardSourceTree === source.wizardSourceTree &&
    receipt.projectId === ci.projectId &&
    receipt.pipelineId === ci.pipelineId &&
    receipt.candidateJobId === ci.candidateJobId
  );
}

function oncePassed(candidate: CandidateProof, name: string): boolean {
  const matches = candidate.results.filter((stage) => stage.name === name);
  return matches.length === 1 && matches[0].status === 'passed';
}

export function requireRoutedMetadataEvidence(
  root: string,
  source: SourceIdentity,
  ci: PublicationContext,
  selected: CandidateProof,
  productVersion: string,
  env: NodeJS.ProcessEnv,
): { controller: WizardBuild; wizard: WizardBuild } | undefined {
  const route = guidedPublicUpgradeRoute(productVersion);

  if (!route) {
    return;
  }

  const original = originalCandidateProof(root, source, ci, selected);
  const first = readRoutedMetadataEvidence(original?.evidence.routedMetadata);
  const transition = readRoutedMetadataEvidence(selected.evidence.routedMetadata);
  const previous = sanitizePublicUpgradeEvidence(selected.evidence.publicUpgrade);
  const fail = () =>
    Error('Passing routed runtime metadata from the original and recovered candidate is required.');

  if (
    !original ||
    original.runId === selected.runId ||
    original.evidence.recovery?.runId !== selected.runId ||
    !oncePassed(original, routedBuildStage) ||
    !oncePassed(selected, route.requiredStage) ||
    !first ||
    !tiedTo(first, original, source, ci) ||
    first.observations.length !== 1 ||
    !transition ||
    !tiedTo(transition, selected, source, ci) ||
    transition.observations.length !== phases.length - 1 ||
    previous?.fromVersion !== route.from ||
    previous.toVersion !== route.to
  ) {
    throw fail();
  }

  const controller = candidateBuildMetadata(route.to, source.sourceRevision, env);
  const wizard = candidateBuildMetadata(route.to, wizardImageRevision(source), env);
  const observations = [...first.observations, ...transition.observations];
  const predecessor = observations[1];
  const legacyIndex = 'indexSha256' in predecessor ? predecessor.indexSha256 : undefined;
  let previousBuild: WizardBuild | undefined;

  if (route.layoutHandoff === 'releasedLayoutCompatible') {
    if (
      !positive(previous.fromCandidateJobId) ||
      previous.fromCandidateJobId === ci.candidateJobId ||
      typeof previous.fromImageCreatedAt !== 'string' ||
      !revision(previous.fromSourceRevision) ||
      previous.fromSourceRevision === source.sourceRevision
    ) {
      throw fail();
    }

    previousBuild = candidateBuildMetadata(route.from, previous.fromSourceRevision, {
      CI_JOB_ID: String(previous.fromCandidateJobId),
      CI_JOB_STARTED_AT: previous.fromImageCreatedAt,
    });
  } else if (!legacyIndex) {
    throw fail();
  }

  for (const [index, item] of observations.entries()) {
    const historical = [1, 3, 4].includes(index);

    if (
      item.phase !== phases[index] ||
      item.sourceRevision !== (historical ? previous.fromSourceRevision : source.sourceRevision) ||
      item.controllerImageId !==
        (historical ? previous.fromControllerImageId : selected.images.candidate) ||
      item.wizardImageId !== (historical ? previous.fromWizardImageId : selected.images.wizard)
    ) {
      throw fail();
    }

    const expected = historical ? previousBuild : wizard;

    if (expected) {
      if (!('wizard' in item) || item.controllerVersion !== expected.version) {
        throw fail();
      }

      verifyWizardBuildOutput(item.wizard, expected);
    } else if (!('indexSha256' in item) || item.indexSha256 !== legacyIndex) {
      throw fail();
    }
  }

  if (
    original.images.candidate !== selected.images.candidate ||
    original.images.wizard !== selected.images.wizard ||
    wizard.buildId !== String(ci.candidateJobId)
  ) {
    throw fail();
  }

  return { controller, wizard };
}
