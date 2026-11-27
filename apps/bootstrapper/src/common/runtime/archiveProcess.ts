import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { ManagedChildProcess, type LifecycleProcess } from './managedChild';

export interface ArchiveProcess {
  save(reference: string, destination: Writable, signal?: AbortSignal): Promise<void>;
}

/** Export an immutable image with the shared process owner and one backpressured stream. */
export class DockerArchiveProcess implements ArchiveProcess {
  constructor(
    private readonly process: LifecycleProcess = new ManagedChildProcess(),
    private readonly timeout = 300_000,
  ) {}

  async save(reference: string, destination: Writable, signal?: AbortSignal): Promise<void> {
    await this.process.run(
      'docker',
      ['--host=unix:///var/run/docker.sock', 'image', 'save', reference],
      {
        cwd: process.cwd(),
        env: process.env,
        signal,
        timeout: this.timeout,
        streamStdout: (source, outputSignal) =>
          pipeline(source, createGzip(), destination, { signal: outputSignal }),
      },
    );
  }
}
