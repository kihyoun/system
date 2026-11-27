import fs from 'node:fs';
import path from 'node:path';
import { sourceCheckoutRoot } from './installationPaths';
import { nativeProcess } from './process';
import { productVersion } from './productVersion';

export function embeddedControllerVersion(root = sourceCheckoutRoot()): string | null {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(
      path.join(root, 'VERSION'),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    const stat = fs.fstatSync(descriptor);

    if (!stat.isFile() || stat.size > 128) {
      return null;
    }

    return productVersion(fs.readFileSync(descriptor, 'utf8'));
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) {
      fs.closeSync(descriptor);
    }
  }
}

const controllerName = 'system_bootstrapper_1';
const controllerIdentity =
  '{{if and .State.Running (eq .Name "/system_bootstrapper_1") ' +
  '(eq (index .Config.Labels "com.docker.compose.project") "system") ' +
  '(eq (index .Config.Labels "com.docker.compose.service") "bootstrapper") ' +
  '(eq (index .Config.Labels "com.docker.compose.container-number") "1")}}' +
  '{{.Id}} {{.Image}}{{end}}';
type DockerInspect = (args: string[]) => string;
const inspectDocker: DockerInspect = (args) => {
  const env = { ...process.env };
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) {
    delete env[key];
  }
  return nativeProcess.run('docker', ['--host=unix:///var/run/docker.sock', ...args], {
    env,
    timeout: 3000,
    maxBuffer: 4096,
  }).stdout;
};

export function runningControllerVersion(inspect = inspectDocker): string | null {
  try {
    const identify = () =>
      inspect(['container', 'inspect', '--format', controllerIdentity, controllerName]).trim();
    const identity = identify();
    const ids = /^[a-f0-9]{64} (sha256:[a-f0-9]{64})$/.exec(identity);

    if (!ids) {
      return null;
    }

    const details = JSON.parse(
      inspect([
        'image',
        'inspect',
        '--format',
        '{"id":{{json .Id}},"version":{{json (index .Config.Labels "org.opencontainers.image.version")}}}',
        ids[1],
      ]),
    ) as { id?: unknown; version?: unknown } | null;

    if (
      details?.id !== ids[1] ||
      typeof details.version !== 'string' ||
      productVersion(details.version) !== details.version ||
      identify() !== identity
    ) {
      return null;
    }

    return details.version;
  } catch {
    return null;
  }
}
