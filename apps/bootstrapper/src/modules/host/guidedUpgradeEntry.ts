import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { operationProgress } from '../../cli/progress';
import { GitlabProvisionModule } from '../gitlab-provision/gitlabProvision.module';
import { lifecyclePolicy } from '../release/lifecyclePolicy';
import { HostModule } from './host.module';
import { requireValue as ensure } from './install';
import { operationSignals } from './operationCancellation';
import { GuidedUpgradeService, type GuidedUpgradeInput } from './guidedUpgrade.service';

@Module({
  imports: [HostModule.register({ lifecycleEvidence: lifecyclePolicy() }), GitlabProvisionModule],
  providers: [GuidedUpgradeService],
})
export class GuidedUpgradeModule {}

export function parseGuidedUpgrade(args: string[]): GuidedUpgradeInput & { json?: boolean } {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    strict: true,
    allowPositionals: false,
    options: {
      operation: { type: 'string', default: 'plan' },
      checkout: { type: 'string' },
      'persistence-env': { type: 'string' },
      'plan-dir': { type: 'string' },
      repository: { type: 'string', default: 'kihyoun/system' },
      target: { type: 'string' },
      'backup-file': { type: 'string' },
      'post-backup-file': { type: 'string' },
      'confirm-plan': { type: 'string' },
      'confirm-checkpoint': { type: 'string' },
      timeout: { type: 'string', default: '1200' },
      'backup-timeout': { type: 'string', default: '3600' },
      json: { type: 'boolean' },
    },
  });
  const seen = tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  const operation = values.operation as GuidedUpgradeInput['operation'];
  const hash = (value?: string) => /^[a-f0-9]{64}$/.test(value || '');
  ensure(
    new Set(seen).size === seen.length &&
      [
        'plan',
        'apply',
        'status',
        'recover-paired',
        'recover-gitlab',
        'backup',
        'recover-credential',
      ].includes(operation),
    'invalid-guided-upgrade-operation',
  );
  ensure(
    [values.checkout, values['persistence-env'], values['plan-dir']].every((value) =>
      value?.startsWith('/'),
    ) &&
      (operation === 'recover-credential' && !values['confirm-plan']
        ? true
        : operation === 'plan' || operation === 'status'
          ? !values['confirm-plan']
          : hash(values['confirm-plan'])) &&
      (operation === 'recover-gitlab'
        ? hash(values['confirm-checkpoint'])
        : !values['confirm-checkpoint']) &&
      (operation === 'plan'
        ? !!values.target && !!values['backup-file']
        : !values.target && !values['backup-file']) &&
      (operation === 'backup'
        ? !!values['post-backup-file']
        : operation === 'plan' || !values['post-backup-file']),
    'guided-upgrade-explicit-inputs-required',
  );
  return {
    operation,
    checkout: values.checkout!,
    persistenceEnv: values['persistence-env']!,
    directory: values['plan-dir']!,
    repository: values.repository,
    target: values.target,
    backupFile: values['backup-file'],
    postBackupFile: values['post-backup-file'],
    confirmation: values['confirm-plan'],
    checkpointConfirmation: values['confirm-checkpoint'],
    timeout: Number(values.timeout),
    backupTimeout: Number(values['backup-timeout']),
    json: values.json,
  };
}

export async function guidedUpgradeMain(args: string[]): Promise<void> {
  const input = parseGuidedUpgrade(args);
  const app = await NestFactory.createApplicationContext(GuidedUpgradeModule, {
    logger: false,
    abortOnError: false,
  });
  const cancellation = operationSignals();
  const progress = operationProgress('upgrade guided ' + input.operation, input.json === true);
  try {
    const result = await app.get(GuidedUpgradeService).execute({
      ...input,
      signal: cancellation.signal,
      progress: (phase) => progress.report(phase, 'working'),
    });

    if (input.json) {
      progress.report('completed', 'completed', result);
    } else {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    }
  } catch (error) {
    progress.fail();
    throw error;
  } finally {
    progress.close();
    cancellation.close();
    await app.close();
  }
}
