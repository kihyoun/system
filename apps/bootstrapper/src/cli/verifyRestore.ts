import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { operationSignals } from '../modules/host/operationCancellation';
import {
  RestoreRehearsalService,
  RestoreRehearsalModule,
} from '../modules/storage/restoreRehearsal.service';
import { requireValue } from '../modules/storage/types';

export async function verifyRestoreMain(args: readonly string[]) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'system-bootstrapper backup verify-restore --configuration /path/backup.zip --descriptor /path/pair.json --seed /path/seed --work-dir /private/empty-space [--project group/name --commit SHA] [--json]\n',
    );
    return;
  }

  const { values, tokens } = parseArgs({
    args: [...args],
    tokens: true,
    options: {
      configuration: { type: 'string' },
      descriptor: { type: 'string' },
      seed: { type: 'string' },
      'work-dir': { type: 'string' },
      project: { type: 'string' },
      commit: { type: 'string' },
      json: { type: 'boolean' },
    },
  });
  requireValue(
    process.getuid?.() === 0 &&
      values.configuration &&
      values.descriptor &&
      values.seed &&
      values['work-dir'] &&
      new Set(tokens.map((token) => (token.kind === 'option' ? token.name : undefined))).size ===
        tokens.length,
    'invalid-root-restore-rehearsal-selection',
  );
  const app = await NestFactory.createApplicationContext(RestoreRehearsalModule, {
    logger: false,
    abortOnError: false,
  });
  const cancel = operationSignals();
  try {
    const result = await app.get(RestoreRehearsalService).verify(
      {
        configuration: values.configuration,
        descriptor: values.descriptor,
        seed: values.seed,
        work: values['work-dir'],
        project: values.project,
        commit: values.commit,
      },
      cancel.signal,
      (phase) => process.stderr.write(phase + '\n'),
    );
    process.stdout.write(
      values.json
        ? JSON.stringify(result) + '\n'
        : 'Verified restored GitLab and configuration for ' +
            result.generation +
            ' (' +
            result.operation +
            ').\n',
    );
  } finally {
    cancel.close();
    await app.close();
  }
}
