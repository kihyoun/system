import { semver, type UpgradeEdge } from '../host/upgradeGraph';
import { imageId, positive, revision } from './sourceIdentity';

const guidedRoutes = [
  {
    from: '2.0.1',
    to: '2.1.0',
    requiredStage: 'public-release-upgrade-2-0-1-to-2-1-0',
    layoutHandoff: 'releasedLayoutRefused',
  },
  {
    from: '2.1.0',
    to: '2.1.1',
    requiredStage: 'public-release-upgrade-2-1-0-to-2-1-1',
    layoutHandoff: 'releasedLayoutCompatible',
  },
  {
    from: '2.1.1',
    to: '2.2.0',
    requiredStage: 'public-release-upgrade-2-1-1-to-2-2-0',
    layoutHandoff: 'releasedLayoutCompatible',
  },
] as const;
export const guidedPublicUpgradeProofs = [
  'guidedPlanVerified',
  'guidedCredentialRevoked',
  'guidedPostBackupVerified',
  'guidedPostBackupFailureSeparated',
] as const;
const preservationProofs = [
  'dataPreserved',
  'configurationPreserved',
  'runnerRegistryVerified',
  'rollbackVerified',
] as const;

export function guidedPublicUpgradeRoute(target: unknown) {
  return guidedRoutes.find((route) => route.to === target);
}

export function isGuidedPublicUpgradeEdge(from: unknown, to: unknown): boolean {
  return guidedRoutes.some((route) => route.from === from && route.to === to);
}

export function hasGuidedPublicUpgradeRoute(target: unknown, edges: UpgradeEdge[]): boolean {
  const route = guidedPublicUpgradeRoute(target);
  return (
    !route ||
    edges.some(
      (edge) =>
        edge.from === route.from &&
        edge.to === route.to &&
        edge.requiredStage === route.requiredStage &&
        edge.kind === 'controller-wizard' &&
        edge.databaseMigration === false,
    )
  );
}

export function hasGuidedPublicUpgradeProofs(evidence?: Record<string, unknown>): boolean {
  return guidedPublicUpgradeProofs.every((key) => evidence?.[key] === true);
}

function releaseVersion(value: unknown): value is string {
  return typeof value === 'string' && semver.test(value);
}

/** Keep public transition facts while removing paths, logs and operation secrets. */
export function sanitizePublicUpgradeEvidence(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return;
  }

  const row = value as Record<string, unknown>;

  if (
    !releaseVersion(row.fromVersion) ||
    !releaseVersion(row.toVersion) ||
    !revision(row.fromSourceRevision) ||
    !imageId(row.fromControllerImageId) ||
    !imageId(row.fromWizardImageId)
  ) {
    return;
  }

  const safe: Record<string, unknown> = {
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    fromSourceRevision: row.fromSourceRevision,
    fromControllerImageId: row.fromControllerImageId,
    fromWizardImageId: row.fromWizardImageId,
  };
  const guided = isGuidedPublicUpgradeEdge(row.fromVersion, row.toVersion);
  const keys = guided
    ? [...preservationProofs, ...guidedPublicUpgradeProofs]
    : [...preservationProofs, 'gitlabPrerequisiteVerified'];
  for (const key of keys) {
    if (typeof row[key] === 'boolean') {
      safe[key] = row[key];
    }
  }

  if (
    guided &&
    guidedPublicUpgradeRoute(row.toVersion)?.layoutHandoff === 'releasedLayoutCompatible'
  ) {
    if (positive(row.fromCandidateJobId)) {
      safe.fromCandidateJobId = row.fromCandidateJobId;
    }

    if (
      typeof row.fromImageCreatedAt === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.fromImageCreatedAt)
    ) {
      safe.fromImageCreatedAt = row.fromImageCreatedAt;
    }
  }

  if (!guided) {
    if (
      typeof row.gitlabCheckpointSha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(row.gitlabCheckpointSha256)
    ) {
      safe.gitlabCheckpointSha256 = row.gitlabCheckpointSha256;
    }

    for (const key of ['gitlabFromVersion', 'gitlabToVersion']) {
      if (releaseVersion(row[key])) {
        safe[key] = row[key];
      }
    }
  }

  return safe;
}

export function requireGuidedPublicUpgradeReceipt(
  target: string,
  receipt: { results: { name: string; status: string }[]; evidence: Record<string, unknown> },
): void {
  const route = guidedPublicUpgradeRoute(target);

  if (!route) {
    return;
  }

  const evidence = sanitizePublicUpgradeEvidence(receipt.evidence.publicUpgrade);
  const stages = receipt.results.filter((row) => row.name === route.requiredStage);

  if (
    stages.length !== 1 ||
    stages[0].status !== 'passed' ||
    evidence?.fromVersion !== route.from ||
    evidence.toVersion !== route.to ||
    !preservationProofs.every((key) => evidence?.[key] === true) ||
    !hasGuidedPublicUpgradeProofs(evidence)
  ) {
    throw Error('Passing guided public upgrade candidate proof is required.');
  }
}
