import fs from 'node:fs';
import path from 'node:path';
import { firewallRequire } from './address';
import { firewallObject } from './policy';

export const firewallStage = 'firewall-native-private-ingress';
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

/** Historical source is unchanged. The current feature requires a real proof from its own CI job. */
export function requireFirewallCandidate(
  root: string,
  projectId: number,
  candidateJobId: number,
  revision: string,
) {
  if (
    !fs.lstatSync(path.join(root, 'apps/bootstrapper/src/modules/firewall/rules.ts'), {
      throwIfNoEntry: false,
    })
  ) {
    return;
  }

  const directory = path.join(root, 'test-results/e2e');
  const receipts = fs
    .readdirSync(directory)
    .filter((name) => /^[a-f0-9]{24}$/.test(name))
    .flatMap((name) => {
      const file = path.join(directory, name, 'results.json');
      const stat = fs.lstatSync(file);
      firewallRequire(
        stat.isFile() &&
          !stat.isSymbolicLink() &&
          stat.size <= 8 * 1024 ** 2 &&
          fs.realpathSync(file) === file,
        'firewall-candidate-receipt-path-invalid',
      );
      const proof = firewallObject(JSON.parse(fs.readFileSync(file, 'utf8')));

      if (
        proof.runId !== name ||
        proof.sourceRevision !== revision ||
        proof.fullAcceptance !== true ||
        !Array.isArray(proof.results) ||
        !proof.ciIdentity ||
        !proof.evidence
      ) {
        return [];
      }

      const ci = firewallObject(proof.ciIdentity),
        evidence = firewallObject(proof.evidence);
      const stages = proof.results.filter((row) => {
        const stage = firewallObject(row);
        return stage.name === firewallStage && stage.status === 'passed';
      });
      return ci.projectId === projectId &&
        ci.candidateJobId === candidateJobId &&
        stages.length === 1 &&
        firewallReceipt(evidence.firewallNative)
        ? [proof.runId]
        : [];
    });
  firewallRequire(receipts.length === 1, 'firewall-candidate-required-proof-unavailable');
}
