import { candidateCliArtifact } from './candidateCliArtifact';
import { requirePublication } from './githubTransport';
import { originalCandidateProof } from './originalCandidateProof';
import { guidedPublicUpgradeRoute } from './publicUpgradeEvidence';
import { imageId, record } from './sourceIdentity';
import type { CandidateProof, PublicationContext, SourceIdentity } from './types';

export const freshQuickstartStage = 'fresh-quickstart-prebuilt-first-access';

/** The initial install runs on the original host. The A/B handoff runs on its recovered successor. */
export function requireQuickstartEvidence(
  root: string,
  source: SourceIdentity,
  ci: PublicationContext,
  selected: CandidateProof,
  version: string,
): void {
  const route = guidedPublicUpgradeRoute(version);

  if (!route) {
    return;
  }

  const original = originalCandidateProof(root, source, ci, selected);
  requirePublication(
    source.sourceLayout === 'system-monorepo-v2' &&
      original &&
      original.runId !== selected.runId &&
      original.evidence.recovery?.runId === selected.runId &&
      original.results.filter((stage) => stage.name === freshQuickstartStage).length === 1,
    'Passing fresh Quickstart evidence from the original candidate is required.',
  );
  const install = record(original.evidence.freshQuickstart);
  const handoff = record(selected.evidence.prebuiltLayout);
  const { receipt } = candidateCliArtifact(root, source, version, ci);
  requirePublication(
    install.format === 'system-quickstart-native-v1' &&
      install.runId === original.runId &&
      install.version === version &&
      install.sourceRevision === source.sourceRevision &&
      install.sourceTree === source.sourceTree &&
      install.sourceLayout === source.sourceLayout &&
      install.wizardSourceTree === source.wizardSourceTree &&
      install.pipelineId === ci.pipelineId &&
      install.candidateJobId === ci.candidateJobId &&
      install.packageSha256 === receipt.sha256 &&
      install.packageJobId === receipt.packageJobId &&
      ['firstAccess', 'noBuild', 'isolatedRegistry', 'storageSelected', 'cleanupVerified'].every(
        (key) => install[key] === true,
      ),
    'Fresh Quickstart must use the accepted source, prebuilt package and candidate job.',
  );
  requirePublication(
    imageId(install.controllerManifestDigest) &&
      imageId(install.wizardManifestDigest) &&
      install.controllerManifestDigest !== install.wizardManifestDigest &&
      imageId(install.controllerImageId) &&
      imageId(install.wizardImageId) &&
      install.controllerImageId !== install.wizardImageId &&
      [original.images, selected.images].every(
        (images) =>
          install.controllerImageId === images.candidate && install.wizardImageId === images.wizard,
      ),
    'The original and recovered candidates must identify the same tested prebuilt images.',
  );
  const unexpectedLayoutCheck =
    route.layoutHandoff === 'releasedLayoutRefused'
      ? 'releasedLayoutCompatible'
      : 'releasedLayoutRefused';
  requirePublication(
    handoff.packageSha256 === receipt.sha256 &&
      handoff.packageJobId === receipt.packageJobId &&
      handoff.pipelineId === ci.pipelineId &&
      handoff.sourceRevision === source.sourceRevision &&
      [route.layoutHandoff, 'checkoutHydrated', 'freshSelectionVerified'].every(
        (key) => handoff[key] === true,
      ) &&
      handoff[unexpectedLayoutCheck] === undefined,
    'The running predecessor must hand off to the same verified CLI package.',
  );
}
