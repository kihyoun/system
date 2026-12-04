import fs from 'node:fs';
import path from 'node:path';

const historicalVersions = new Set(['1.0.0', '1.1.0', '1.1.1', '1.1.2', '1.1.3', '1.2.0']);
const flatNativeVersions = new Set(['2.0.0', '2.0.1']);
const nestedNativeVersions = new Set(['2.1.0', '2.1.1', '2.2.0']);
export const bootstrapperSourceDirectory = 'apps/bootstrapper';

const sourceFiles = new Map([
  ['package.json', bootstrapperSourceDirectory + '/package.json'],
  ['package-lock.json', bootstrapperSourceDirectory + '/package-lock.json'],
  ['tsconfig.json', bootstrapperSourceDirectory + '/tsconfig.json'],
  ['eslint.config.mjs', bootstrapperSourceDirectory + '/eslint.config.mjs'],
  ['containers/bootstrapper/Dockerfile', bootstrapperSourceDirectory + '/Dockerfile.runtime'],
  ['containers/controller/Dockerfile', bootstrapperSourceDirectory + '/Dockerfile.controller'],
]);

const sourceDirectories = new Map([
  ['src', bootstrapperSourceDirectory + '/src'],
  ['config', 'infrastructure'],
  ['tools', 'infrastructure'],
  ['wizard', 'apps/wizard'],
]);

/** Map the established runtime resource names to tracked source paths. */
export function sourceResourcePath(relative: string): string {
  const file = sourceFiles.get(relative);

  if (file) {
    return file;
  }

  const [first, ...remaining] = relative.split('/');
  const directory = sourceDirectories.get(first);
  return directory ? [directory, ...remaining].join('/') : relative;
}

/** Recognize a source checkout independently of its currently staged package version. */
export function hasNestedSource(checkout: string): boolean {
  return (
    fs
      .lstatSync(path.join(checkout, bootstrapperSourceDirectory, 'package.json'), {
        throwIfNoEntry: false,
      })
      ?.isFile() === true
  );
}

/** Locate a source resource in a current, older, or projected runtime tree. */
export function checkoutResource(checkout: string, relative: string): string {
  return path.join(checkout, hasNestedSource(checkout) ? sourceResourcePath(relative) : relative);
}

/** Only explicitly supported releases define a source checkout layout. */
export function releaseLayout(version: string): 'historical' | 'native' | undefined {
  if (flatNativeVersions.has(version) || nestedNativeVersions.has(version)) {
    return 'native';
  }

  if (historicalVersions.has(version)) {
    return 'historical';
  }

  return undefined;
}

function selectedLayout(root: string) {
  const version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  const layout = releaseLayout(version);

  if (!layout) {
    throw Error('unsupported-checkout-layout-version');
  }

  const configuration =
    layout === 'historical'
      ? ''
      : nestedNativeVersions.has(version) || hasNestedSource(root)
        ? 'infrastructure'
        : 'config';
  return { layout, configuration };
}

/** Select the declared layout of this exact checkout. */
export function checkoutLayout(root: string): 'historical' | 'native' {
  return selectedLayout(root).layout;
}

export function checkoutConfiguration(
  root: string,
  component: 'system' | 'gitlab',
  ...parts: string[]
): string {
  const { configuration } = selectedLayout(root);
  return path.join(root, configuration, component, ...parts);
}

export function checkoutUpgradeGraph(root: string): string {
  const { configuration, layout } = selectedLayout(root);
  const directory = layout === 'historical' ? 'bootstrapper' : path.join(configuration, 'releases');
  return path.join(root, directory, 'upgrade-paths.json');
}
