import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { ArchiveProcess } from '../../common/runtime/archiveProcess';
import { imageId } from '../release/sourceIdentity';
import { recoverySource } from './recoveryPublication.service';
import { recoveryReference } from './recoveryManifest';
import { requireValue } from './install';

async function writeChunk(file: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
    requireValue(bytesWritten > 0, 'recovery-archive-write-failed');
    offset += bytesWritten;
  }
}

async function cleanup(actions: (() => Promise<void>)[]): Promise<unknown[]> {
  const failures: unknown[] = [];
  let pending = actions.length;
  let timer: NodeJS.Timeout | undefined;
  // A pending write can keep FileHandle.close waiting. Unlink the private name independently.
  const finished = Promise.all(
    actions.map(async (action) => {
      try {
        await action();
      } catch (error) {
        failures.push(error);
      } finally {
        pending--;
      }
    }),
  );
  try {
    await Promise.race([
      finished,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5_000);
      }),
    ]);
    return pending
      ? [...failures, Error('controller-image-archive-cleanup-unconfirmed')]
      : failures;
  } finally {
    clearTimeout(timer);
  }
}

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Error('controller-image-archive-cancelled');
  }
}

/** Publish a complete private image archive only after export and durable file writes succeed. */
export class RecoveryArchiveService {
  constructor(private readonly process: ArchiveProcess) {}

  async save(
    directory: string,
    reference: string,
    image: string,
    sourceValue: unknown,
    signal?: AbortSignal,
  ) {
    requireValue(
      path.isAbsolute(directory) && recoveryReference(reference) && imageId(image),
      'invalid-recovery-archive-input',
    );
    assertNotCancelled(signal);
    const source = recoverySource(sourceValue),
      images = path.join(directory, 'images');
    for (const pathname of [directory, images]) {
      const stat = fs.lstatSync(pathname);
      requireValue(
        stat.isDirectory() && !stat.isSymbolicLink(),
        'recovery-archive-directory-required',
      );
    }
    const relative = `images/controller-${source.sourceCommit.slice(0, 12)}-${image.slice(7, 19)}-${randomUUID()}.tar.gz`;
    const target = path.join(directory, relative),
      temporary = target + '.tmp';
    const file = await fs.promises.open(
      temporary,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW,
      0o600,
    );
    let parent: FileHandle | undefined;
    let removeTemporary = true;
    let identity: Pick<fs.Stats, 'dev' | 'ino'> | undefined;
    const assertOwnTemporary = async () => {
      const named = await fs.promises.lstat(temporary);
      requireValue(
        identity && named.isFile() && named.dev === identity.dev && named.ino === identity.ino,
        'recovery-archive-temporary-ownership-changed',
      );
    };
    let primary: { error: unknown } | undefined;
    try {
      identity = await file.stat();
      const hash = createHash('sha256');
      let written = 0;
      assertNotCancelled(signal);
      await this.process.save(
        image,
        new Writable({
          write(chunk: Buffer, _encoding, callback) {
            void writeChunk(file, chunk).then(
              () => {
                written += chunk.length;
                hash.update(chunk);
                callback();
              },
              (error: Error) => callback(error),
            );
          },
        }),
        signal,
      );
      assertNotCancelled(signal);
      await file.sync();
      const bytes = (await file.stat()).size;
      requireValue(bytes > 0, 'empty-recovery-archive');
      requireValue(bytes === written, 'recovery-archive-length-mismatch');
      const sha256 = hash.digest('hex');
      parent = await fs.promises.open(
        images,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      await assertOwnTemporary();
      assertNotCancelled(signal);
      // A hard link publishes only our complete file and cannot overwrite another archive.
      await fs.promises.link(temporary, target);
      await fs.promises.unlink(temporary);
      removeTemporary = false;
      await parent.sync();
      assertNotCancelled(signal);
      return { file: relative, sha256, bytes, imageId: image, ...source };
    } catch (error) {
      primary = { error };
      throw error;
    } finally {
      const failures = await cleanup([
        () => file.close(),
        ...(removeTemporary
          ? [
              async () => {
                try {
                  await assertOwnTemporary();
                } catch (error) {
                  if (
                    error &&
                    typeof error === 'object' &&
                    'code' in error &&
                    error.code === 'ENOENT'
                  ) {
                    return;
                  }

                  throw error;
                }
                await fs.promises.rm(temporary, { force: true });
              },
            ]
          : []),
        ...(parent ? [() => parent!.close()] : []),
      ]);

      if (failures.length) {
        throw new AggregateError(
          primary ? [primary.error, ...failures] : failures,
          primary
            ? 'controller-image-archive-and-cleanup-failed'
            : 'controller-image-archive-cleanup-failed',
          { cause: primary ? primary.error : failures[0] },
        );
      }
    }
  }
}
