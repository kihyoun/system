import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { RuntimeVerificationService } from '../modules/host-bootstrap/runtimeVerification.service';
import { BackupSyncClient } from '../modules/host/backupSyncClient';
import { HostModule } from '../modules/host/host.module';
import { HostInstallService, privateFile, requireValue } from '../modules/host/install';
import { operationSignals } from '../modules/host/operationCancellation';
import { verifyBackupAvailability } from '../modules/storage/backupPair';
import { exportBackupPair } from '../modules/storage/backupExport';
import {
  latestBackupId,
  backupInterrupted,
  readBackupStatus,
  type BackupStatus,
} from '../modules/storage/backupRecord';
import { readAssignments } from '../modules/storage/configuration';
import { validate as validateStorage } from '../modules/storage/validation';

export function parseBackupArguments(args: readonly string[]) {
  const { values, positionals, tokens } = parseArgs({
    args: [...args],
    strict: true,
    tokens: true,
    allowPositionals: true,
    options: {
      checkout: { type: 'string' },
      'persistence-env': { type: 'string', default: '/etc/system-bootstrapper/persistence.env' },
      wait: { type: 'boolean' },
      json: { type: 'boolean' },
      output: { type: 'string' },
    },
  });
  const flags = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  requireValue(new Set(flags).size === flags.length, 'duplicate-option');
  const [operation = 'start', id] = positionals;
  requireValue(
    positionals.length <= 2 &&
      ['start', 'status', 'export'].includes(operation) &&
      (operation === 'start' ? !id : id === undefined || /^[a-f0-9]{32}$/.test(id)) &&
      (operation === 'export'
        ? id && values.output?.startsWith('/')
        : values.output === undefined) &&
      (operation === 'start' || !values.wait),
    'invalid-backup-command-use-help',
  );
  requireValue(
    typeof values.checkout === 'string' &&
      values.checkout.startsWith('/') &&
      typeof values['persistence-env'] === 'string' &&
      values['persistence-env'].startsWith('/'),
    'absolute-backup-installation-required',
  );
  return {
    operation,
    id,
    output: values.output,
    checkout: values.checkout,
    persistenceEnv: values['persistence-env'],
    json: values.json === true,
    wait: values.wait === true,
  };
}

export function backupHostSelection(
  host: HostInstallService,
  checkout: string,
  persistenceEnv: string,
) {
  requireValue(host.rootUser(), 'host-backup-requires-root');
  privateFile(persistenceEnv);
  const { root, selected } = host.storage(persistenceEnv, checkout);
  const state = path.join(root, 'configuration');
  requireValue(
    fs.realpathSync(state) === state && fs.lstatSync(state).isDirectory(),
    'unsafe-backup-directory',
  );
  const seed = readAssignments(
    persistenceEnv,
    ['SEED_DIR', 'SEED_MOUNT', 'SEED_UUID'],
    host.environment,
  );
  return { state, selected: { ...selected, ...seed } };
}

function print(
  status: BackupStatus,
  json: boolean,
  destination?: { configuration: string; descriptor: string },
) {
  if (json) {
    process.stdout.write(
      JSON.stringify({ ...status, ...(destination ? { destination } : {}) }) + '\n',
    );
    return;
  }

  const seconds = Math.floor(
    (status.elapsedMs ??
      Math.max(
        0,
        Date.parse(status.completedAt ?? new Date().toISOString()) - Date.parse(status.startedAt),
      )) / 1000,
  );
  process.stdout.write(
    `Backup ${status.id} | ${status.state} | ${status.phase.replaceAll('-', ' ')} | ${seconds}s elapsed\n`,
  );

  if (status.seed) {
    const { generation, manifestSha256 } = status.seed;
    process.stdout.write(
      `  Seed ${generation} | ${status.pairAvailability ?? status.seed.status}\n  Seed manifest SHA-256 ${manifestSha256}\n`,
    );
  }

  if (status.configuration.sha256) {
    process.stdout.write(`  Configuration ZIP SHA-256 ${status.configuration.sha256}\n`);
  }

  if (destination) {
    process.stdout.write(
      `  Configuration ZIP ${destination.configuration}\n  Pair descriptor ${destination.descriptor}\n`,
    );
  }

  if (status.error) {
    process.stdout.write(`  ${status.error}\n`);
  }

  if (status.retentionError) {
    process.stdout.write(`  ${status.retentionError}\n`);
  }
}

export async function backupMain(args: readonly string[]): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'Usage:\n' +
        '  system-bootstrapper backup [start] [--wait] [--json]\n' +
        '  system-bootstrapper backup status [ID] [--json]\n' +
        '  system-bootstrapper backup export ID --output /absolute/file.zip [--json]\n' +
        '  system-bootstrapper backup sync ID --destination SSH_ALIAS:TARGET [--json]\n' +
        '  system-bootstrapper backup verify-restore --configuration /absolute/file.zip\n' +
        '    --descriptor /absolute/pair.json --seed /absolute/seed --work-dir /absolute/work\n' +
        '    [--project GROUP/PROJECT --commit SHA] [--json]\n\n' +
        'Backup starts a coordinated Seed and configuration backup. Use --wait to follow it to completion.\n' +
        'Status without an ID shows the latest operation.\n' +
        'Start, status, export and sync use the registered installation.\n' +
        'To select it explicitly, use --checkout /absolute/source [--persistence-env /absolute/selector].\n' +
        'Restore rehearsal uses only the supplied recovery inputs.\n',
    );
    return;
  }

  if (args[0] === 'verify-restore') {
    const { verifyRestoreMain } = await import('./verifyRestore.js');
    return verifyRestoreMain(args.slice(1));
  }

  if (args[0] === 'sync') {
    const { backupSyncMain } = await import('./backupSync.js');
    return backupSyncMain(args.slice(1));
  }

  const options = parseBackupArguments(args);
  const app = await NestFactory.createApplicationContext(HostModule.register(), {
    logger: false,
    abortOnError: false,
  });
  const cancellation = operationSignals();
  try {
    const host = app.get(HostInstallService);
    const runtime = app.get(RuntimeVerificationService);
    const { state, selected } = backupHostSelection(host, options.checkout, options.persistenceEnv);
    const client = async () =>
      new BackupSyncClient(
        await runtime.settings(
          options.persistenceEnv,
          options.checkout,
          { ...host.environment, PERSISTENCE_CHECK_ONLY: '1' },
          cancellation.signal,
        ),
        runtime,
      );

    if (options.operation === 'export') {
      const id = options.id!;
      const { seed } = validateStorage(selected, fs.readFileSync, '');
      const result = exportBackupPair(state, id, seed, options.output!);
      print(readBackupStatus(state, id), options.json, result.destination);
      return;
    }

    if (options.operation === 'status') {
      const id = options.id ?? latestBackupId(state);
      requireValue(id, 'backup-operation-not-found');
      let status = readBackupStatus(state, id);

      const retaining = status.retentionPhase === 'pending' || status.retentionPhase === 'pruning';

      if (
        status.state === 'working' ||
        (status.state === 'ready' && (!status.helperCompletedAt || retaining))
      ) {
        try {
          status = await (await client()).status(id, cancellation.signal);
        } catch {
          status = backupInterrupted(
            status.helperCompletedAt ? status : { ...status, pairVerifiedAt: undefined },
            retaining && status.helperCompletedAt
              ? 'seed-retention-incomplete'
              : 'backup-helper-completion-unconfirmed',
          );
        }
      }

      print(verifyBackupAvailability(state, status), options.json);
      return;
    }

    const sync = await client();
    let status = await sync.start(cancellation.signal);
    print(status, options.json);

    if (options.wait) {
      while (status.state === 'working') {
        try {
          await delay(1000, undefined, { signal: cancellation.signal });
          status = await sync.status(status.id, cancellation.signal);
        } catch (error) {
          throw Error('backup-observation-ended-check-backup-status', { cause: error });
        }
        print(status, options.json);
      }
      requireValue(status.state === 'ready', 'coordinated-backup-did-not-complete');
    }
  } finally {
    cancellation.close();
    await app.close();
  }
}
