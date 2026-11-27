import fs from 'node:fs';
import path from 'node:path';
import { firewallRequire } from './address';
import { firewallObject } from './policy';
import { parseProof } from '../release/evidence';
import type { CandidateProof, Execute, PublicationContext, SourceIdentity } from '../release/types';

export const firewallStage = 'firewall-native-private-ingress';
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const row = firewallObject(value);

  if (row.format !== 'system-firewall-native-v1' || !checks.every((key) => row[key] === true)) {
    return undefined;
  }

  return { format: row.format, ...Object.fromEntries(checks.map((key) => [key, true])) };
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

  if (!tracked(marker)) {
    firewallRequire(releaseVersion !== '2.1.0', 'firewall-candidate-source-marker-required');
    return;
  }

  const requireWeb = releaseVersion === '2.1.0' || tracked('tests/e2e/firewall-web.js');
  const required: string[] = [
    firewallStage,
    ...(requireWeb ? Object.values(firewallWebStages) : []),
  ];
  const linked = selected.guidedPreviewReceipt;
  const expected = linked?.runId ?? selected.runId;
  firewallRequire(/^[a-f0-9]{24}$/.test(expected), 'firewall-candidate-required-proof-unavailable');
  const file = path.join(root, 'test-results/e2e', expected, 'results.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  firewallRequire(
    stat?.isFile() &&
      !stat.isSymbolicLink() &&
      stat.size <= 8 * 1024 ** 2 &&
      fs.realpathSync(file) === file,
    'firewall-candidate-required-proof-unavailable',
  );
  const original = parseProof(JSON.parse(fs.readFileSync(file, 'utf8')));
  const verifiedStages = original.results.filter((stage) => required.includes(stage.name));
  const identityMatches = (proof: CandidateProof) =>
    proof.sourceRevision === source.sourceRevision &&
    proof.sourceTree === source.sourceTree &&
    proof.sourceLayout === source.sourceLayout &&
    proof.wizardSourceTree === source.wizardSourceTree &&
    proof.ciIdentity?.projectId === ci.projectId &&
    proof.ciIdentity?.pipelineId === ci.pipelineId &&
    proof.ciIdentity?.candidateJobId === ci.candidateJobId;
  firewallRequire(
    identityMatches(selected) &&
      identityMatches(original) &&
      (!linked ||
        (identityMatches(linked) &&
          linked.evidence.recovery?.runId === selected.runId &&
          original.evidence.recovery?.runId === selected.runId)) &&
      original.runId === expected &&
      original.fullAcceptance === true &&
      original.results.every((stage) => stage.status === 'passed') &&
      verifiedStages.length === required.length &&
      verifiedStages.every((stage, index) => stage.name === required[index]) &&
      firewallReceipt(original.evidence.firewallNative),
    'firewall-candidate-required-proof-unavailable',
  );
}
