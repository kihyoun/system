const gib = 1024 ** 3;
export const limits = Object.freeze({
  candidateMemoryBytes: 12 * gib,
  hostReserveBytes: 2 * gib,
  minimumFreeBytes: 40 * gib,
});

export function availableMemory(memory: string): number {
  const matches = [...memory.matchAll(/^MemAvailable:\s+(\d+)\s+kB\s*$/gm)];

  if (matches.length !== 1) {
    throw Error('Cannot establish available host memory.');
  }

  return capacityBytes(Number(matches[0][1]) * 1024);
}

export function availableFilesystem(filesystem: {
  bavail: number | bigint;
  bsize: number | bigint;
}): number {
  if (filesystem.bavail < 0 || filesystem.bsize <= 0) {
    throw Error('Cannot establish available filesystem capacity.');
  }

  return capacityBytes(Number(filesystem.bavail) * Number(filesystem.bsize));
}

function capacityBytes(bytes: number): number {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw Error('Cannot establish available candidate capacity.');
  }

  return bytes;
}

export function assess(
  memory: string,
  filesystem: { bavail: number | bigint; bsize: number | bigint },
) {
  const availableMemoryBytes = availableMemory(memory);
  const availableFilesystemBytes = availableFilesystem(filesystem);
  const memoryReady = availableMemoryBytes >= limits.candidateMemoryBytes + limits.hostReserveBytes;
  const diskReady = availableFilesystemBytes >= limits.minimumFreeBytes;
  return {
    ...limits,
    availableMemoryBytes,
    availableFilesystemBytes,
    memoryReady,
    diskReady,
    capacityReady: memoryReady && diskReady,
  };
}
