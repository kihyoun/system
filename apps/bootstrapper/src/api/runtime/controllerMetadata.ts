import 'reflect-metadata';
import fs from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { Controller, Get, Header, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { embeddedControllerVersion } from '../../common/runtime/controllerVersion';

@Controller()
class ControllerMetadata {
  private readonly version = embeddedControllerVersion();

  @Get('runtime-version')
  @Header('Cache-Control', 'no-store')
  getVersion() {
    return { version: this.version };
  }
}

@Module({ controllers: [ControllerMetadata] })
class ControllerMetadataModule {}

function connectionError(socketPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const client = createConnection(socketPath);
    const finish = (result?: string) => {
      client.destroy();
      resolve(result);
    };
    client.setTimeout(500, () => finish('ETIMEDOUT'));
    client.once('error', (error: NodeJS.ErrnoException) => finish(error.code));
    client.once('connect', () => finish());
  });
}

/** The shared path is a listener, so even an unclean shutdown cannot publish stale data. */
export async function listenForControllerMetadata(directory: string): Promise<() => Promise<void>> {
  const owner = process.getuid?.();
  const directoryInfo = fs.lstatSync(directory);

  if (
    owner === undefined ||
    directoryInfo.uid !== owner ||
    !directoryInfo.isDirectory() ||
    (directoryInfo.mode & 0o022) !== 0 ||
    fs.realpathSync(directory) !== directory
  ) {
    throw Error('controller-metadata-directory-invalid');
  }

  const socketPath = path.join(directory, 'controller-runtime.sock');
  const stat = () => fs.lstatSync(socketPath, { throwIfNoEntry: false });
  const previous = stat();

  if (previous) {
    if (
      !previous.isSocket() ||
      previous.uid !== owner ||
      (await connectionError(socketPath)) !== 'ECONNREFUSED'
    ) {
      throw Error('controller-metadata-socket-busy');
    }

    const current = stat();

    if (!current || current.dev !== previous.dev || current.ino !== previous.ino) {
      throw Error('controller-metadata-socket-changed');
    }

    fs.unlinkSync(socketPath);
  }

  const app = await NestFactory.create(ControllerMetadataModule, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
    forceCloseConnections: true,
  });
  try {
    const listener: import('node:http').Server = app.getHttpServer();
    listener.headersTimeout = 2000;
    listener.requestTimeout = 3000;
    listener.keepAliveTimeout = 1000;
    listener.maxHeadersCount = 20;
    await app.listen(socketPath);
    // NGINX runs unprivileged in the consuming container and mounts this directory read-only.
    fs.chmodSync(socketPath, 0o666);
    return () => app.close();
  } catch (error) {
    await app.close();
    throw error;
  }
}
