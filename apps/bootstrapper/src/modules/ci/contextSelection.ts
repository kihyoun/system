import { publicPackagePayload } from '../../common/publicPayload';
import { sourceResourcePath } from '../../common/runtime/checkoutLayout';
import {
  isMonorepoSourceLayout,
  sourceWizardPath,
  type MonorepoSourceLayout,
} from '../../common/runtime/sourceLayout';

export const snapshotPath = 'assets/wizard-source/snapshot.json';
const credentialsSource = 'src/modules/mirror/credentials.service.ts';
const initialTools = ['tools/quickstart/quickstart.sh', 'tools/gitlab/bootstrap-token.rb'];
const packageFiles = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'eslint.config.mjs',
  '.prettierrc',
  '.prettierignore',
  'LICENSE',
  'README.md',
  'VERSION',
];
const privateName =
  /(^|\/)(private\.env|\.docker\.env|\.env(?:\.[^/]+)?|credentials(?:\.[^/]+)?|bootstrapper\.json|bootstrapper\.zip|bootstrapper_initial_root_password)$/;
const excludedTest = /(^|\/)(node_modules|dist|test-results|\.test-context|\.projects\.env)(\/|$)/;
const excludedCandidate =
  /(^|\/)(node_modules|dist|test-results|\.test-context|\.candidate-context|\.projects\.env|\.hosts|seed|ssl)(\/|$)/;
const excludedCodeql =
  /(^|\/)(node_modules|dist|test-results|\.test-context|\.candidate-context|\.codeql-context|\.projects\.env)(\/|$)/;
export const runtimeDockerfile = 'containers/bootstrapper/Dockerfile';
export const controllerDockerfile = 'containers/controller/Dockerfile';
const firewallCandidateFixtures = [
  'tests/firewall/namespace.js',
  'tests/firewall/legacyFixture.js',
  'tests/firewall/prepare-guest.js',
  'tests/firewall/systemd-guest.js',
  'tests/firewall/systemd-workflow.js',
] as const;

export class MissingFirewallFixture extends Error {
  constructor(readonly fixture: (typeof firewallCandidateFixtures)[number]) {
    super('firewall-native-fixture-required: ' + fixture);
  }
}

export function contextSourcePath(layout: MonorepoSourceLayout | undefined, name: string): string {
  return layout === 'system-monorepo-v2' ? sourceResourcePath(name) : name;
}

export function requireCandidateFirewall(files: string[], layoutValue: unknown): boolean {
  const layout = committedSourceLayout(layoutValue);

  if (!files.includes(contextSourcePath(layout, 'src/modules/firewall/rules.ts'))) {
    return false;
  }

  for (const fixture of firewallCandidateFixtures) {
    if (!files.includes(fixture)) {
      throw new MissingFirewallFixture(fixture);
    }
  }

  return true;
}

function sourcePath(name: string): boolean {
  return (
    /^[A-Za-z0-9._/-]+$/.test(name) &&
    !name.split('/').some((part) => part === '..' || part === '.git')
  );
}

function publicFile(
  name: string,
  layout: MonorepoSourceLayout | undefined,
  excluded: RegExp,
  publicTestCa = false,
): boolean {
  return (
    sourcePath(name) &&
    name !== snapshotPath &&
    !excluded.test(name) &&
    (name === contextSourcePath(layout, credentialsSource) || !privateName.test(name)) &&
    ((publicTestCa && name === 'tests/e2e/acme-fixture/pebble.minica.pem') ||
      !/\.(key|pem|p12|pfx)$/.test(name))
  );
}

export function committedSourceLayout(value: unknown): MonorepoSourceLayout | undefined {
  if (value === undefined || isMonorepoSourceLayout(value)) {
    return value;
  }

  throw Error('Unsupported committed context source layout.');
}

export function contextSelection(layoutValue: unknown) {
  const layout = committedSourceLayout(layoutValue);
  const physical = (name: string) => contextSourcePath(layout, name);
  const wizard = sourceWizardPath(layout);
  const legacy = layout !== 'system-monorepo-v2';
  const bootstrapperSource = physical('src/');
  const committedPayload = publicPackagePayload.map(physical);
  const nonWizardPayload = new Set(
    committedPayload.filter((name) => !name.startsWith(wizard + '/')),
  );
  const tooling = new Set(initialTools.map(physical));
  const controls = new Set(packageFiles.map(physical));

  if (!legacy) {
    controls.add('apps/bootstrapper/.prettierignore');
  }

  const isConfiguration = (name: string) =>
    legacy ? name.startsWith('config/') : name.startsWith('infrastructure/');
  const isDockerfile = (name: string) =>
    legacy
      ? name.startsWith('containers/')
      : [physical(runtimeDockerfile), physical(controllerDockerfile)].includes(name);
  const operationInputs = (name: string) =>
    name.startsWith(bootstrapperSource) || isConfiguration(name) || isDockerfile(name);
  const includedTest = (name: string) => {
    if (nonWizardPayload.has(name) || tooling.has(name)) {
      return true;
    }

    if (!publicFile(name, layout, excludedTest, true)) {
      return false;
    }

    return (
      operationInputs(name) ||
      ['templates/', 'assets/', 'tests/'].some((prefix) => name.startsWith(prefix)) ||
      /^docs\/[A-Za-z0-9_.\/-]+\.(?:md|png|jpg|jpeg|svg)$/.test(name) ||
      [
        'docs/wizard-docs-catalog.json',
        'Prepare-Host.md',
        'overview.png',
        'gitlab-runner/README.md',
        'bootstrapper/README.md',
        'renovate.json',
        '.gitlab-ci.yml',
      ].includes(name) ||
      (!legacy && name === '.dockerignore') ||
      controls.has(name)
    );
  };
  const includedCandidate = (name: string) => {
    if (nonWizardPayload.has(name) || tooling.has(name)) {
      return true;
    }

    if (!publicFile(name, layout, excludedCandidate)) {
      return false;
    }

    if (
      !(
        name.startsWith(bootstrapperSource + 'modules/configuration/') &&
        /^[^/]+\.ts$/.test(name.slice((bootstrapperSource + 'modules/configuration/').length))
      ) &&
      /(^|\/)configuration(\/|$)/.test(name)
    ) {
      return false;
    }

    return (
      operationInputs(name) ||
      name.startsWith('templates/') ||
      name.startsWith('assets/') ||
      controls.has(name) ||
      [
        '.dockerignore',
        'tests/e2e/acme-host-runtime.js',
        'tests/e2e/cleanup-native-fixture.js',
        ...firewallCandidateFixtures,
      ].includes(name)
    );
  };

  return {
    physical,
    wizard,
    bootstrapperSource,
    committedPayload,
    includedTest,
    includedCandidate,
    includedCodeql: (name: string) =>
      nonWizardPayload.has(name) || publicFile(name, layout, excludedCodeql, true),
    includedRuntime: (name: string) =>
      committedPayload.includes(name) ||
      [physical('wizard/LICENSE'), physical('wizard/README.md')].includes(name) ||
      tooling.has(name) ||
      (publicFile(name, layout, excludedCandidate) &&
        (operationInputs(name) ||
          controls.has(name) ||
          name.startsWith('templates/') ||
          name === '.dockerignore')),
    browserOperationInput: (name: string) =>
      (name.startsWith(bootstrapperSource) && /\.[cm]?ts$/.test(name)) ||
      isConfiguration(name) ||
      ['package.json', 'package-lock.json', 'tsconfig.json'].some(
        (file) => physical(file) === name,
      ),
  };
}
