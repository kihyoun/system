import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { checkCapacity, isCapacityProfile } from './capacity';
import { CleanupModule } from './cleanup.module';
import { CleanupExecutionFailure, CleanupService } from './cleanup.service';
import { CleanupFiles } from './files';
import { GitlabCleanupBackend } from './gitlabCleanupBackend';
import { cleanupOptions } from './options';
import type { CleanupContext } from './types';

const help = `Usage: system-bootstrapper cleanup [--dry-run | --apply] [--json]
  --scope NAME           Limit inventory and removal. Repeat or separate scopes with commas.
                         images, containers, volumes, networks, build-cache, runner-cache,
                         files, artifacts, registry
  --project-id ID        Select the GitLab project. Defaults to the CI or configured project.
  --checkout DIRECTORY   Select the job workspace or reviewed checkout.
  --retention-hours N    Minimum age for abandoned resources. Defaults to 24 hours.
  --phase pre|post       Run the corresponding GitLab job lifecycle operation.
  --capacity-profile P   Check required capacity after pre-cleanup.
  --report               Write a sanitized job report in test-results/cleanup.
  --require-complete-remote
                         Require verified artifacts and registry coverage in a dry run.
Inventory is the default. Configure the GitLab server URL and project identity for host use.
`;

function saveReport(context: CleanupContext, qualifier: string, value: unknown) {
  const directory = path.join(context.root, 'test-results', 'cleanup');

  if (fs.realpathSync(context.root) !== context.root) {
    throw Error('unsafe-cleanup-report-root');
  }

  for (const parent of [path.dirname(directory), directory]) {
    fs.mkdirSync(parent, { recursive: true });

    if (!fs.lstatSync(parent).isDirectory() || fs.realpathSync(parent) !== parent) {
      throw Error('unsafe-cleanup-report-directory');
    }
  }
  const temporary = path.join(directory, '.report-' + randomUUID());
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  });
  fs.renameSync(
    temporary,
    path.join(directory, context.phase + qualifier + '-' + context.jobId + '.json'),
  );
}

export async function cleanupMain(args: string[]) {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(help);
    return;
  }

  const options = cleanupOptions(args, process.env, process.cwd(), Date.now());
  const { context } = options;
  const profile = options.capacity;

  if (profile !== undefined && !isCapacityProfile(profile)) {
    throw Error('invalid-cleanup-capacity-profile');
  }

  const app = await NestFactory.createApplicationContext(CleanupModule, {
    logger: false,
    abortOnError: false,
  });
  const cancellation = new AbortController();
  const stop = () => cancellation.abort();
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
  for (const signal of signals) {
    process.on(signal, stop);
  }
  context.signal = cancellation.signal;
  try {
    const files = app.get(CleanupFiles);

    if (options.scratchPath) {
      process.stdout.write(files.path(context) + '\n');
      return;
    }

    let operationFailure: unknown;
    const result = await app
      .get(CleanupService)
      .execute(context, options.scopes, options.apply)
      .catch((error) => {
        const failure = error instanceof AggregateError ? error.errors[0] : error;

        if (!(failure instanceof CleanupExecutionFailure)) {
          throw error;
        }

        operationFailure = error;
        return failure.report;
      });
    const capacity =
      result.complete && options.apply && profile
        ? await checkCapacity(context, profile)
        : undefined;
    const remote = app.get(GitlabCleanupBackend);
    const statuses = remote
      .scopeStatus(context)
      .filter((scope) => options.scopes.includes(scope.scope));
    const remoteRequired =
      options.apply &&
      options.scopes.every((scope) => scope === 'registry' || scope === 'artifacts');
    const remoteUnverified = context.requireCompleteRemote
      ? !result.complete || !remote.completeRemoteInventory(context)
      : remoteRequired && statuses.some((item) => item.state !== 'available');
    const report = {
      ...result,
      complete: result.complete && !remoteUnverified && capacity?.ready !== false,
      jobId: context.jobId,
      revision: context.env.CI_COMMIT_SHA,
      remoteScopes: statuses,
      capacity,
    };

    if (options.writeReport) {
      const qualifier = context.requireCompleteRemote && !options.apply ? '-dry-run' : '';
      saveReport(context, qualifier, report);
    }

    if (options.json) {
      console.log(JSON.stringify(report));
    } else {
      console.log(options.apply ? 'Cleanup results' : 'Cleanup inventory (dry run)');
      for (const item of result.items) {
        console.log([item.scope, item.name, item.action, item.reason].join('\t'));
      }
      console.log(
        'Estimated eligible bytes',
        result.estimatedBytes,
        'Unknown sizes',
        result.unknownEstimates,
      );

      if (result.observedFreeBytesChange) {
        console.log(
          'Observed free-space change in bytes',
          JSON.stringify(result.observedFreeBytesChange),
        );
      }

      for (const item of statuses) {
        console.log(item.scope, item.state, item.reason ?? '');
      }
    }

    if (operationFailure !== undefined) {
      throw operationFailure;
    }

    if (remoteUnverified || capacity?.ready === false) {
      throw Error(
        remoteUnverified
          ? 'cleanup-remote-scope-unverified'
          : 'insufficient-or-unverified-cleanup-capacity',
      );
    }

    if (options.apply && context.phase === 'pre') {
      files.prepare(context);
    }
  } finally {
    for (const signal of signals) {
      process.off(signal, stop);
    }
    await app.close();
  }
}
