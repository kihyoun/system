import fs from 'node:fs';
import path from 'node:path';
import { parseProof } from './evidence';
import type { CandidateProof, PublicationContext, SourceIdentity } from './types';

/** Locate the host that started this candidate, including a restore into a second run. */
export function originalCandidateProof(
  root: string,
  source: SourceIdentity,
  ci: PublicationContext,
  selected: CandidateProof,
): CandidateProof | undefined {
  const linked = selected.guidedPreviewReceipt;
  const expected = linked?.runId ?? selected.runId;

  if (!/^[a-f0-9]{24}$/.test(expected)) {
    return undefined;
  }

  const file = path.join(root, 'test-results/e2e', expected, 'results.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });

  if (!stat?.isFile() || stat.size > 8 * 1024 ** 2 || fs.realpathSync(file) !== file) {
    return undefined;
  }

  const original = parseProof(JSON.parse(fs.readFileSync(file, 'utf8')));
  const matches = (proof: CandidateProof) =>
    proof.sourceRevision === source.sourceRevision &&
    proof.sourceTree === source.sourceTree &&
    proof.sourceLayout === source.sourceLayout &&
    proof.wizardSourceTree === source.wizardSourceTree &&
    proof.ciIdentity?.projectId === ci.projectId &&
    proof.ciIdentity?.pipelineId === ci.pipelineId &&
    proof.ciIdentity?.candidateJobId === ci.candidateJobId;

  if (
    matches(selected) &&
    matches(original) &&
    (!linked ||
      (matches(linked) &&
        linked.evidence.recovery?.runId === selected.runId &&
        original.evidence.recovery?.runId === selected.runId)) &&
    original.runId === expected &&
    original.fullAcceptance === true &&
    original.results.every((stage) => stage.status === 'passed')
  ) {
    return original;
  }
}
