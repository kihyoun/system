import {
  isMonorepoSourceLayout,
  sourceWizardPath,
  sourceWizardPaths,
} from '../../common/runtime/sourceLayout';
import type { Execute, SourceIdentity, WizardSourceIdentity } from './types';
export const revision = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export const imageId = (value: unknown): value is string =>
  typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
export const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('A release object is required.');
  }

  return value as Record<string, unknown>;
}
/** The discriminator is authoritative: historical commits are never reinterpreted. */
export function readSourceIdentity(value: unknown): SourceIdentity {
  const row = record(value);

  if (!revision(row.sourceRevision) || !revision(row.sourceTree)) {
    throw Error('Invalid release source identity.');
  }

  if (row.sourceLayout === undefined) {
    if (!revision(row.wizardRevision) || row.wizardSourceTree !== undefined) {
      throw Error('Historical Wizard commit is required.');
    }

    return {
      sourceRevision: row.sourceRevision,
      sourceTree: row.sourceTree,
      wizardRevision: row.wizardRevision,
    };
  }

  if (
    !isMonorepoSourceLayout(row.sourceLayout) ||
    !revision(row.wizardSourceTree) ||
    row.wizardRevision !== undefined
  ) {
    throw Error('Explicit monorepo Wizard tree identity is required.');
  }

  return {
    sourceLayout: row.sourceLayout,
    sourceRevision: row.sourceRevision,
    sourceTree: row.sourceTree,
    wizardSourceTree: row.wizardSourceTree,
  };
}
/** Consume the complete git ls-tree result for both possible Wizard paths. */
export function readTrackedWizardSource(entry: string): WizardSourceIdentity {
  const legacy = /^160000 commit ([a-f0-9]{40})\twizard$/.exec(entry);

  if (legacy) {
    return { wizardRevision: legacy[1] };
  }

  const tree = /^040000 tree ([a-f0-9]{40})\t(wizard|apps\/wizard)$/.exec(entry);

  if (!tree) {
    throw Error('A single tracked Wizard source tree or historical gitlink is required.');
  }

  return {
    sourceLayout: tree[2] === sourceWizardPaths[0] ? 'system-monorepo-v1' : 'system-monorepo-v2',
    wizardSourceTree: tree[1],
  };
}

/** Select the regular Wizard tree from GitLab's exact-commit directory rows. */
export function readGitlabWizardSource(
  rows: Record<string, unknown>[],
): Extract<WizardSourceIdentity, { sourceLayout: string }> {
  const candidates = rows.filter(
    (row) => row.path === sourceWizardPaths[0] || row.path === sourceWizardPaths[1],
  );
  const row = candidates[0];

  if (
    candidates.length !== 1 ||
    row.type !== 'tree' ||
    row.mode !== '040000' ||
    !revision(row.id)
  ) {
    throw Error('A single regular GitLab Wizard tree is required.');
  }

  return {
    sourceLayout: row.path === sourceWizardPaths[0] ? 'system-monorepo-v1' : 'system-monorepo-v2',
    wizardSourceTree: row.id,
  };
}

export function wizardTreeEntry(source: SourceIdentity): string {
  const filename = sourceWizardPath(source.sourceLayout);
  return (
    (source.sourceLayout === undefined
      ? '160000 commit ' + source.wizardRevision
      : '040000 tree ' + source.wizardSourceTree) +
    '\t' +
    filename
  );
}

export function checkoutIdentity(
  root: string,
  expectedRevision: string,
  execute: Execute,
): SourceIdentity {
  const git = (...args: string[]) =>
    execute('git', args, { cwd: root, env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } });
  const sourceRevision = git('rev-parse', 'HEAD');
  const sourceTree = git('rev-parse', 'HEAD^{tree}');

  if (sourceRevision !== expectedRevision || !revision(sourceRevision) || !revision(sourceTree)) {
    throw Error('Publication checkout/source mismatch.');
  }

  const wizard = readTrackedWizardSource(git('ls-tree', 'HEAD', ...sourceWizardPaths));
  return wizard.sourceLayout === undefined
    ? { sourceRevision, sourceTree, wizardRevision: wizard.wizardRevision }
    : {
        sourceLayout: wizard.sourceLayout,
        sourceRevision,
        sourceTree,
        wizardSourceTree: wizard.wizardSourceTree,
      };
}

export function wizardImageRevision(source: SourceIdentity): string {
  return source.sourceLayout === undefined ? source.wizardRevision : source.sourceRevision;
}

export function verifyCheckout(source: SourceIdentity, root: string, execute: Execute): void {
  const actual = checkoutIdentity(root, source.sourceRevision, execute);

  if (JSON.stringify(actual) !== JSON.stringify(readSourceIdentity(source))) {
    throw Error('Publication checkout must match the accepted source and Wizard identity.');
  }
}
