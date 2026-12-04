import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { accepted, decoded, hash, row, type EvidenceReader } from './evidenceCommon';

const ciPath = '.gitlab-ci.yml';
const betaTemplate = '.wizard-beta';
const timingOverrides = ['<<', 'include', 'rules', 'only', 'except', 'when', 'start_in'];
const ruleKeys = ['if', 'changes', 'exists', 'allow_failure', 'needs', 'variables', 'when'];

function literal(node: unknown) {
  accepted(isScalar(node) && !node.tag && typeof node.value === 'string');
  return node.value;
}

function mapping(node: unknown) {
  accepted(isMap(node) && !node.tag);
  const keys = node.items.map(({ key }) => literal(key));
  accepted(keys.length === new Set(keys).size && !keys.includes('<<'));
  return node;
}

/** GitLab's manualJob metadata also recognizes delayed jobs. Check every possible rule. */
export async function verifyManualBetaJob(
  reader: EvidenceReader,
  projectPrefix: string,
  sourceCommit: string,
  jobName: string,
) {
  const file = row(
    await reader.get(projectPrefix + 'repository/files/' + ciPath + '?ref=' + sourceCommit),
  );
  const bytes = decoded(file.content);
  const yaml = bytes.toString('utf8');
  accepted(
    bytes.length > 0 &&
      bytes.length <= 256 * 1024 &&
      bytes.equals(Buffer.from(yaml)) &&
      file.file_path === ciPath &&
      file.commit_id === sourceCommit &&
      file.encoding === 'base64' &&
      file.content_sha256 === hash(bytes),
  );
  // Inspect syntax nodes without expanding aliases or requiring unrelated jobs
  // to share the same structure as the Beta definitions.
  const document = parseDocument(yaml, { uniqueKeys: true, merge: false, version: '1.1' });
  accepted(document.errors.length === 0);
  const config = mapping(document.contents);
  accepted(!config.has('include'));

  if (config.has('default')) {
    const defaults = mapping(config.get('default', true));
    accepted(![...timingOverrides, 'extends'].some((key) => defaults.has(key)));
  }

  const job = mapping(config.get(jobName, true));
  accepted(
    literal(job.get('extends', true)) === betaTemplate &&
      !timingOverrides.some((key) => job.has(key)),
  );
  const template = mapping(config.get(betaTemplate, true));
  accepted(![...timingOverrides, 'extends'].some((key) => key !== 'rules' && template.has(key)));
  const rules = template.get('rules', true);
  accepted(isSeq(rules) && !rules.tag && rules.items.length > 0 && rules.items.length <= 50);
  const timing = rules.items.map((entry) => {
    const rule = mapping(entry);
    accepted(rule.items.every(({ key }) => ruleKeys.includes(literal(key))));
    return literal(rule.get('when', true));
  });
  accepted(
    timing.includes('manual') && timing.every((value) => ['manual', 'never'].includes(value)),
  );
}
