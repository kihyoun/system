import { NestFactory } from '@nestjs/core';
import { operationSignals } from '../modules/host/operationCancellation';
import {
  BackupTransferModule,
  BackupTransferService,
  forcedBackupCommand,
} from '../modules/storage/backupTransfer.service';

export async function backupReceiverMain(args: string[]) {
  if (args[0] === 'serve') {
    if (args.length !== 2) {
      throw Error('invalid-backup-receiver-command');
    }

    args = forcedBackupCommand(args[1], process.env.SSH_ORIGINAL_COMMAND);
  }

  const app = await NestFactory.createApplicationContext(BackupTransferModule, {
    logger: false,
    abortOnError: false,
  });
  const cancellation = operationSignals();
  try {
    const result = await app
      .get(BackupTransferService)
      .receive(args, process.stdin, cancellation.signal);

    // Transfer stdout is the rsync wire stream. Only control requests return JSON.
    if (result) {
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  } finally {
    cancellation.close();
    await app.close();
  }
}
