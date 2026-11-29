import { Inject, Injectable, Module } from '@nestjs/common';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ManagedChildFailure,
  ManagedChildProcess,
  type LifecycleProcess,
} from '../../common/runtime/managedChild';
import { parseBackupPair, type BackupPair } from './backupPair';
import { requireValue } from './types';
import { backupTargetName, remoteBackupTarget } from './remoteBackupTarget';
import { RemoteBackupCatalog } from './remoteBackupCatalog';

const remoteProcess = Symbol('REMOTE_BACKUP_PROCESS');
const archiveLimit = 50 * 1024 ** 2;
const sshOptions = [
  '-T',
  '-oBatchMode=yes',
  '-oStrictHostKeyChecking=yes',
  '-oClearAllForwardings=yes',
  '-oForwardAgent=no',
];
const operationId = /^[a-f0-9]{32}$/;

function transportEnvironment(): NodeJS.ProcessEnv {
  return {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: os.homedir(),
    LC_ALL: 'C',
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
  };
}

function reply(result: string): Record<string, unknown> {
  const value: unknown = JSON.parse(result);
  requireValue(
    value && typeof value === 'object' && !Array.isArray(value),
    'invalid-backup-receiver-response',
  );
  return value as Record<string, unknown>;
}

function confirmed(result: Record<string, unknown>, pair: BackupPair) {
  return (
    result.verified === true &&
    result.operation === pair.operation &&
    result.manifestSha256 === pair.seed.manifestSha256 &&
    result.configurationSha256 === pair.configuration.sha256
  );
}

export function receiverRsyncArguments(args: readonly string[], basis?: string): string[] {
  // rsync puts its negotiated capabilities after e.; accept only the fixed receiver operation and destination.
  const options = /^-([A-Za-z]+)e\.[A-Za-z]{0,32}$/.exec(args[1] || '');
  requireValue(
    args.length === 8 &&
      args[0] === '--server' &&
      options &&
      options[1].split('').sort().join('') === 'lHogtpAXrc'.split('').sort().join('') &&
      args[2] === '--stats' &&
      args[3] === '-@-1' &&
      args[4] === '--numeric-ids' &&
      args[5] === '--fsync' &&
      args[6] === '.' &&
      args[7] === '.',
    'unsupported-backup-transfer-protocol',
  );
  return [...args.slice(0, 6), ...(basis ? ['--link-dest=' + basis] : []), '.', '.'];
}

function transferBytes(output: string) {
  const count = (field: string) => {
    const row = output.split('\n').find((line) => line.startsWith(field + ': '));
    const value = row?.slice(field.length + 2).match(/^([0-9,]+) bytes$/);
    const bytes = value && Number(value[1].replaceAll(',', ''));
    return typeof bytes === 'number' && Number.isSafeInteger(bytes) ? bytes : undefined;
  };
  return { literalBytes: count('Literal data'), matchedBytes: count('Matched data') };
}

export function forcedBackupCommand(name: string, command: string | undefined): string[] {
  backupTargetName(name);
  requireValue(
    command && command.length <= 512 && /^[A-Za-z0-9. @-]+$/.test(command),
    'invalid-backup-receiver-command',
  );
  const [program, receiver, action, target, ...rest] = command.split(' ');
  requireValue(
    program === 'system-bootstrapper' && receiver === 'backup-receiver' && target === name,
    'invalid-backup-receiver-command',
  );

  if (action === 'transfer') {
    requireValue(operationId.test(rest[0] ?? ''), 'invalid-backup-transfer-id');
    receiverRsyncArguments(rest.slice(1));
  } else {
    requireValue(
      (action === 'prepare' && rest.length === 0) ||
        (action === 'verify' && rest.length === 1 && operationId.test(rest[0])),
      'invalid-backup-receiver-command',
    );
  }

  return [action, name, ...rest];
}

@Injectable()
export class BackupTransferService {
  constructor(@Inject(remoteProcess) private readonly process: LifecycleProcess) {}

  async send(
    snapshot: string,
    pair: BackupPair,
    archive: Buffer,
    destination: string,
    signal?: AbortSignal,
  ) {
    const selection = /^([a-zA-Z0-9][a-zA-Z0-9.-]{0,252}):([a-z][a-z0-9-]{0,62})$/.exec(
      destination,
    );
    requireValue(selection, 'backup-destination-requires-ssh-host-and-target');
    const [, host, target] = selection;
    const env = transportEnvironment(),
      options = { cwd: snapshot, env, signal, timeout: null, maxBuffer: 65536 };
    const ssh = (action: string, extra: string[], inputFile?: string) =>
      this.process.run(
        'ssh',
        [
          ...sshOptions,
          '--',
          host,
          'system-bootstrapper',
          'backup-receiver',
          action,
          target,
          ...extra,
        ],
        { ...options, inputFile },
      );
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'system-backup-transfer-'));
    try {
      const header = Buffer.from(JSON.stringify(parseBackupPair(pair)) + '\n');
      requireValue(
        header.length <= 16384 && archive.length <= archiveLimit,
        'backup-transfer-request-too-large',
      );
      const frame = path.join(scratch, 'request');
      fs.writeFileSync(frame, Buffer.concat([header, archive]), { mode: 0o600, flag: 'wx' });
      const prepared = reply(await ssh('prepare', [], frame));

      let statistics: ReturnType<typeof transferBytes> | undefined;

      if (!confirmed(prepared, pair)) {
        requireValue(
          prepared.verified === false &&
            typeof prepared.token === 'string' &&
            operationId.test(prepared.token),
          'invalid-backup-transfer-reservation',
        );
        const transfer = [
          '-rlptgoHAXc',
          '--stats',
          '--modify-window=-1',
          '--fsync',
          '--numeric-ids',
          '--no-whole-file',
          '-e',
          ['ssh', ...sshOptions].join(' '),
          '--rsync-path=system-bootstrapper backup-receiver transfer ' +
            target +
            ' ' +
            prepared.token,
          '--',
          'manifest.json',
          'srv',
          'ssl',
          'letsencrypt',
          host + ':.',
        ];
        let transferFailure: unknown;
        try {
          statistics = transferBytes(await this.process.run('rsync', transfer, options));
        } catch (error) {
          if (error instanceof ManagedChildFailure && error.cleanupFailures.length) {
            throw error;
          }

          transferFailure = error;
        }
        // A lost acknowledgment can follow successful server-side verification. Never repeat a write to a used stage.
        try {
          requireValue(
            confirmed(reply(await ssh('verify', [pair.operation])), pair),
            'remote-backup-readback-failed',
          );
        } catch (verificationError) {
          throw transferFailure ?? verificationError;
        }
      }

      return {
        destination,
        ...statistics,
        operation: pair.operation,
        generation: pair.seed.generation,
        manifestSha256: pair.seed.manifestSha256,
        configurationSha256: pair.configuration.sha256,
      };
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  async receive(args: readonly string[], input: NodeJS.ReadableStream, signal?: AbortSignal) {
    const [action, name, token, ...wire] = args;
    const catalog = new RemoteBackupCatalog(remoteBackupTarget(backupTargetName(name ?? '')));

    if (action === 'prepare' && args.length === 2) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        requireValue(size <= archiveLimit + 16384, 'backup-transfer-request-too-large');
        chunks.push(bytes);
      }
      const frame = Buffer.concat(chunks),
        end = frame.indexOf(10);
      requireValue(end > 0 && end < 16384, 'invalid-backup-transfer-request');
      return catalog.prepare(
        parseBackupPair(JSON.parse(frame.subarray(0, end).toString())),
        frame.subarray(end + 1),
      );
    }

    if (action === 'verify' && args.length === 3 && operationId.test(token)) {
      return catalog.verify(token);
    }

    requireValue(
      action === 'transfer' && operationId.test(token),
      'invalid-backup-receiver-command',
    );
    receiverRsyncArguments(wire);
    await catalog.receive(token, async (cwd, basis) => {
      await this.process.run('rsync', receiverRsyncArguments(wire, basis), {
        cwd,
        env: transportEnvironment(),
        inheritStdin: true,
        inherit: true,
        signal,
        timeout: null,
      });
    });
    return undefined;
  }
}

@Module({
  providers: [{ provide: remoteProcess, useClass: ManagedChildProcess }, BackupTransferService],
  exports: [BackupTransferService],
})
export class BackupTransferModule {}
