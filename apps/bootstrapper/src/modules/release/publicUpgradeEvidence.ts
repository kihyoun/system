import { semver, type UpgradeEdge } from '../host/upgradeGraph';
import { imageId, revision } from './sourceIdentity';

const guidedFromVersion = '2.0.1';
const guidedToVersion = '2.1.0';
const guidedStage = 'public-release-upgrade-2-0-1-to-2-1-0';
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

export function isGuidedPublicUpgradeEdge(from: unknown, to: unknown): boolean {
  return from === guidedFromVersion && to === guidedToVersion;
}

export function hasGuidedPublicUpgradeRoute(target: unknown, edges: UpgradeEdge[]): boolean {
  return (
    target !== guidedToVersion ||
    edges.some(
      (edge) =>
        isGuidedPublicUpgradeEdge(edge.from, edge.to) &&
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
  if (target !== guidedToVersion) {
    return;
  }

  const evidence = sanitizePublicUpgradeEvidence(receipt.evidence.publicUpgrade);
  const stages = receipt.results.filter((row) => row.name === guidedStage);

  if (
    stages.length !== 1 ||
    stages[0].status !== 'passed' ||
    !isGuidedPublicUpgradeEdge(evidence?.fromVersion, evidence?.toVersion) ||
    !preservationProofs.every((key) => evidence?.[key] === true) ||
    !hasGuidedPublicUpgradeProofs(evidence)
  ) {
    throw Error('Passing guided public upgrade candidate proof is required.');
  }
}
