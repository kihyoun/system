import { cleanupAuthority } from './authority';

export const testProjectLabel = 'org.system-bootstrapper.test-project';
export const testJobLabel = 'org.system-bootstrapper.test-job';
export const testKindLabel = 'org.system-bootstrapper.test-kind';
export const cleanupAuthorityLabel = 'org.system-bootstrapper.cleanup-authority';
export const testRunLabel = 'com.system-bootstrapper.test-run';

export function cleanupAuthorityLabelArgs(env: NodeJS.ProcessEnv): string[] {
  return ['--label', `${cleanupAuthorityLabel}=${cleanupAuthority(env)}`];
}

export const decimalId = /^[1-9][0-9]{0,19}$/;
export const containerId = /^[a-f0-9]{64}$/;
export const imageId = /^sha256:[a-f0-9]{64}$/;
export const candidateName = /^system-candidate-([a-f0-9]{24})$/;
export const legacyRunnerCacheName =
  /^runner-[a-z0-9-]+-project-([1-9][0-9]{0,19})-concurrent-[0-9]+-cache-[a-f0-9]{32}$/;
export const runnerCacheName =
  /^runner-[a-f0-9]{32}-cache-3c3f060a0374fc8bc39395164f415a70(-protected)?$/;

const jobContainer =
  /^system-(documentation|codeql|tests|wizard-browser|candidate-check)-([1-9][0-9]{0,19})-([1-9][0-9]{0,19})$/;
const jobImage =
  /^system-(codeql|component-tests|wizard-browser|wizard-standalone|candidate|platform-candidate|platform-wizard|platform-firewall):ci-([1-9][0-9]{0,19})-([1-9][0-9]{0,19})$/;

const producerKinds: Record<string, string> = {
  tests: 'isolated',
  'component-tests': 'isolated',
  'wizard-browser': 'wizard-browser',
  'wizard-standalone': 'wizard-browser',
  'candidate-check': 'candidate-image',
  candidate: 'candidate-image',
  'platform-candidate': 'platform',
  'platform-wizard': 'platform',
  'platform-firewall': 'platform',
};

export interface JobDockerName {
  source: string;
  projectId: string;
  jobId: string;
}

export function jobDockerName(
  kind: 'container' | 'image',
  name: string,
): JobDockerName | undefined {
  const match = (kind === 'container' ? jobContainer : jobImage).exec(name);

  if (!match) {
    return undefined;
  }

  const [, source, projectId, jobId] = match;
  return { source, projectId, jobId };
}

export type DockerLabels = Readonly<Record<string, string>>;

export function provesJobOwner(identity: JobDockerName, labels: DockerLabels): boolean {
  const { source, projectId, jobId } = identity;

  if (source === 'codeql' || source === 'documentation') {
    return labels[`org.system-bootstrapper.${source}-job`] === `${projectId}:${jobId}`;
  }

  return (
    labels[testProjectLabel] === projectId &&
    labels[testJobLabel] === jobId &&
    labels[testKindLabel] === producerKinds[source]
  );
}

export function hasProtectedLabel(labels: DockerLabels): boolean {
  return Object.keys(labels).some(
    (key) =>
      key.startsWith('com.docker.compose.') ||
      key === 'system-bootstrapper.application' ||
      key === 'org.system-bootstrapper.storage-operation' ||
      key === 'org.system-bootstrapper.ci.build-cache' ||
      /(?:^|[.-])(?:keep|protect(?:ed)?|persistent|production|recovery|seed|rollback|release|publication)(?:$|[.-])/i.test(
        key,
      ),
  );
}
