export type MonorepoSourceLayout = 'system-monorepo-v1' | 'system-monorepo-v2';

export const sourceWizardPaths = ['wizard', 'apps/wizard'] as const;

export function isMonorepoSourceLayout(value: unknown): value is MonorepoSourceLayout {
  return value === 'system-monorepo-v1' || value === 'system-monorepo-v2';
}

/** The omitted discriminator denotes the historical root Gitlink. */
export function sourceWizardPath(
  layout?: MonorepoSourceLayout,
): (typeof sourceWizardPaths)[number] {
  switch (layout) {
    case undefined:
    case 'system-monorepo-v1':
      return sourceWizardPaths[0];
    case 'system-monorepo-v2':
      return sourceWizardPaths[1];
    default:
      throw Error('Unknown System source layout.');
  }
}
