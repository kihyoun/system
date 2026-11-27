import { ManagedChildFailure, type LifecycleProcess } from '../../common/runtime/managedChild';
import {
  candidateName,
  containerId,
  imageId,
  jobDockerName,
  legacyRunnerCacheName,
  runnerCacheName,
  type DockerLabels,
} from './dockerOwnership';
import type { CleanupContext, CleanupScope } from './types';

type JsonObject = Record<string, unknown>;

export function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return value as JsonObject;
}

function optionalObject(value: unknown): JsonObject {
  return value === null ? {} : object(value);
}

function str(value: unknown): string {
  if (typeof value !== 'string') {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return value;
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return value;
}

function array(value: unknown): unknown[] {
  if (value === null) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return value;
}

function labels(value: unknown): DockerLabels {
  return Object.fromEntries(
    Object.entries(optionalObject(value)).map(([key, value]) => [key, str(value)]),
  );
}

function date(value: unknown): string | undefined {
  const milliseconds = Date.parse(str(value));
  return Number.isFinite(milliseconds) ? str(value) : undefined;
}

interface DockerObject {
  id: string;
  name: string;
  createdAt: string | undefined;
  labels: DockerLabels;
}

interface DockerMount {
  type: string;
  name: string;
  source: string;
  destination: string;
}

export interface DockerContainer extends DockerObject {
  image: string;
  imageReferences: string[];
  status: string;
  running: boolean;
  paused: boolean;
  restarting: boolean;
  mounts: DockerMount[];
  networks: { name: string; id: string }[];
  containerReferences: string[];
  networkMode: string;
  portsPublished: boolean;
  privileged: boolean;
  restartPolicy: string;
}

export interface DockerImage extends DockerObject {
  tags: string[];
  digests: string[];
  size: number | undefined;
}

export interface DockerVolume extends DockerObject {
  driver: string;
  scope: string;
  mountpoint: string;
  hasOptions: boolean;
}

export interface DockerNetwork extends DockerObject {
  driver: string;
  scope: string;
  endpoints: string[];
  ingress: boolean;
  attachable: boolean;
}

export interface DockerSnapshot {
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}

type DockerKind = 'container' | 'image' | 'volume' | 'network';

class DockerInventoryChanged extends Error {}

const listIdentifiers: Record<DockerKind, string[]> = {
  container: ['container', 'ls', '--all', '--quiet', '--no-trunc'],
  image: ['image', 'ls', '--all', '--quiet', '--no-trunc'],
  network: ['network', 'ls', '--quiet', '--no-trunc'],
  volume: ['volume', 'ls', '--quiet'],
};

const fields: Record<DockerKind, Record<string, string>> = {
  container: {
    id: '.Id',
    name: '.Name',
    created: '.Created',
    labels: '.Config.Labels',
    image: '.Image',
    imageReference: '.Config.Image',
    // Docker omits Mounts when a container has no API-configured mounts.
    configuredMounts: '(index .HostConfig "Mounts")',
    status: '.State.Status',
    running: '.State.Running',
    paused: '.State.Paused',
    restarting: '.State.Restarting',
    mounts: '.Mounts',
    networks: '.NetworkSettings.Networks',
    networkMode: '.HostConfig.NetworkMode',
    pidMode: '.HostConfig.PidMode',
    ipcMode: '.HostConfig.IpcMode',
    volumesFrom: '.HostConfig.VolumesFrom',
    links: '.HostConfig.Links',
    ports: '.HostConfig.PortBindings',
    privileged: '.HostConfig.Privileged',
    restartPolicy: '.HostConfig.RestartPolicy.Name',
  },
  image: {
    id: '.Id',
    created: '.Created',
    labels: '.Config.Labels',
    tags: '.RepoTags',
    digests: '.RepoDigests',
    size: '.Size',
  },
  volume: {
    name: '.Name',
    created: '.CreatedAt',
    labels: '.Labels',
    driver: '.Driver',
    scope: '.Scope',
    mountpoint: '.Mountpoint',
    options: '.Options',
  },
  network: {
    id: '.Id',
    name: '.Name',
    created: '.Created',
    labels: '.Labels',
    driver: '.Driver',
    scope: '.Scope',
    endpoints: '.Containers',
    ingress: '.Ingress',
    attachable: '.Attachable',
  },
};

function format(kind: DockerKind): string {
  return (
    '{' +
    Object.entries(fields[kind])
      .map(([name, field]) => `"${name}":{{json ${field}}}`)
      .join(',') +
    '}'
  );
}

function decode(line: string): JsonObject {
  try {
    return object(JSON.parse(line));
  } catch {
    throw Error('docker-cleanup-inventory-invalid');
  }
}

function lines(output: string): string[] {
  return output.split('\n').filter(Boolean);
}

function listed(output: string, valid: RegExp): string[] {
  const values = lines(output);

  if (!values.every((value) => valid.test(value)) || values.length !== new Set(values).size) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return values;
}

function objectFields(row: JsonObject, name: string, id: string): DockerObject {
  return { id, name, createdAt: date(row.created), labels: labels(row.labels) };
}

function container(row: JsonObject): DockerContainer {
  const name = str(row.name);
  const id = str(row.id);
  const image = str(row.image);

  if (!name.startsWith('/') || !containerId.test(id) || !imageId.test(image)) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  const networkMode = str(row.networkMode);
  const containerReferences = [
    ...[networkMode, str(row.pidMode), str(row.ipcMode)]
      .filter((value) => value.startsWith('container:'))
      .map((value) => value.slice('container:'.length)),
    ...[...array(row.volumesFrom), ...array(row.links)].map((value) => str(value).split(':')[0]),
  ];

  if (containerReferences.some((reference) => !reference || reference === '/')) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return {
    ...objectFields(row, name.slice(1), id),
    image,
    imageReferences: [
      str(row.imageReference),
      ...array(row.configuredMounts)
        .map(object)
        .filter((mount) => mount.Type === 'image')
        .map((mount) => str(mount.Source)),
    ],
    status: str(row.status),
    running: bool(row.running),
    paused: bool(row.paused),
    restarting: bool(row.restarting),
    mounts: array(row.mounts).map((item) => {
      const mount = object(item);
      return {
        type: str(mount.Type),
        name: mount.Name === undefined ? '' : str(mount.Name),
        source: str(mount.Source),
        destination: str(mount.Destination),
      };
    }),
    networks: Object.entries(optionalObject(row.networks)).map(([name, endpoint]) => ({
      name,
      id: str(object(endpoint).NetworkID),
    })),
    containerReferences,
    networkMode,
    portsPublished: Object.keys(optionalObject(row.ports)).length !== 0,
    privileged: bool(row.privileged),
    restartPolicy: str(row.restartPolicy),
  };
}

function image(row: JsonObject): DockerImage {
  const id = str(row.id);

  if (!imageId.test(id)) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return {
    ...objectFields(row, '', id),
    tags: array(row.tags).map(str),
    digests: array(row.digests).map(str),
    size:
      typeof row.size === 'number' && Number.isSafeInteger(row.size) && row.size >= 0
        ? row.size
        : undefined,
  };
}

function volume(row: JsonObject): DockerVolume {
  const name = str(row.name);
  return {
    ...objectFields(row, name, name),
    driver: str(row.driver),
    scope: str(row.scope),
    mountpoint: str(row.mountpoint),
    hasOptions: Object.keys(optionalObject(row.options)).length !== 0,
  };
}

function network(row: JsonObject): DockerNetwork {
  const id = str(row.id);

  if (!containerId.test(id)) {
    throw Error('docker-cleanup-inventory-invalid');
  }

  return {
    ...objectFields(row, str(row.name), id),
    driver: str(row.driver),
    scope: str(row.scope),
    endpoints: Object.keys(optionalObject(row.endpoints)),
    ingress: bool(row.ingress),
    attachable: bool(row.attachable),
  };
}

export class DockerInspection {
  constructor(private readonly process: LifecycleProcess) {}

  async run(args: readonly string[], context: CleanupContext, timeout = 30_000): Promise<string> {
    try {
      return await this.process.run('docker', args, {
        cwd: context.root,
        env: context.env,
        signal: context.signal,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch (error) {
      if (
        error instanceof ManagedChildFailure &&
        Object.hasOwn(listIdentifiers, args[0]) &&
        ['ls', 'inspect'].includes(args[1])
      ) {
        throw Error('cleanup-docker-' + args[0] + '-' + args[1] + '-' + error.failureKind, {
          cause: error,
        });
      }

      throw error;
    }
  }

  private async inspect<T extends DockerObject>(
    kind: DockerKind,
    ids: string[],
    parse: (row: JsonObject) => T,
    context: CleanupContext,
  ): Promise<T[]> {
    const values: T[] = [];
    const template = format(kind);

    for (let start = 0; start < ids.length; start += 128) {
      const slice = ids.slice(start, start + 128);
      let output: string;
      try {
        output = await this.run([kind, 'inspect', '--format', template, ...slice], context);
      } catch (error) {
        context.signal?.throwIfAborted();
        let current: Set<string>;
        try {
          current = new Set(lines(await this.run(listIdentifiers[kind], context)));
        } catch (readback) {
          throw new AggregateError(
            [error, readback],
            'cleanup-docker-' + kind + '-inventory-readback-failed',
          );
        }

        const pattern =
          kind === 'image'
            ? imageId
            : kind === 'volume'
              ? /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/
              : containerId;

        if ([...current].every((id) => pattern.test(id)) && slice.some((id) => !current.has(id))) {
          throw new DockerInventoryChanged('cleanup-docker-' + kind + '-inventory-changed', {
            cause: error,
          });
        }

        throw error;
      }

      const rows = lines(output).map((line) => parse(decode(line)));
      const observedIds = new Set(rows.map((row) => row.id));

      if (rows.length !== slice.length || !slice.every((id) => observedIds.has(id))) {
        throw Error('docker-cleanup-inventory-identity-mismatch');
      }

      values.push(...rows);
    }

    return values;
  }

  private async containers(context: CleanupContext): Promise<DockerContainer[]> {
    const ids = listed(
      await this.run(['container', 'ls', '--all', '--quiet', '--no-trunc'], context),
      containerId,
    );
    return this.inspect('container', ids, container, context);
  }

  private async images(context: CleanupContext): Promise<DockerImage[]> {
    const output = await this.run(
      ['image', 'ls', '--all', '--no-trunc', '--format', '{{.ID}}\t{{.Repository}}:{{.Tag}}'],
      context,
    );
    const ids = new Set<string>();

    for (const line of lines(output)) {
      const [id, name] = line.split('\t');

      if (!imageId.test(id) || !name) {
        throw Error('docker-cleanup-inventory-invalid');
      }

      if (jobDockerName('image', name)?.projectId === context.projectId) {
        ids.add(id);
      }
    }

    return this.inspect('image', [...ids], image, context);
  }

  private async volumes(
    context: CleanupContext,
    scopes: readonly CleanupScope[],
  ): Promise<DockerVolume[]> {
    const ids = listed(
      await this.run(['volume', 'ls', '--quiet'], context),
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/,
    ).filter(
      (name) =>
        (scopes.includes('volumes') && candidateName.test(name)) ||
        (scopes.includes('runner-cache') &&
          (runnerCacheName.test(name) || legacyRunnerCacheName.test(name))),
    );
    return this.inspect('volume', ids, volume, context);
  }

  private async networks(context: CleanupContext): Promise<DockerNetwork[]> {
    const output = await this.run(
      ['network', 'ls', '--no-trunc', '--format', '{{.ID}}\t{{.Name}}'],
      context,
    );
    const ids = lines(output).flatMap((line) => {
      const [id, name] = line.split('\t');

      if (!containerId.test(id) || !name) {
        throw Error('docker-cleanup-inventory-invalid');
      }

      return candidateName.test(name) ? [id] : [];
    });

    if (ids.length !== new Set(ids).size) {
      throw Error('docker-cleanup-inventory-invalid');
    }

    return this.inspect('network', ids, network, context);
  }

  async inspectImage(id: string, context: CleanupContext): Promise<DockerImage> {
    const [target] = await this.inspect('image', [id], image, context);
    return target;
  }

  async inspectVolume(name: string, context: CleanupContext): Promise<DockerVolume> {
    const [target] = await this.inspect('volume', [name], volume, context);
    return target;
  }

  async snapshot(
    context: CleanupContext,
    scopes: readonly CleanupScope[],
  ): Promise<DockerSnapshot> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.collect(context, scopes);
      } catch (error) {
        if (!(error instanceof DockerInventoryChanged) || attempt >= 3) {
          throw error;
        }
      }
    }
  }

  private async collect(
    context: CleanupContext,
    scopes: readonly CleanupScope[],
  ): Promise<DockerSnapshot> {
    const [images, networkTargets, volumeTargets] = await Promise.all([
      scopes.includes('images') ? this.images(context) : [],
      scopes.includes('networks') ? this.networks(context) : [],
      scopes.includes('volumes') || scopes.includes('runner-cache')
        ? this.volumes(context, scopes)
        : [],
    ]);
    const needsContainers =
      scopes.includes('containers') ||
      images.length ||
      networkTargets.length ||
      volumeTargets.length;
    const containers = needsContainers ? await this.containers(context) : [];
    const candidateContainers =
      scopes.includes('containers') && containers.some((item) => candidateName.test(item.name));
    const [networks, extraVolumes] = await Promise.all([
      candidateContainers && !scopes.includes('networks') ? this.networks(context) : networkTargets,
      candidateContainers && !scopes.includes('volumes') ? this.volumes(context, ['volumes']) : [],
    ]);
    const volumes = [...volumeTargets, ...extraVolumes];
    return { containers, images, volumes, networks };
  }
}
