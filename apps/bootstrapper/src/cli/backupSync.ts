import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ManagedChildFailure } from '../common/runtime/managedChild';
import { HostModule } from '../modules/host/host.module';
import { HostInstallService } from '../modules/host/install';
import { operationSignals } from '../modules/host/operationCancellation';
import { readBackupPair } from '../modules/storage/backupPair';
import {
  BackupTransferModule,
  BackupTransferService,
} from '../modules/storage/backupTransfer.service';
import { holdSeedMedium } from '../modules/storage/retention';
import { validate } from '../modules/storage/validation';
import { requireValue } from '../modules/storage/types';
import { backupHostSelection } from './backup';

@Module({ imports: [HostModule.register(), BackupTransferModule] })
class BackupSyncModule {}

export async function backupSyncMain(args: readonly string[]) {
  const { values, positionals, tokens } = parseArgs({
    args: [...args],
    tokens: true,
    allowPositionals: true,
    strict: true,
    options: {
      checkout: { type: 'string' },
      'persistence-env': { type: 'string', default: '/etc/system-bootstrapper/persistence.env' },
      destination: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  const options = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  requireValue(
    new Set(options).size === options.length &&
      positionals.length === 1 &&
      /^[a-f0-9]{32}$/.test(positionals[0]) &&
      values.destination &&
      values.checkout &&
      path.isAbsolute(values.checkout) &&
      values['persistence-env'] &&
      path.isAbsolute(values['persistence-env']),
    'invalid-backup-sync-command',
  );
  const app = await NestFactory.createApplicationContext(BackupSyncModule, {
    logger: false,
    abortOnError: false,
  });
  const cancellation = operationSignals();
  try {
    const { state, selected } = backupHostSelection(
      app.get(HostInstallService),
      values.checkout,
      values['persistence-env'],
    );
    const { seed } = validate(selected, fs.readFileSync, '');
    const release = holdSeedMedium(seed);
    let settled = true;
    try {
      const { pair, bytes } = readBackupPair(state, positionals[0], seed);
      const snapshot = path.join(seed, 'snapshots', pair.seed.generation);
      const result = await app
        .get(BackupTransferService)
        .send(snapshot, pair, bytes, values.destination, cancellation.signal);
      process.stdout.write(
        values.json
          ? JSON.stringify(result) + '\n'
          : `Verified ${result.generation} at ${result.destination}\nSeed manifest SHA-256 ${result.manifestSha256}\nConfiguration ZIP SHA-256 ${result.configurationSha256}\n`,
      );
    } catch (error) {
      settled = !(error instanceof ManagedChildFailure && error.cleanupFailures.length > 0);
      throw error;
    } finally {
      if (settled) {
        release();
      }
    }
  } finally {
    cancellation.close();
    await app.close();
  }
}
