import fs from 'node:fs';
import path from 'node:path';
import { cleanupAuthority } from './authority';
import type { CleanupBackend, CleanupContext, CleanupResource } from './types';

const marker = '.system-job-owner.json';

function scratchRoot(context: CleanupContext) {
  return path.join(
    context.root,
    '.system-ci-scratch',
    cleanupAuthority(context.env),
    context.projectId,
  );
}

export function cleanupJobScratchPath(context: CleanupContext, job = context.jobId): string {
  return path.join(scratchRoot(context), 'job-' + job);
}

function privateDirectory(directory: string) {
  const stat = fs.lstatSync(directory);

  if (
    !stat.isDirectory() ||
    fs.realpathSync(directory) !== directory ||
    (stat.mode & 0o077) !== 0 ||
    stat.uid !== process.geteuid?.()
  ) {
    throw Error('cleanup-scratch-ownership-invalid');
  }

  return stat;
}

function mountedBelow(directory: string) {
  return fs
    .readFileSync('/proc/self/mountinfo', 'utf8')
    .trim()
    .split('\n')
    .some((line) => {
      const mount = line
        .split(' ')[4]
        .replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));
      return mount === directory || mount.startsWith(directory + '/');
    });
}

/** Only private scratch created by this entrypoint is eligible. Reports and backups live elsewhere. */
export class CleanupFiles implements CleanupBackend {
  prepare(context: CleanupContext): void {
    const job = context.jobId;

    if (
      !job ||
      !/^[1-9]\d*$/.test(job) ||
      !/^[1-9]\d*$/.test(context.projectId) ||
      !/^[a-f0-9]{40}$/.test(context.env.CI_COMMIT_SHA || '') ||
      fs.realpathSync(context.root) !== context.root
    ) {
      throw Error('cleanup-scratch-job-required');
    }

    const directory = cleanupJobScratchPath(context, job);
    const parent = path.dirname(directory);
    let current = context.root;
    for (const component of path.relative(context.root, parent).split(path.sep)) {
      current = path.join(current, component);
      fs.mkdirSync(current, { recursive: true, mode: 0o700 });
      privateDirectory(current);
    }
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === 'EEXIST' &&
        !this.describe(context, job).protectedReason
      ) {
        return;
      }

      throw error;
    }
    const stat = privateDirectory(directory);
    fs.writeFileSync(
      path.join(directory, marker),
      JSON.stringify({
        format: 'system-ci-scratch-v1',
        project: context.projectId,
        job,
        authority: cleanupAuthority(context.env),
        revision: context.env.CI_COMMIT_SHA,
        dev: stat.dev,
        ino: stat.ino,
        createdAt: new Date(context.now).toISOString(),
      }) + '\n',
      { mode: 0o600, flag: 'wx', flush: true },
    );
  }

  path(context: CleanupContext): string {
    return cleanupJobScratchPath(context);
  }

  private describe(context: CleanupContext, job: string): CleanupResource {
    const directory = cleanupJobScratchPath(context, job);
    const parent = path.dirname(directory);
    const resource: CleanupResource = {
      scope: 'files',
      id: 'job-' + job,
      name: 'job-' + job,
      projectId: context.projectId,
      jobId: job,
    };
    try {
      privateDirectory(parent);
      const stat = privateDirectory(directory);
      const fd = fs.openSync(
        path.join(directory, marker),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
      );
      try {
        const info = fs.fstatSync(fd);

        if (
          !info.isFile() ||
          info.size > 2048 ||
          info.nlink !== 1 ||
          info.uid !== stat.uid ||
          info.mode & 0o077
        ) {
          throw Error('cleanup-scratch-marker-invalid');
        }

        const value = JSON.parse(fs.readFileSync(fd, 'utf8'));

        if (
          value.format !== 'system-ci-scratch-v1' ||
          value.project !== context.projectId ||
          value.authority !== cleanupAuthority(context.env) ||
          value.job !== job ||
          value.dev !== stat.dev ||
          value.ino !== stat.ino ||
          !/^[a-f0-9]{40}$/.test(value.revision) ||
          !Number.isFinite(Date.parse(value.createdAt)) ||
          mountedBelow(directory)
        ) {
          throw Error('cleanup-scratch-proof-invalid');
        }

        return { ...resource, id: [job, stat.dev, stat.ino].join('-'), createdAt: value.createdAt };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { ...resource, protectedReason: 'unverified-scratch-owner-or-mount' };
    }
  }

  async inventory(context: CleanupContext): Promise<CleanupResource[]> {
    const parent = scratchRoot(context);

    if (!fs.existsSync(parent)) {
      return [];
    }

    privateDirectory(parent);
    return fs
      .readdirSync(parent)
      .filter((name) => /^job-[1-9]\d*$/.test(name))
      .map((name) => this.describe(context, name.slice(4)));
  }

  async remove(resource: CleanupResource, context: CleanupContext): Promise<void> {
    if (
      !resource.jobId ||
      !/^[1-9]\d*$/.test(resource.jobId) ||
      resource.projectId !== context.projectId
    ) {
      throw Error('cleanup-scratch-job-required');
    }

    const current = this.describe(context, resource.jobId);

    if (current.protectedReason || current.id !== resource.id || resource.scope !== 'files') {
      throw Error('cleanup-scratch-identity-changed');
    }

    const directory = cleanupJobScratchPath(context, resource.jobId);
    fs.rmSync(directory, { recursive: true });

    if (fs.existsSync(directory)) {
      throw Error('cleanup-scratch-removal-unconfirmed');
    }
  }
}
