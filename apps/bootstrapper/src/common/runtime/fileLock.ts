import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export class FileLockBusy extends Error {
  constructor() {
    super('Operation mutex is busy or unavailable.');
  }
}

/** Native flock belongs to the open descriptor, retained for the caller lifetime.
 * Short options work with both Ubuntu util-linux and the controller's BusyBox. */
export function fileLock(filename: string, nonblocking = true, timeout?: number): () => void {
  const fd = fs.openSync(
    filename,
    fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const result = spawnSync('flock', ['-x', ...(nonblocking ? ['-n'] : []), '3'], {
      stdio: ['ignore', 'pipe', 'pipe', fd],
      encoding: 'utf8',
      timeout: nonblocking ? 10000 : timeout,
    });

    if (nonblocking && !result.error && result.status === 1 && !result.signal && !result.stderr) {
      throw new FileLockBusy();
    }

    if (result.error || result.status !== 0) {
      throw Error('Operation mutex is busy or unavailable.');
    }

    return () => fs.closeSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}
