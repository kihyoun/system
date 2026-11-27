import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { HostInstallService, privateFile } from '../host/install';
import { CheckpointRetention } from './checkpointCatalog';
import { StorageReconciliation } from './reconciliation';
import { requireValue } from './types';
import { absolute } from './validation';

export function parseStorageAdministration(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    tokens: true,
    options: {
      'persistence-env': { type: 'string', default: '/etc/system-bootstrapper/persistence.env' },
      selection: { type: 'string' },
      checkout: { type: 'string' },
      checkpoint: { type: 'string' },
      confirm: { type: 'string' },
    },
  });
  const flags = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  const [command, operation] = positionals;
  requireValue(
    new Set(flags).size === flags.length &&
      positionals.length === 2 &&
      (command === 'reconcile' || command === 'checkpoints') &&
      (operation === 'plan' || operation === 'apply') &&
      (operation === 'plan'
        ? values.confirm === undefined
        : /^[a-f0-9]{64}$/.test(values.confirm || '')),
    'invalid-storage-administration-command',
  );
  const persistenceEnv = absolute(values['persistence-env']);

  if (command === 'reconcile') {
    requireValue(
      values.checkout === undefined && values.checkpoint === undefined,
      'invalid-storage-reconciliation-command',
    );
    return {
      command,
      operation,
      persistenceEnv,
      selection: absolute(values.selection),
      confirmation: values.confirm,
    } as const;
  }

  requireValue(
    values.selection === undefined &&
      (values.checkpoint === undefined
        ? operation === 'plan'
        : /^(gitlab|paired):[A-Za-z0-9][A-Za-z0-9.-]{0,95}$/.test(values.checkpoint)),
    'invalid-storage-checkpoint-command',
  );
  return {
    command,
    operation,
    persistenceEnv,
    checkout: absolute(values.checkout),
    checkpoint: values.checkpoint,
    confirmation: values.confirm,
  } as const;
}

export function storageAdministration(args: string[], host = new HostInstallService()): void {
  const options = parseStorageAdministration(args);
  requireValue(host.rootUser(), 'storage-administration-requires-root');

  if (options.command === 'reconcile') {
    const service = new StorageReconciliation(host);
    const input = { persistenceEnv: options.persistenceEnv, selection: options.selection };
    const result =
      options.operation === 'plan'
        ? service.plan(input)
        : service.apply(input, options.confirmation!);
    process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }

  privateFile(options.persistenceEnv);
  requireValue(
    fs.realpathSync(options.persistenceEnv) === options.persistenceEnv,
    'unsafe-persistence-selector',
  );
  const { root } = host.storage(options.persistenceEnv, options.checkout);
  const service = new CheckpointRetention();
  const result =
    options.operation === 'plan'
      ? service.plan(root, options.checkpoint)
      : service.apply(root, options.checkpoint!, options.confirmation!);
  process.stdout.write(JSON.stringify(result) + '\n');
}
