import { Inject, Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ProcessRunner } from '../../common/runtime/process';
import { ConfigurationBackupArchive } from '../../common/runtime/configurationBackupArchive';
import { uncertainFailure } from '../../common/runtime/operationError';
import { canonicalWizardEntry } from '../project-lifecycle/canonicalWizardReceipt';
import { StorageSpec, preserveStorageFailure, requireValue } from './types';
import { StorageCommandDto } from './storageCommand.dto';
import * as validation from './validation';
import * as leases from './lease';
import * as manifest from './manifest';
import * as config from './configuration';
import * as helper from './helper';
import * as coordinated from './coordinatedBackup';
import { harvest, restore, nativeCopyRuntime } from './copy';
import { eligiblePairedSeeds, pairedSeedForRestore, readBackupPair } from './backupPair';
import {
  backupInterrupted,
  readBackupStatus,
  readRecordFile,
  sha256,
  type BackupStatus,
} from './backupRecord';
import { applySeedRetention, seedRetention } from './retention';
export const storageProcessRunner = Symbol('STORAGE_PROCESS_RUNNER');
export const storagePreviewNormalizer = Symbol('STORAGE_PREVIEW_NORMALIZER');

export function storageSpec(input: unknown): StorageSpec {
  requireValue(
    !!input && typeof input === 'object' && !Array.isArray(input),
    'invalid-storage-spec',
  );
  const record = input as Record<string, unknown>;
  for (const key of [
    'PERSISTENCE_MODE',
    'PERSISTENT_MOUNT',
    'PERSISTENT_DIR',
    'PERSISTENT_UUID',
    'SEED_DIR',
    'SEED_MOUNT',
    'SEED_UUID',
    'SEED_RETENTION',
    'GITLAB_IMAGE',
    'SYSTEM_WIZARD_CANONICAL_CONTROLLER',
    'helperName',
    'imageId',
    'coordinatedBackup',
  ]) {
    requireValue(
      record[key] === undefined || typeof record[key] === 'string',
      'invalid-storage-spec',
    );
  }
  seedRetention(record.SEED_RETENTION as string | undefined);
  requireValue(
    record.operation === undefined ||
      record.operation === 'harvest' ||
      record.operation === 'restore',
    'invalid-seed-operation',
  );
  for (const key of ['checkOnly', 'backup', 'retentionOnly']) {
    requireValue(
      record[key] === undefined || typeof record[key] === 'boolean',
      'invalid-storage-spec',
    );
  }
  return record as StorageSpec;
}

function recordRetention(
  state: string,
  id: string,
  phase: BackupStatus['retentionPhase'],
  uncertain = false,
): void {
  const status: BackupStatus = {
    ...readBackupStatus(state, id),
    retentionPhase: phase,
    ...(phase === 'incomplete' ? { retentionError: 'seed-retention-incomplete' } : {}),
  };
  coordinated.writeStatus(
    coordinated.directory(state, id),
    uncertain ? backupInterrupted(status, 'seed-retention-incomplete') : status,
  );
}

@Injectable()
export class StorageService {
  constructor(
    @Inject(storageProcessRunner) private readonly runner: ProcessRunner,
    @Inject(storagePreviewNormalizer)
    private readonly normalizePreview: coordinated.PreviewNormalizer,
  ) {}

  async run(command: StorageCommandDto): Promise<unknown> {
    const environment = command.environment ?? process.env;
    const state = environment.SYSTEM_CONFIG_DIR || '/state';
    switch (command.action) {
      case 'inside':
        return this.inside(storageSpec(JSON.parse(environment.SYSTEM_STORAGE_SPEC || 'null')));
      case 'validate':
        return validation.validate(
          storageSpec(JSON.parse(environment.SYSTEM_STORAGE_SPEC || 'null')),
        );
      case 'prepare-local':
        return validation.prepareLocal(environment);
      case 'startup-check':
        return leases.startupAllowed(
          state,
          environment.SYSTEM_BOOTSTRAPPER_STAGED_CONTROLLER === '1',
        );
      case 'startup-begin':
        requireValue(command.ownerPid, 'invalid-startup-owner');
        return leases.startupBegin(state, command.ownerPid);
      case 'startup-finish':
        return leases.startupFinish(state, environment.SYSTEM_STARTUP_OPERATION);
      case 'startup-settled':
        return leases.startupSettled(
          state,
          environment.SYSTEM_STARTUP_OPERATION,
          command.exitCode ?? null,
        );
      case 'sync-status':
        return helper.syncStatus(environment);
      case 'host':
      case 'launch':
        requireValue(
          command.operation === 'harvest' || command.operation === 'restore',
          'invalid-seed-operation',
        );
        return this.launch(command.operation, {
          environment,
          host: command.action === 'host',
          checkOnly: command.checkOnly,
          backup: command.backup,
        });
      default:
        throw new Error('invalid-seed-operation');
    }
  }

  launch(
    operation: 'harvest' | 'restore',
    options: {
      environment?: NodeJS.ProcessEnv;
      host?: boolean;
      checkOnly?: boolean;
      backup?: string;
    } = {},
  ): void {
    const environment = options.environment ?? process.env,
      run = helper.dockerRun(this.runner);
    const spec = config.configuration(environment, options.host, this.runner);

    if (environment.SYSTEM_COORDINATED_BACKUP) {
      requireValue(
        operation === 'harvest' && /^[a-f0-9]{32}$/.test(environment.SYSTEM_COORDINATED_BACKUP),
        'invalid-backup-operation',
      );
      spec.coordinatedBackup = environment.SYSTEM_COORDINATED_BACKUP;
    }

    requireValue(spec.SEED_DIR, 'seed-target-unavailable');
    const image = options.host
      ? environment.SYSTEM_SEED_CONTROLLER_IMAGE
      : JSON.parse(
          run(['inspect', spec.SYSTEM_WIZARD_CANONICAL_CONTROLLER || 'system_bootstrapper_1']),
        )[0].Image;
    requireValue(
      typeof image === 'string' && /^sha256:[a-f0-9]{64}$/.test(image),
      'invalid-helper-identity',
    );
    run([
      'run',
      '--rm',
      '--network',
      'none',
      '--entrypoint',
      'node',
      '--mount',
      'type=bind,src=/,dst=/host,readonly',
      '--env',
      'SYSTEM_STORAGE_SPEC=' + JSON.stringify(spec),
      image,
      '/system/dist/cli/main.js',
      'storage',
      'validate',
    ]);
    const state = options.host
      ? '/host' + validation.absolute(spec.PERSISTENT_DIR) + '/configuration'
      : environment.SYSTEM_CONFIG_DIR || '/state';
    const id = spec.coordinatedBackup;
    const shouldRetain =
      id && !options.checkOnly && seedRetention(spec.SEED_RETENTION) !== undefined;
    const runHelper = (phase: StorageSpec) => {
      const name = 'system-storage-' + operation + '-' + crypto.randomBytes(12).toString('hex');
      helper.runStorageHelper(run, {
        create: helper.helperArguments(
          phase,
          image,
          name,
          operation,
          options.checkOnly,
          options.backup,
        ),
        name,
        image,
        assertSettled: () => leases.assertHelperReleased(state, name),
        completed: () => {
          if (id && !phase.retentionOnly) {
            requireValue(
              coordinated.helperCompleted(state, id, name),
              'storage-lease-release-unconfirmed',
            );
          }
        },
      });
    };

    if (shouldRetain) {
      recordRetention(state, id, 'pending');
    }

    runHelper(spec);

    if (shouldRetain) {
      try {
        // A separate owned worker can retire a pair only after the backup worker
        // has settled, released its live-state lease and proved exact removal.
        runHelper({ ...spec, retentionOnly: true });
        recordRetention(state, id, 'finished');
      } catch (error) {
        recordRetention(state, id, 'incomplete', uncertainFailure(error));

        if (error instanceof helper.StorageHelperFailure) {
          console.error(
            'Seed retention helper needs inspection: ' +
              error.helperName +
              (error.helperId ? ' (' + error.helperId + ')' : '') +
              '.',
          );
        }
      }
    }
  }

  inside(spec: StorageSpec): void {
    const selected = validation.validate(spec),
      run = helper.dockerRun(this.runner);
    requireValue(
      spec.operation === 'harvest' || spec.operation === 'restore',
      'invalid-seed-operation',
    );
    for (const [host, container] of [
      [selected.live, '/live'],
      [selected.seed, '/seed'],
      [selected.live + '/gitlab/config', '/srv/gitlab/config'],
      [selected.live + '/gitlab/logs', '/srv/gitlab/log'],
      [selected.live + '/gitlab/data', '/srv/gitlab/data'],
    ]) {
      const expected = fs.statSync('/host' + host),
        actual = fs.statSync(container);
      requireValue(
        expected.dev === actual.dev && expected.ino === actual.ino,
        'operation-bind-source-changed',
      );
    }
    requireValue(
      fs.readFileSync('/live/.system-bootstrapper-volume', 'utf8') ===
        'system-bootstrapper-persistence-v1\n',
      'unrecognized-live-storage',
    );
    const state = '/live/configuration';
    for (const name of [
      '.storage-operation-lock',
      '.gitlab-upgrade-lock',
      '.projects.env/.wizard.env.environments.lock',
    ]) {
      requireValue(
        !fs.lstatSync(path.join(state, name), { throwIfNoEntry: false }),
        'storage-operation-busy',
      );
    }
    requireValue(
      !fs.lstatSync('/seed/.operation-lock', { throwIfNoEntry: false }),
      'storage-operation-busy',
    );

    const keep = seedRetention(spec.SEED_RETENTION);

    if (spec.retentionOnly) {
      requireValue(
        spec.operation === 'harvest' &&
          spec.coordinatedBackup &&
          keep !== undefined &&
          !spec.backup &&
          !spec.checkOnly,
        'invalid-seed-retention-operation',
      );
      this.retirePaired(spec, state, spec.coordinatedBackup, keep);
      return;
    }

    const archive = '/system/bootstrapper.zip';
    let association: ReturnType<typeof pairedSeedForRestore>;
    let archiveSha256: string | undefined;
    let selectedMain: Buffer | undefined;
    let restoreSeed: ReturnType<typeof manifest.inspectGeneration> | undefined;
    requireValue(
      !spec.backup || spec.operation === 'restore',
      'restore-configuration-already-exists',
    );

    if (spec.operation === 'restore') {
      validation.restoreEmpty();

      if (spec.backup) {
        const bytes = readRecordFile(archive, 50 * 1024 ** 2, false);
        archiveSha256 = sha256(bytes);
        const names = config.validateBackup(archive, this.runner);
        requireValue(
          sha256(readRecordFile(archive, 50 * 1024 ** 2, false)) === archiveSha256,
          'configuration-backup-changed',
        );
        const selected = new ConfigurationBackupArchive(bytes);
        association = pairedSeedForRestore(selected, '/seed');
        selectedMain = selected.read('.docker.env', 5_000_000);
        config.assertRestoreSystemBetaBinding(
          state,
          names.includes(canonicalWizardEntry)
            ? selected.read(canonicalWizardEntry, 5_000_000)
            : undefined,
          names.some((name) => name.startsWith('.projects.env/')),
          association?.systemBetaBinding,
        );
      }

      restoreSeed = manifest.inspectGeneration('/seed', association?.generation, true);
      requireValue(
        !association || restoreSeed.identity.manifestSha256 === association.manifestSha256,
        'seed-manifest-checksum-mismatch',
      );
    }

    const image = helper.configurationImage(
      spec,
      this.runner,
      restoreSeed?.identity.gitlabImage,
      selectedMain,
    );
    process.env.GITLAB_IMAGE = image;
    helper.gitlabOwnership(spec, image, run);

    if (restoreSeed) {
      const recorded = restoreSeed.record;
      requireValue(
        (!recorded.gitlabImage || image === recorded.gitlabImage) &&
          run(['image', 'inspect', '--format', '{{.Id}}', image]) === recorded.gitlabImageId,
        'seed-image-identity-mismatch',
      );
      const size = recorded.entries.reduce((total, entry) => total + (entry.size || 0), 0),
        space = fs.statfsSync('/live');
      requireValue(
        space.bavail * space.bsize > size * 1.25 + 16 * 1024 * 1024,
        'live-target-insufficient-space',
      );
    }

    const writable = fs.statfsSync('/seed');
    requireValue(
      writable.bavail * writable.bsize > 16 * 1024 * 1024,
      'seed-target-insufficient-space',
    );

    if (spec.operation === 'harvest' && !fs.lstatSync('/seed/current', { throwIfNoEntry: false })) {
      // First transfer needs space for a full copy. Later transfers can reuse
      // verified entries. Their actual writes remain bounded by the filesystem.
      const size = this.runner.run(
        'du',
        ['-sk', '/live/gitlab', '/live/ssl', '/live/host/letsencrypt'],
        { timeout: 0 },
      ).stdout;
      const bytes = size
        .trim()
        .split('\n')
        .reduce((total, line) => total + Number(line.split(/\s/)[0]) * 1024, 0);
      requireValue(
        Number.isFinite(bytes) &&
          writable.bavail * writable.bsize > bytes * 1.25 + 16 * 1024 * 1024,
        'seed-target-insufficient-space',
      );
    }

    if (spec.checkOnly) {
      return;
    }

    const held = new leases.StorageLease(state, spec);
    let failure: unknown;
    try {
      if (spec.operation === 'restore') {
        validation.restoreEmpty();
      }

      requireValue(
        !fs.lstatSync(path.join(state, '.gitlab-upgrade-lock'), { throwIfNoEntry: false }),
        'storage-operation-busy',
      );
      helper.gitlabOwnership(spec, image, run);
      held.acquireEnvironment();

      if (spec.operation === 'harvest') {
        helper.controllerIdle(spec, run);
      }

      const configure = () => {
        if (archiveSha256) {
          const rechecked = readRecordFile(archive, 50 * 1024 ** 2, false);
          requireValue(sha256(rechecked) === archiveSha256, 'configuration-backup-changed');
          const stillSelected = pairedSeedForRestore(rechecked, '/seed');
          requireValue(
            isDeepStrictEqual(stillSelected, association),
            'seed-manifest-checksum-mismatch',
          );
          config.importFreshConfiguration(rechecked, state, this.runner, {
            archiveSha256,
            systemBetaBinding: stillSelected?.systemBetaBinding,
          });
        }

        const main = path.join(state, '.docker.env');
        requireValue(fs.existsSync(main), 'matching-configuration-backup-required');
        config.cube(fs.readFileSync(main));
        const selectedImages = config.readAssignments(
          main,
          ['GITLAB_IMAGE', 'GITLAB_RUNNER_IMAGE'],
          process.env,
          this.runner,
        );
        process.env.GITLAB_IMAGE = selectedImages.GITLAB_IMAGE || image;
        process.env.GITLAB_RUNNER_IMAGE = selectedImages.GITLAB_RUNNER_IMAGE;
      };
      const paths = {
        seed: '/seed',
        srv: '/srv',
        ssl: '/live/ssl',
        certbot: '/live/host/letsencrypt',
        gitlab: 'system_gitlab_1',
      };
      const runtime = { ...nativeCopyRuntime, process: this.runner };
      const perform = (token?: string) => harvest(paths, runtime, token);

      if (spec.operation === 'harvest') {
        configure();
      }

      if (spec.coordinatedBackup) {
        requireValue(spec.operation === 'harvest', 'invalid-backup-operation');
        coordinated.runWorkflow({
          state,
          seed: '/seed',
          certbot: paths.certbot,
          id: spec.coordinatedBackup,
          harvest: perform,
          exporter: (input, output) => coordinated.exportZip(input, output, this.runner),
          seedTarget: selected.seed,
          normalizePreview: this.normalizePreview,
        });
      } else if (spec.operation === 'harvest') {
        const replacement = perform();
        applySeedRetention(paths.seed, replacement, keep);
      } else {
        requireValue(restoreSeed, 'incomplete-seed-generation');
        restore(paths, runtime, restoreSeed.identity, configure);
      }
    } catch (error) {
      failure = error;
    }
    try {
      held.release(!uncertainFailure(failure));
    } catch (error) {
      failure = preserveStorageFailure(failure, error, true);
      try {
        if (spec.coordinatedBackup) {
          const root = coordinated.directory(state, spec.coordinatedBackup),
            status = JSON.parse(fs.readFileSync(path.join(root, 'status.json'), 'utf8'));
          coordinated.writeStatus(root, {
            ...status,
            state: status.pairVerifiedAt ? 'interrupted' : status.seed ? 'partial' : 'failed',
            phase: 'needs-inspection',
            error: status.error || 'storage-lease-cleanup-failed',
            configuration: status.pairVerifiedAt ? status.configuration : { status: 'unavailable' },
          });
        }
      } catch (statusError) {
        failure = preserveStorageFailure(failure, statusError, true);
      }
    }

    if (failure !== undefined) {
      throw failure;
    }
  }

  private retirePaired(spec: StorageSpec, state: string, id: string, keep: number): void {
    const held = new leases.StorageLease(state, spec);
    let failure: unknown;
    try {
      requireValue(
        !fs.lstatSync(path.join(state, '.gitlab-upgrade-lock'), { throwIfNoEntry: false }),
        'storage-operation-busy',
      );
      held.acquireEnvironment();
      const status = readBackupStatus(state, id);
      requireValue(
        status.state === 'ready' && status.helperCompletedAt && status.retentionPhase === 'pending',
        'seed-retention-replacement-unverified',
      );
      recordRetention(state, id, 'pruning');
      const { pair } = readBackupPair(state, id);
      applySeedRetention('/seed', pair.seed, keep, {
        paired: eligiblePairedSeeds(state, pair.seed, '/seed'),
      });
    } catch (error) {
      failure = error;
    }

    try {
      held.release(!uncertainFailure(failure));
    } catch (error) {
      failure = preserveStorageFailure(failure, error, true);
    }

    if (failure !== undefined) {
      throw failure;
    }
  }
}
