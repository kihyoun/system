import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { ProcessFailure } from '../../common/runtime/process';
import { verifyCandidateBuildLabels } from '../../common/runtime/buildMetadata';
import { requireFirewallCandidate } from '../firewall/proof';
import { createEvidence } from './evidence';
import { requireGuidedPublicUpgradeReceipt } from './publicUpgradeEvidence';
import { requireQuickstartEvidence } from './quickstartEvidence';
import { requireRoutedMetadataEvidence } from './routedMetadataEvidence';
import { requireOperationalCliEvidence } from './operationalCliEvidence';
import { semver } from '../host/upgradeGraph';
import { checkoutIdentity, imageId, record, wizardImageRevision } from './sourceIdentity';
import { PublicationAliasFailure, publicationAliases } from './publicationAliases';
import type { Environment, Execute, SuccessorRelease } from './types';
export const sha256 = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex');
interface InspectedImage {
  Id: string;
  Config?: { Labels?: Record<string, string> };
  RepoDigests?: string[];
}

type ImageRole = 'controller' | 'wizard';
type PublicationPhase =
  | 'prepare-registry'
  | 'registry-login'
  | `${ImageRole}-${'alias' | 'push' | 'readback'}`
  | 'write-receipt';
type CleanupFailure = {
  operation: 'controller-alias-cleanup' | 'wizard-alias-cleanup' | 'registry-auth-cleanup';
  error: unknown;
};

class SuccessorPublicationFailure extends AggregateError {
  constructor(
    readonly phase: PublicationPhase,
    readonly primary: { error: unknown } | undefined,
    readonly cleanup: CleanupFailure[] = [],
  ) {
    super(
      [...(primary ? [primary.error] : []), ...cleanup.map(({ error }) => error)],
      primary
        ? cleanup.length
          ? 'successor-publication-and-cleanup-failed'
          : 'successor-publication-failed'
        : 'successor-publication-cleanup-failed',
      { cause: primary ? primary.error : cleanup[0]?.error },
    );
  }
}

export function successorPublicationDiagnostic(error: unknown) {
  const failure = error instanceof SuccessorPublicationFailure ? error : undefined;
  const primary = failure?.primary?.error ?? error;
  const native = primary instanceof ProcessFailure ? primary : undefined;
  const nativeOutcome = native && {
    uncertain: native.uncertain === true,
    status:
      native.status !== null &&
      Number.isInteger(native.status) &&
      native.status >= 0 &&
      native.status <= 255
        ? native.status
        : null,
    signal:
      native.signal && Object.hasOwn(os.constants.signals, native.signal) ? native.signal : null,
  };
  return {
    stage: 'successor-publication',
    outcome: 'failed',
    phase: failure ? (failure.primary ? failure.phase : 'cleanup') : 'verify-accepted-inputs',
    primary:
      failure && !failure.primary
        ? undefined
        : {
            reason:
              primary instanceof PublicationAliasFailure
                ? primary.reason
                : native
                  ? native.uncertain
                    ? 'native-outcome-unconfirmed'
                    : 'native-command-failed'
                  : 'operation-failed',
            ...nativeOutcome,
          },
    cleanup:
      failure?.cleanup.map(({ operation, error }) => ({
        operation,
        reason:
          operation === 'registry-auth-cleanup'
            ? 'registry-auth-cleanup-failed'
            : error instanceof PublicationAliasFailure
              ? error.reason
              : 'alias-cleanup-unverified',
      })) ?? [],
  };
}

export function publishSuccessor(
  evidence: ReturnType<typeof createEvidence>,
  execute: Execute,
  env: Environment = process.env,
  root = process.cwd(),
): SuccessorRelease {
  const { context, candidates, validateEvidence } = evidence;
  const ci = context(env);
  const receipts = candidates(path.join(root, 'test-results/e2e'), ci);

  if (receipts.length !== 1) {
    throw Error('Exactly one full successor acceptance receipt is required.');
  }

  const { proof, bytes } = receipts[0];
  const expectedId = validateEvidence(proof, ci);
  const tag = ci.registryRepository + ':pipeline-' + ci.pipelineId + '-job-' + ci.candidateJobId;
  const local = 'system-platform-candidate:ci-' + ci.projectId + '-' + ci.candidateJobId;
  const wizardRepository = ci.registryRepository + '-wizard';
  const wizardTag = wizardRepository + ':pipeline-' + ci.pipelineId + '-job-' + ci.candidateJobId;
  const wizardLocal = 'system-platform-wizard:ci-' + ci.projectId + '-' + ci.candidateJobId;
  const inspect = (reference: string, environment?: Environment): InspectedImage => {
    const rows: unknown = JSON.parse(
      execute(
        'docker',
        ['image', 'inspect', reference],
        environment ? { env: environment } : undefined,
      ),
    );

    if (!Array.isArray(rows) || rows.length !== 1 || !imageId(record(rows[0]).Id)) {
      throw Error('Invalid image inspection.');
    }

    return rows[0] as InspectedImage;
  };
  const source = checkoutIdentity(root, ci.sourceRevision, execute);
  evidence.validateEvidence(proof, { ...ci, ...source });
  let version: string | undefined;
  let routed: ReturnType<typeof requireRoutedMetadataEvidence>;

  if (source.sourceLayout === 'system-monorepo-v2') {
    version = execute('git', ['show', source.sourceRevision + ':VERSION'], {
      cwd: root,
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
    }).trim();

    if (!semver.test(version)) {
      throw Error('Committed release version is required.');
    }

    requireGuidedPublicUpgradeReceipt(version, proof);
    requireQuickstartEvidence(root, source, ci, proof, version);
    routed = requireRoutedMetadataEvidence(root, source, ci, proof, version, env);
    requireOperationalCliEvidence(root, source, ci, proof, version);
  }

  requireFirewallCandidate(root, source, ci, proof, execute, version);
  const image = inspect(local);

  if (
    image.Id !== expectedId ||
    image.Config?.Labels?.['org.system-bootstrapper.test-job'] !== String(ci.candidateJobId) ||
    image.Config?.Labels?.['org.opencontainers.image.revision'] !== ci.sourceRevision
  ) {
    throw Error('The accepted image/source/job identity does not match.');
  }

  const wizard = inspect(wizardLocal);

  if (
    !imageId(proof.images.wizard) ||
    wizard.Id !== proof.images.wizard ||
    wizard.Config?.Labels?.['org.system-bootstrapper.test-job'] !== String(ci.candidateJobId) ||
    wizard.Config?.Labels?.['org.opencontainers.image.revision'] !== wizardImageRevision(source) ||
    wizard.Config?.Labels?.['org.system-bootstrapper.source-revision'] !== ci.sourceRevision
  ) {
    throw Error('The accepted Wizard image/source/job identity does not match.');
  }

  if (routed) {
    verifyCandidateBuildLabels(image.Config?.Labels, routed.controller);
    verifyCandidateBuildLabels(wizard.Config?.Labels, routed.wizard);
  }

  if (!env.CI_REGISTRY_USER || !env.CI_REGISTRY_PASSWORD) {
    throw Error('Scoped CI registry credentials are required.');
  }

  const output = path.join(root, 'test-results/successor');
  const roles = [
    { role: 'controller', tag, id: expectedId, repository: ci.registryRepository },
    { role: 'wizard', tag: wizardTag, id: wizard.Id, repository: wizardRepository },
  ] as const;
  let phase: PublicationPhase = 'prepare-registry';
  let auth: string | undefined;
  let aliases: ReturnType<typeof publicationAliases> | undefined;
  let primary: { error: unknown } | undefined;
  const references: Partial<Record<ImageRole, string>> = {};
  try {
    fs.mkdirSync(output, { recursive: true, mode: 0o700 });
    // Keep credentials away from artifacts even if the process is killed.
    auth = fs.mkdtempSync(path.join(os.tmpdir(), 'system-successor-registry-'));
    fs.chmodSync(auth, 0o700);
    const dockerEnv = { ...env, DOCKER_CONFIG: auth };
    const docker = (...args: string[]) => execute('docker', args, { env: dockerEnv });
    aliases = publicationAliases('successor', docker);
    phase = 'registry-login';
    execute(
      'docker',
      ['login', '--username', env.CI_REGISTRY_USER, '--password-stdin', env.CI_REGISTRY!],
      { env: dockerEnv, input: env.CI_REGISTRY_PASSWORD },
    );

    for (const target of roles) {
      phase = `${target.role}-alias`;
      aliases.stage(target.id, target.tag, target.id);
    }

    for (const target of roles) {
      phase = `${target.role}-alias`;

      if (aliases.observe(target.tag) !== target.id) {
        throw new PublicationAliasFailure('successor', 'alias-identity-unverified');
      }

      phase = `${target.role}-push`;
      docker('push', target.tag);
      phase = `${target.role}-readback`;
      const published = inspect(target.tag, dockerEnv);
      const refs = (published.RepoDigests || []).filter(
        (ref) => ref.startsWith(target.repository + '@') && imageId(ref.split('@')[1]),
      );

      if (published.Id !== target.id || refs.length !== 1) {
        throw Error('An immutable published successor reference is required.');
      }

      references[target.role] = refs[0];
    }
  } catch (error) {
    primary = { error };
  }

  const cleanup: CleanupFailure[] = (aliases?.cleanup() ?? []).map(({ reference, error }) => ({
    operation: reference === wizardTag ? 'wizard-alias-cleanup' : 'controller-alias-cleanup',
    error,
  }));

  if (auth) {
    try {
      fs.rmSync(auth, { recursive: true, force: true });
    } catch (error) {
      cleanup.push({ operation: 'registry-auth-cleanup', error });
    }
  }

  if (primary || cleanup.length) {
    throw new SuccessorPublicationFailure(phase, primary, cleanup);
  }

  const receipt: SuccessorRelease = {
    format: 'system-successor-release-v1',
    ...ci,
    ...source,
    imageId: expectedId,
    registryReference: references.controller!,
    candidateEvidenceSha256: sha256(bytes),
    wizardImageId: wizard.Id,
    wizardRegistryReference: references.wizard!,
    candidateEvidencePath: 'test-results/successor/candidate-results.json',
  };
  try {
    // E2E after_script cleanup rewrites its working receipts. Freeze exactly
    // the accepted bytes used here so the uploaded release hash stays valid.
    fs.writeFileSync(path.join(output, 'candidate-results.json'), bytes, { mode: 0o600 });
    fs.writeFileSync(path.join(output, 'release.json'), JSON.stringify(receipt, null, 2) + '\n', {
      mode: 0o600,
    });
    return receipt;
  } catch (error) {
    throw new SuccessorPublicationFailure('write-receipt', { error });
  }
}
