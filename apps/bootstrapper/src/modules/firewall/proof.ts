import { firewallRequire } from './address';
import { firewallObject } from './policy';
import { originalCandidateProof } from '../release/originalCandidateProof';
import { guidedPublicUpgradeRoute } from '../release/publicUpgradeEvidence';
import type { CandidateProof, Execute, PublicationContext, SourceIdentity } from '../release/types';

export const firewallStage = 'firewall-native-private-ingress';
export const firewallHostStage = 'firewall-native-host-reboot';
export const firewallWebStages = {
  https: 'firewall-candidate-https-dns-hairpin',
  active: 'firewall-candidate-rules-active-through-ci',
  cleanup: 'firewall-candidate-rules-cleanup',
} as const;
const checks = [
  'dualStack',
  'preDnat',
  'repliesAndDhcp',
  'selfExemption',
  'originalBanExpiry',
  'whitelistIsolation',
  'localOriginBlocked',
  'migrationRollback',
] as const;

export function firewallReceipt(value: unknown) {
  return validatedFirewallReceipt(value, 'system-firewall-native-v1', checks);
}

const hostChecks = [
  'freshSshGuard',
  'nativeUfw',
  'nativeFail2Ban',
  'successorRuntime',
  'rejectedRuntimeRolledBack',
  'restarted',
  'rebooted',
  'originalBanExpiry',
  'whitelistPreserved',
  'permittedHealth',
  'timerContention',
] as const;

export function firewallHostReceipt(value: unknown) {
  return validatedFirewallReceipt(value, 'system-firewall-host-reboot-v1', hostChecks);
}

function validatedFirewallReceipt(
  value: unknown,
  format: string,
  requiredFields: readonly string[],
) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const row = firewallObject(value);

  if (row.format !== format || !requiredFields.every((key) => row[key] === true)) {
    return undefined;
  }

  return { format: row.format, ...Object.fromEntries(requiredFields.map((key) => [key, true])) };
}

/** Require the kernel proof of the accepted original host, using its committed source feature. */
export function requireFirewallCandidate(
  root: string,
  source: SourceIdentity,
  ci: PublicationContext,
  selected: CandidateProof,
  execute: Execute,
  releaseVersion?: string,
): void {
  const tracked = (marker: string) => {
    const feature = execute('git', [
      '--no-replace-objects',
      '-C',
      root,
      'ls-tree',
      '--full-tree',
      source.sourceRevision,
      '--',
      marker,
    ]).trim();

    if (!feature) {
      return false;
    }

    const entry = /^100644 blob [a-f0-9]{40}\t(.+)$/.exec(feature);
    firewallRequire(entry?.[1] === marker, 'firewall-candidate-source-marker-invalid');
    return true;
  };
  const marker =
    (source.sourceLayout === 'system-monorepo-v2' ? 'apps/bootstrapper/' : '') +
    'src/modules/firewall/rules.ts';

  const requiredForRelease = guidedPublicUpgradeRoute(releaseVersion) !== undefined;

  if (!tracked(marker)) {
    firewallRequire(!requiredForRelease, 'firewall-candidate-source-marker-required');
    return;
  }

  const requireWeb = requiredForRelease || tracked('tests/e2e/firewall-web.js');
  const requireHost = requiredForRelease || tracked('tests/firewall/systemd-guest.js');
  const required: string[] = [
    firewallStage,
    ...(requireHost ? [firewallHostStage] : []),
    ...(requireWeb ? Object.values(firewallWebStages) : []),
  ];
  const original = originalCandidateProof(root, source, ci, selected);
  firewallRequire(original, 'firewall-candidate-required-proof-unavailable');
  const verifiedStages = original.results.filter((stage) => required.includes(stage.name));
  firewallRequire(
    verifiedStages.length === required.length &&
      verifiedStages.every((stage, index) => stage.name === required[index]) &&
      firewallReceipt(original.evidence.firewallNative) &&
      (!requireHost || firewallHostReceipt(original.evidence.firewallHost)),
    'firewall-candidate-required-proof-unavailable',
  );
}
