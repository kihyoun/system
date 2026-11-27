import { createHash } from 'node:crypto';
import { posix as path } from 'node:path';
import type {
  DockerContainer,
  DockerNetwork,
  DockerSnapshot,
  DockerVolume,
} from './dockerInspection';
import {
  candidateName,
  cleanupAuthorityLabel,
  decimalId,
  hasProtectedLabel,
  testJobLabel,
  testKindLabel,
  testProjectLabel,
  testRunLabel,
  type DockerLabels,
} from './dockerOwnership';

const protectedLabels = 'docker-protected-labels';
const stoppedStatuses = ['created', 'exited'];

interface DisposableDockerObject {
  name: string;
  labels: DockerLabels;
}

interface CandidateOwner {
  projectId: string;
  jobId: string;
  role: string;
}

export function candidateOwner(
  item: DisposableDockerObject,
  authority: string,
): CandidateOwner | undefined {
  const name = candidateName.exec(item.name);
  const labels = item.labels;
  const projectId = labels[testProjectLabel];
  const jobId = labels[testJobLabel];
  const role = labels[testKindLabel];

  if (
    !name ||
    labels[testRunLabel] !== name[1] ||
    !decimalId.test(projectId ?? '') ||
    !decimalId.test(jobId ?? '') ||
    labels[cleanupAuthorityLabel] !== authority
  ) {
    return undefined;
  }

  return { projectId, jobId, role };
}

function sameOwner(
  owner: CandidateOwner,
  dependency: CandidateOwner | undefined,
  role: string,
): boolean {
  return (
    dependency?.projectId === owner.projectId &&
    dependency.jobId === owner.jobId &&
    dependency.role === role
  );
}

function equivalentContainer(reference: string, target: DockerContainer): boolean {
  const value = reference.replace(/^\//, '');
  return value === target.name || (/^[a-f0-9]{12,64}$/.test(value) && target.id.startsWith(value));
}

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('../'));
}

function bindsVolume(item: DockerContainer, volume: DockerVolume): boolean {
  return item.mounts.some(
    (mount) =>
      (mount.type === 'volume' && mount.name === volume.name) ||
      (mount.type === 'bind' &&
        path.isAbsolute(mount.source) &&
        path.isAbsolute(volume.mountpoint) &&
        (pathContains(mount.source, volume.mountpoint) ||
          pathContains(volume.mountpoint, mount.source))),
  );
}

function bindsNetwork(item: DockerContainer, network: DockerNetwork): boolean {
  return (
    [network.id, network.name].includes(item.networkMode) ||
    item.networks.some((entry) => entry.id === network.id || entry.name === network.name)
  );
}

function plainVolume(volume: DockerVolume): boolean {
  return (
    volume.driver === 'local' &&
    volume.scope === 'local' &&
    !volume.hasOptions &&
    path.isAbsolute(volume.mountpoint)
  );
}

function plainNetwork(network: DockerNetwork): boolean {
  return (
    network.driver === 'bridge' &&
    network.scope === 'local' &&
    !network.ingress &&
    !network.attachable
  );
}

function candidateContainerDependencies(
  item: DockerContainer,
  snapshot: DockerSnapshot,
  owner: CandidateOwner,
  authority: string,
): boolean {
  const isOwnedVolume = (name: string, role: string) =>
    snapshot.volumes.some(
      (volume) =>
        volume.name === name &&
        plainVolume(volume) &&
        !hasProtectedLabel(volume.labels) &&
        sameOwner(owner, candidateOwner(volume, authority), role),
    );
  const isOwnedNetwork = (name: string, id: string, role: string) =>
    snapshot.networks.some(
      (network) =>
        (!name || network.name === name) &&
        (!id || network.id === id) &&
        plainNetwork(network) &&
        !hasProtectedLabel(network.labels) &&
        sameOwner(owner, candidateOwner(network, authority), role),
    );
  const ownedNetworkMode = (role: string) =>
    snapshot.networks.some(
      (network) =>
        [network.name, network.id].includes(item.networkMode) &&
        isOwnedNetwork(network.name, network.id, role),
    );

  switch (owner.role) {
    case 'platform-daemon': {
      const daemonMount = item.mounts.filter(
        (mount) =>
          mount.type === 'volume' &&
          mount.name === item.name &&
          mount.destination === '/var/lib/docker' &&
          isOwnedVolume(item.name, 'platform-daemon'),
      );
      const seedMount = item.mounts.filter(
        (mount) =>
          mount.type === 'volume' &&
          mount.destination === '/seed-device' &&
          isOwnedVolume(mount.name, 'platform-seed-fixture'),
      );
      return (
        item.privileged &&
        daemonMount.length === 1 &&
        seedMount.length <= 1 &&
        item.mounts.length === daemonMount.length + seedMount.length &&
        snapshot.networks.some(
          (network) =>
            network.name === item.name &&
            [network.name, network.id].includes(item.networkMode) &&
            isOwnedNetwork(network.name, network.id, 'platform-daemon'),
        ) &&
        item.networks.every(
          (network) =>
            (network.name === item.name &&
              isOwnedNetwork(network.name, network.id, 'platform-daemon')) ||
            isOwnedNetwork(network.name, network.id, 'platform-acme-authority'),
        )
      );
    }

    case 'platform-acme-dns':
      return (
        !item.privileged &&
        item.mounts.length === 0 &&
        ownedNetworkMode('platform-acme-authority') &&
        item.networks.every((network) =>
          isOwnedNetwork(network.name, network.id, 'platform-acme-authority'),
        )
      );

    case 'platform-acme-authority':
    case 'platform-acme-initializer':
      return (
        !item.privileged &&
        (owner.role === 'platform-acme-authority'
          ? ownedNetworkMode('platform-acme-authority') &&
            item.networks.every(
              (network) =>
                network.name === item.name &&
                isOwnedNetwork(network.name, network.id, 'platform-acme-authority'),
            )
          : privateNone(item)) &&
        item.mounts.filter(
          (mount) =>
            mount.type === 'volume' &&
            mount.destination === '/fixture' &&
            (owner.role !== 'platform-acme-authority' || mount.name === item.name) &&
            isOwnedVolume(mount.name, 'platform-acme-authority'),
        ).length === 1 &&
        item.mounts.every((mount) =>
          mount.type === 'volume'
            ? mount.destination === '/fixture'
            : mount.type === 'tmpfs' && mount.destination === '/tmp',
        )
      );

    default:
      return false;
  }
}

function privateNone(item: DockerContainer): boolean {
  return item.networkMode === 'none' && item.networks.every((network) => network.name === 'none');
}

function containerActivity(item: DockerContainer): string | undefined {
  if (
    item.paused ||
    item.restarting ||
    (item.running ? item.status !== 'running' : !stoppedStatuses.includes(item.status)) ||
    !['', 'no'].includes(item.restartPolicy)
  ) {
    return 'docker-container-state-unsafe';
  }

  return undefined;
}

export function protectionForContainer(
  item: DockerContainer,
  snapshot: DockerSnapshot,
  authority: string,
  candidate: CandidateOwner | undefined,
): string | undefined {
  if (hasProtectedLabel(item.labels)) {
    return protectedLabels;
  }

  if (
    item.portsPublished ||
    item.containerReferences.length ||
    snapshot.containers.some(
      (other) =>
        other.id !== item.id &&
        other.containerReferences.some((reference) => equivalentContainer(reference, item)),
    )
  ) {
    return 'docker-container-shared-dependency';
  }

  if (candidate) {
    if (
      ['platform-acme-authority', 'platform-acme-dns'].includes(candidate.role) &&
      snapshot.containers.some((other) =>
        sameOwner(candidate, candidateOwner(other, authority), 'platform-daemon'),
      )
    ) {
      return 'docker-acme-daemon-dependency';
    }

    if (!candidateContainerDependencies(item, snapshot, candidate, authority)) {
      return 'docker-container-mount-or-network-unverified';
    }
  } else if (item.privileged || item.mounts.length || !privateNone(item)) {
    return 'docker-container-mount-or-network-unverified';
  }

  return containerActivity(item);
}

export function candidateVolumeId(volume: DockerVolume): string {
  // Docker names a volume but supplies no immutable ID. Bind reports and
  // removal to its creation time and immutable creation labels.
  const labels = Object.entries(volume.labels).sort(([first], [second]) =>
    first.localeCompare(second),
  );
  return (
    'volume-' +
    createHash('sha256')
      .update(
        JSON.stringify([volume.name, volume.createdAt, volume.driver, volume.mountpoint, labels]),
      )
      .digest('hex')
  );
}

export function candidateVolumeProtection(
  volume: DockerVolume,
  snapshot: DockerSnapshot,
): string | undefined {
  if (!plainVolume(volume) || !volume.createdAt) {
    return 'docker-volume-driver-or-generation-unsafe';
  }

  if (snapshot.containers.some((item) => bindsVolume(item, volume))) {
    return 'docker-volume-in-use';
  }

  return undefined;
}

export function candidateNetworkProtection(
  network: DockerNetwork,
  snapshot: DockerSnapshot,
): string | undefined {
  if (!plainNetwork(network)) {
    return 'docker-network-driver-unsafe';
  }

  if (network.endpoints.length || snapshot.containers.some((item) => bindsNetwork(item, network))) {
    return 'docker-network-in-use';
  }

  return undefined;
}
