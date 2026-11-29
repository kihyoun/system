import { assertOperationActive, cancellationPort } from './operationCancellation';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { imageId, record } from '../release/sourceIdentity';
import {
  RuntimeVerificationService,
  type RuntimeBaseline,
} from '../host-bootstrap/runtimeVerification.service';
import {
  HostInstallService,
  requireValue as ensure,
  reference,
  acceptedMetadata,
  writePrivate,
} from './install';
import { HostSourceService } from './source';
import { RecoveryImageService, retainedRecoveryAlias } from './recoveryImages';
import { releaseInstalledSource } from './recoveryPublication.service';
import { runnerCount, type RuntimeConfig, type ContainerRow } from './runtimeInspection';
import { PublicUpgradePreparationService } from './publicUpgradePreparation.service';
import {
  ReleaseSelectionService,
  imageAssignment,
  bytesSha,
  replaceOwned,
  type ReleaseSelection,
} from './releaseSelection.service';
import { readPrivateInput, readPrivateSnapshot } from './privateInput';
import {
  PairedRuntimeService,
  repairPeers,
  ownedCore,
  type PairedRuntimeInput,
} from './pairedRuntime.service';
import { ControllerUpdateSequenceService } from './controllerUpdateSequence.service';
import { ControllerRollbackSequenceService } from './controllerRollbackSequence.service';

type Row = Record<string, unknown>;
interface CompletedPublicRollback {
  release: Row;
  provenanceSha256: string;
  configurationSha256: string;
  selectionSha256: string;
  baseline: Row;
  retainedImages: Row;
}

export interface PairedCandidateAuthority {
  pipeline(): Promise<Row>;
  pair(controller: string, wizard: string): Promise<Row>;
  evidenceSha256: string;
}
export interface PairedUpdateInput extends PairedRuntimeInput {
  config: RuntimeConfig;
  release: Row;
  evidence: Row;
  security: Row;
  authority: PairedCandidateAuthority;
  controller: string;
  wizard?: string;
  checkpoint: string;
  accepted?: string;
  checkOnly?: boolean;
  repairStoppedController?: boolean;
  expectedBaseline?: Row;
}
export function pairedCheckpoint(root: string, filename: string, fresh = false): string {
  const boundary = path.join(root, 'recovery/controller-updates');
  let ancestor = filename;
  while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) {
    ancestor = path.dirname(ancestor);
  }
  ensure(
    path.isAbsolute(filename) &&
      path.resolve(filename) === filename &&
      filename.startsWith(boundary + path.sep) &&
      path.join(fs.realpathSync(ancestor), path.relative(ancestor, filename)) === filename,
    'retained-controller-update-directory-required',
  );
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
  ensure(
    fresh ? !stat : stat?.isDirectory() && !stat.isSymbolicLink(),
    'retained-controller-update-directory-required',
  );
  return filename;
}
const save = (filename: string, value: unknown) =>
  writePrivate(filename, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
export class PairedUpdateService {
  constructor(
    readonly host: HostInstallService,
    readonly source: HostSourceService,
    readonly runtime: RuntimeVerificationService,
    readonly native: PairedRuntimeService,
    readonly selections: ReleaseSelectionService,
    readonly images: RecoveryImageService,
    readonly preparation: PublicUpgradePreparationService,
    readonly updates: ControllerUpdateSequenceService,
    readonly rollbacks: ControllerRollbackSequenceService,
  ) {}

  async update(input: PairedUpdateInput): Promise<Row> {
    const { release, evidence, security, authority, checkpoint } = input;
    this.runtime.manifestAbsent(input.config);
    this.source.verifyCheckout(release, input.checkout);
    ensure(!input.accepted || input.wizard, 'release-metadata-requires-paired-update');
    ensure(
      !input.repairStoppedController || (input.wizard && input.accepted),
      'stopped-repair-requires-paired-accepted-release-metadata',
    );
    const context = this.native.context(input, input.config),
      pipeline = await authority.pipeline();
    let controller = reference(input.controller),
      wizard = input.wizard ? reference(input.wizard) : undefined;
    let publication: Row | null = null;

    if (wizard) {
      ensure(input.config.WIZARD_ENABLE === 'true', 'paired-update-requires-enabled-Wizard');
      publication = await authority.pair(controller, wizard);
    }

    // Acquire before stopped-owner checks, including read-only preflight; the exact shared guard proves no old host command is alive.
    context.acquire();
    let failed = true;
    try {
      const config = context.config;
      let stoppedId: string | undefined;

      if (input.repairStoppedController) {
        stoppedId = String((await context.inspect('system_bootstrapper_1')).Id);
        context.stoppedIdle();
      }

      if (input.expectedBaseline) {
        this.runtime.assertBaseline(config, input.expectedBaseline as unknown as RuntimeBaseline);
      }

      const original = await context.current(evidence, security, stoppedId);

      if (wizard) {
        ownedCore(original.system_wizard_1, 'wizard');
      }

      const baseline = this.runtime.capture(config, input.checkout, true, stoppedId);
      ensure(
        Object.keys(baseline.runnerManagerIdentitySha256).length === runnerCount(config),
        'all-current-runner-identities-required',
      );

      if (stoppedId) {
        await context.repairBaseline(baseline as unknown as Row, original);
      } else {
        await context.waitReady(baseline as unknown as Row);
        await this.preparation.syncIdle(config);
      }

      const pulled = this.host.image(controller, { sourceCommit: String(release.sourceRevision) });
      ensure(
        pulled.imageId === release.imageId && pulled.candidateJobId === release.candidateJobId,
        'public-controller-does-not-match-accepted-candidate',
      );
      const pulledWizard = wizard
        ? this.host.image(wizard, releaseInstalledSource(release), true)
        : undefined;

      if (pulledWizard) {
        ensure(
          pulledWizard.imageId === release.wizardImageId &&
            pulledWizard.candidateJobId === release.candidateJobId,
          'public-Wizard-does-not-match-accepted-candidate',
        );
      }

      let selected: ReturnType<ReleaseSelectionService['prepare']> | undefined,
        accepted: Row | undefined;

      if (input.accepted) {
        accepted = record(
          acceptedMetadata(input.accepted, releaseInstalledSource(release), controller, wizard!),
        );
        const acceptance = record(accepted.acceptance),
          images = record(accepted.images);
        ensure(
          accepted.version ===
            fs.readFileSync(path.join(input.checkout, 'VERSION'), 'utf8').trim() &&
            acceptance.evidenceSha256 === authority.evidenceSha256 &&
            record(images.controller).imageId === release.imageId &&
            record(images.wizard).imageId === release.wizardImageId,
          'public-release-metadata-differs-from-accepted-candidate',
        );
        for (const [role, image] of [
          ['controller', pulled],
          ['wizard', pulledWizard!],
        ] as const) {
          const expected = record(images[role]);
          ensure(
            [
              expected.imageId,
              expected.configDigest,
              String(expected.reference).split('@')[1],
            ].includes(image.imageId) && image.candidateJobId === acceptance.candidateJobId,
            'pulled-images-differ-from-accepted-public-attempt',
          );
        }
        selected = this.selections.prepare(
          config._main,
          accepted,
          release,
          { ...pulled },
          { ...pulledWizard! },
        );
      }

      pairedCheckpoint(config._root, checkpoint, true);
      const { bytes: raw, stat } = readPrivateSnapshot(config._main),
        metadata = { mode: stat.mode & 0o7777, uid: stat.uid, gid: stat.gid };
      let updated = imageAssignment(raw, pulled.reference);

      if (pulledWizard) {
        updated = imageAssignment(updated, pulledWizard.reference, 'WIZARD_IMAGE');
      }

      if (input.checkOnly) {
        failed = false;
        return {
          phase: 'preflight-passed',
          controller: pulled,
          pipeline,
          ...(stoppedId ? { repairStoppedController: true } : {}),
          ...(pulledWizard ? { wizard: pulledWizard, publication } : {}),
          ...(selected
            ? {
                productRelease: { version: accepted!.version, tag: accepted!.tag },
                releaseSelectionWillRefresh: true,
              }
            : {}),
        };
      }

      fs.mkdirSync(checkpoint, { recursive: true, mode: 0o700 });
      fs.chmodSync(checkpoint, 0o700);
      writePrivate(path.join(checkpoint, 'main-before.env'), raw);
      writePrivate(path.join(checkpoint, 'main-after.env'), updated);
      save(path.join(checkpoint, 'baseline-before.json'), baseline);

      if (selected) {
        for (const [phase, payloads] of [
          ['before', selected.previous],
          ['after', selected.payloads],
        ] as const) {
          for (const [name, bytes] of Object.entries(payloads)) {
            writePrivate(path.join(checkpoint, name + '.' + phase), bytes);
          }
        }
      }

      const state: Row = {
        format: 'system-public-controller-update-v1',
        phase: 'inputs-verified',
        at: new Date().toISOString(),
        release,
        pipeline,
        controller: pulled,
        configurationBeforeSha256: bytesSha(raw),
        configurationAfterSha256: bytesSha(updated),
        configurationMetadata: metadata,
        previousController: {
          reference: config.BOOTSTRAPPER_IMAGE,
          imageId: original.system_bootstrapper_1.Image,
          restartPolicy: record(original.system_bootstrapper_1.HostConfig).RestartPolicy,
        },
      };

      if (stoppedId) {
        state.repairStoppedController = true;
        Object.assign(record(state.previousController), {
          containerId: stoppedId,
          state: original.system_bootstrapper_1.State,
        });
        state.previousRunnerContainerIds = Object.fromEntries(
          Object.entries(original)
            .filter(([name]) => name.startsWith('runner_docker_'))
            .map(([name, row]) => [name, row.Id]),
        );
      }

      if (pulledWizard) {
        Object.assign(state, {
          wizard: pulledWizard,
          publication,
          previousWizard: {
            reference: config.WIZARD_IMAGE,
            imageId: original.system_wizard_1.Image,
          },
        });
      }

      if (selected) {
        save(path.join(checkpoint, 'accepted-public-release.json'), accepted);
        state.releaseSelection = selected.selection;
      }

      save(path.join(checkpoint, 'operation.json'), state);
      const result = await this.updates.run(
        {
          record: state,
          baseline: baseline as unknown as Row,
          expectedBaseline: input.expectedBaseline ?? null,
          original,
          selection: (selected?.selection as unknown as Row) ?? null,
          stoppedId: stoppedId ?? null,
          pulled: { ...pulled },
          wizard: pulledWizard ? { ...pulledWizard } : null,
          publication,
          release,
          updated: updated.toString('base64'),
          metadata,
          leaseOperation: context.operation(),
          checkout: input.checkout,
        },
        cancellationPort(
          {
            journal: (value) => save(path.join(checkpoint, 'operation.json'), value),
            assertBaseline: (value) =>
              this.runtime.assertBaseline(context.config, value as unknown as RuntimeBaseline),
            verifySelection: (checkpointed) => {
              if (selected) {
                if (checkpointed) {
                  this.selections.verifyCheckpoint(checkpoint, selected.selection);
                } else {
                  this.selections.verify(context.config._main, selected.selection);
                }
              }
            },
            publicImages: () => this.runtime.publicImages(context.config, context.services()),
            pipeline: async () => {
              await authority.pipeline();
            },
            publicPair: () => authority.pair(controller, wizard!),
            syncIdle: () => this.preparation.syncIdle(context.config),
            currentServices: () => context.current(evidence, security, stoppedId),
            repairBaseline: (rows) =>
              context.repairBaseline(
                baseline as unknown as Row,
                rows as Record<string, ContainerRow>,
              ),
            critical: () => context.critical(),
            command: async (args, reference) => {
              await context.docker(args, 300, '', reference);
            },
            inspect: context.inspect,
            writeConfiguration: (bytes, meta) =>
              replaceOwned(context.config._main, Buffer.from(bytes, 'base64'), {
                mode: Number(meta.mode),
                uid: Number(meta.uid),
                gid: Number(meta.gid),
              }),
            writeSelection: () => {
              if (selected) {
                this.selections.write(
                  context.config._main,
                  checkpoint,
                  selected.selection,
                  'after',
                );
              }
            },
            now: () => new Date().toISOString(),
            reload: context.reload,
            saveBaseline: (value) => save(path.join(checkpoint, 'baseline-after.json'), value),
            waitReady: context.waitReady,
            services: () => context.services(),
            saveVerification: (value) => save(path.join(checkpoint, 'verification.json'), value),
          },
          input.signal,
        ),
      );
      failed = false;
      return result;
    } finally {
      context.finish(failed);
    }
  }

  private checkpointJournal(config: RuntimeConfig, checkpoint: string) {
    this.runtime.manifestAbsent(config);
    pairedCheckpoint(config._root, checkpoint);
    const bytes = readPrivateInput(path.join(checkpoint, 'operation.json'));
    const state = record(JSON.parse(bytes.toString()));
    ensure(
      state.format === 'system-public-controller-update-v1',
      'invalid-public-controller-operation',
    );
    return { bytes, state };
  }

  status(config: RuntimeConfig, checkpoint: string): Row {
    return this.checkpointJournal(config, checkpoint).state;
  }

  /** Confirm an already completed public rollback without restarting or replacing services. */
  async verifyCompletedPublicRollback(
    input: PairedRuntimeInput & { config: RuntimeConfig; checkpoint: string },
    expected: CompletedPublicRollback,
  ): Promise<void> {
    const { config, checkpoint } = input;
    const filename = path.join(checkpoint, 'operation.json');
    const { bytes: initial, state } = this.checkpointJournal(config, checkpoint);
    const operation = state.leaseOperation;
    ensure(
      state.phase === 'rolled-back' &&
        state.databaseRewound === false &&
        !state.repairStoppedController &&
        typeof operation === 'string' &&
        /^[a-f0-9]{32}$/.test(operation) &&
        Number.isFinite(Date.parse(String(state.rolledBackAt))) &&
        state.configurationBeforeSha256 === expected.configurationSha256 &&
        isDeepStrictEqual(state.release, expected.release) &&
        record(state.pipeline).authority === 'public-github-release' &&
        record(state.pipeline).provenanceSha256 === expected.provenanceSha256 &&
        record(state.publication).provenanceSha256 === expected.provenanceSha256,
      'completed-public-rollback-identity-mismatch',
    );
    this.source.verifyCheckout(state.release, input.checkout);
    const context = this.native.context(input, config);
    const locked = fs.lstatSync(path.join(config._root, 'configuration/.gitlab-upgrade-lock'), {
      throwIfNoEntry: false,
    });
    context.acquire(locked ? operation : undefined);
    let failed = true;
    try {
      context.stoppedIdle();
      ensure(
        readPrivateInput(filename).equals(initial),
        'completed-public-rollback-journal-changed',
      );
      const baseline = structuredClone(expected.baseline);
      const selected = record(baseline.selectedImages);
      const recovered = record(state.recoveredImages);
      for (const [role, name, previous] of [
        ['controller', 'system_bootstrapper_1', 'previousController'],
        ['wizard', 'system_wizard_1', 'previousWizard'],
      ]) {
        const original = record(selected[name]);
        const retained = record(expected.retainedImages[role]);
        const rolled = record(recovered[role]);
        const prior = record(state[previous]);
        ensure(
          imageId(original.imageId) &&
            typeof original.reference === 'string' &&
            retained.imageId === original.imageId &&
            typeof retained.sha256 === 'string' &&
            rolled.reference ===
              retainedRecoveryAlias(original.reference, original.imageId, retained.sha256) &&
            rolled.originalReference === original.reference &&
            rolled.imageId === original.imageId &&
            rolled.archiveSha256 === retained.sha256 &&
            rolled.file === retained.file &&
            prior.imageId === rolled.imageId &&
            prior.reference === rolled.reference &&
            prior.originalReference === original.reference,
          'completed-public-rollback-recovered-pair-mismatch',
        );
        original.reference = rolled.reference;
      }
      const selection = state.releaseSelection as ReleaseSelection | undefined;
      ensure(
        selection?.before['.release-images.json']?.sha256 === expected.selectionSha256,
        'completed-public-rollback-selection-required',
      );

      const receiptFile = path.join(path.dirname(config._main), '.release-images.recovered.json');
      const verificationFile = path.join(checkpoint, 'rollback-verification.json');
      const originalFile = path.join(checkpoint, 'main-before.env');
      const original = readPrivateInput(originalFile);
      ensure(
        bytesSha(original) === expected.configurationSha256,
        'completed-public-rollback-configuration-mismatch',
      );
      const restored = imageAssignment(
        imageAssignment(original, String(record(recovered.controller).reference)),
        String(record(recovered.wizard).reference),
        'WIZARD_IMAGE',
      );
      const restoredSha256 = bytesSha(restored);
      const receiptBytes = readPrivateInput(receiptFile, 16384);
      const savedReceipt = record(JSON.parse(receiptBytes.toString()));
      const verificationBytes = readPrivateInput(verificationFile);
      const savedVerification = record(JSON.parse(verificationBytes.toString()));
      ensure(
        state.recoveredConfigurationSha256 === restoredSha256 &&
          savedReceipt.format === 'system-public-recovered-images-v1' &&
          savedReceipt.checkpoint === checkpoint &&
          savedReceipt.configurationSha256 === restoredSha256 &&
          isDeepStrictEqual(savedReceipt.images, recovered) &&
          savedVerification.passed === true &&
          savedVerification.configurationUnchanged === true &&
          savedVerification.authenticatedFetchMatchesSavedBytes === true &&
          savedVerification.sourceCommit === baseline.sourceCommit &&
          savedVerification.sourceTree === baseline.sourceTree &&
          savedVerification.hostToolsRevision === baseline.hostToolsRevision &&
          record(savedVerification.runnerManagers).checked === true,
        'completed-public-rollback-verification-required',
      );
      const originalConfiguration = record(baseline.configurationFiles);
      ensure(
        originalConfiguration['configuration/.docker.env'] === expected.configurationSha256,
        'completed-public-rollback-baseline-mismatch',
      );
      originalConfiguration['configuration/.docker.env'] = restoredSha256;
      baseline.startedAt = state.rolledBackAt;
      const metadata = record(state.configurationMetadata);
      const revalidate = () => {
        context.stoppedIdle();
        this.selections.verifyCheckpoint(checkpoint, selection);
        this.selections.verify(config._main, selection);
        const live = readPrivateSnapshot(config._main);
        ensure(
          readPrivateInput(filename).equals(initial) &&
            readPrivateInput(receiptFile, 16384).equals(receiptBytes) &&
            readPrivateInput(verificationFile).equals(verificationBytes) &&
            readPrivateInput(originalFile).equals(original) &&
            live.bytes.equals(restored) &&
            (live.stat.mode & 0o7777) === metadata.mode &&
            live.stat.uid === metadata.uid &&
            live.stat.gid === metadata.gid,
          'completed-public-rollback-journal-changed',
        );
      };
      revalidate();
      const readiness = await context.waitReady(baseline);
      ensure(readiness.passed === true, 'completed-public-rollback-verification-required');
      revalidate();
      failed = false;
    } finally {
      context.finish(failed);
    }
  }

  async rollback(
    input: PairedRuntimeInput & {
      config: RuntimeConfig;
      checkpoint: string;
      retainedImages?: { directory: string; descriptors: Row };
    },
  ): Promise<Row> {
    const { checkpoint } = input,
      filename = path.join(checkpoint, 'operation.json'),
      { bytes: initial, state } = this.checkpointJournal(input.config, checkpoint);
    this.source.verifyCheckout(state.release, input.checkout);
    ensure(
      !['rolled-back', 'rolled-back-stopped'].includes(String(state.phase)) &&
        typeof state.leaseOperation === 'string',
      'controller-update-not-rollbackable',
    );
    const context = this.native.context(input, input.config);
    const locked = fs.existsSync(
      path.join(input.config._root, 'configuration/.gitlab-upgrade-lock'),
    );
    context.acquire(locked ? String(state.leaseOperation) : undefined);
    let failed = true;
    let failure: { error: unknown } | undefined;
    try {
      const assertJournal = () =>
        ensure(
          readPrivateInput(filename).equals(initial),
          'controller-rollback-checkpoint-changed',
        );
      assertJournal();
      const original = readPrivateInput(path.join(checkpoint, 'main-before.env')),
        baseline = record(
          JSON.parse(readPrivateInput(path.join(checkpoint, 'baseline-before.json')).toString()),
        ),
        selection = state.releaseSelection as ReleaseSelection | undefined;
      const verifyConfiguration = () =>
        ensure(
          bytesSha(original) === state.configurationBeforeSha256 &&
            [
              state.configurationBeforeSha256,
              state.configurationAfterSha256,
              state.recoveredConfigurationSha256,
            ].includes(bytesSha(fs.readFileSync(context.config._main))),
          'controller-rollback-configuration-changed',
        );
      verifyConfiguration();

      if (selection) {
        this.selections.verify(context.config._main, selection, true);
        this.selections.verifyCheckpoint(checkpoint, selection);
      }

      if (input.retainedImages) {
        ensure(state.wizard, 'retained-images-require-paired-rollback');
        context.pairedBaseline(baseline, state);
        await context.rollbackServices(baseline, state);
        const restored = await this.images.restoreRetained(
          input.retainedImages.directory,
          input.retainedImages.descriptors,
          { controller: record(state.previousController), wizard: record(state.previousWizard) },
          (args, timeout) => context.docker(args, timeout),
          () => {
            // Archive validation can refuse without changing the operation.
            // Publish ownership before the first mutation, even when the
            // initiating process never gets a result from that image load.
            assertOperationActive(input.signal);
            assertJournal();
            verifyConfiguration();
            const leaseOperation = context.operation();

            if (state.phase !== 'rollback-started' || state.leaseOperation !== leaseOperation) {
              const start = { ...state, leaseOperation, phase: 'rollback-started' };
              try {
                save(filename, start);
              } catch (error) {
                let unchanged = false;
                try {
                  unchanged = readPrivateInput(filename).equals(initial);
                } catch {
                  // An unreadable journal cannot prove that publication failed.
                }

                if (!unchanged) {
                  context.critical();
                }

                throw error;
              }
              Object.assign(state, start);
            }

            context.critical();
          },
        );
        ensure(
          !state.recoveredImages || isDeepStrictEqual(state.recoveredImages, restored),
          'retained-image-selection-changed',
        );
        state.recoveredImages = restored;
      }

      let before = original;

      if (state.recoveredImages) {
        for (const [role, key] of [
          ['controller', 'BOOTSTRAPPER_IMAGE'],
          ['wizard', 'WIZARD_IMAGE'],
        ]) {
          before = imageAssignment(
            before,
            String(record(record(state.recoveredImages)[role]).reference),
            key,
          );
        }
        state.recoveredConfigurationSha256 = bytesSha(before);
      }

      verifyConfiguration();

      if (state.recoveredImages) {
        for (const [role, key, name] of [
          ['controller', 'previousController', 'system_bootstrapper_1'],
          ['wizard', 'previousWizard', 'system_wizard_1'],
        ]) {
          const value = record(record(state.recoveredImages)[role]);
          Object.assign(record(state[key]), {
            reference: value.reference,
            originalReference: value.originalReference,
          });
          record(record(baseline.selectedImages)[name]).reference = value.reference;
        }
      }

      for (const key of ['previousController', ...(state.wizard ? ['previousWizard'] : [])]) {
        const image = record(state[key]);
        ensure(
          this.images.inspect(String(image.reference)).Id === image.imageId,
          'previous-controller-image-unavailable-or-retargeted',
        );
      }

      if (!input.retainedImages) {
        context.pairedBaseline(baseline, state);
        await context.rollbackServices(baseline, state);
      }

      const result = await this.rollbacks.run(
        {
          record: state,
          baseline,
          before: before.toString('base64'),
          selection: (selection as unknown as Row) ?? null,
          leaseOperation: context.operation(),
          checkpoint,
          checkout: input.checkout,
        },
        cancellationPort(
          {
            journal: (value) => save(filename, value),
            mainSha: () => bytesSha(fs.readFileSync(context.config._main)),
            pairedBaseline: (value) => context.pairedBaseline(value, state),
            verifySelection: (checkpointed) => {
              if (selection) {
                if (checkpointed) {
                  this.selections.verifyCheckpoint(checkpoint, selection);
                } else {
                  this.selections.verify(context.config._main, selection, true);
                }
              }
            },
            services: () => context.rollbackServices(baseline, state),
            stoppedIdle: context.stoppedIdle,
            repairPeers: (rows) => repairPeers(rows as Record<string, ContainerRow>),
            critical: context.critical,
            command: async (args, reference) => {
              await context.docker(args, 300, '', reference);
            },
            inspect: context.inspect,
            writeConfiguration: (bytes, meta) =>
              replaceOwned(context.config._main, Buffer.from(bytes, 'base64'), {
                mode: Number(meta.mode),
                uid: Number(meta.uid),
                gid: Number(meta.gid),
              }),
            recoveredReceipt: (value) =>
              save(
                path.join(path.dirname(context.config._main), '.release-images.recovered.json'),
                value,
              ),
            writeSelection: () => {
              if (selection) {
                this.selections.write(context.config._main, checkpoint, selection, 'before');
              }
            },
            reload: context.reload,
            restoreStopped: (value) => context.restoreStopped(value, state),
            waitReady: context.waitReady,
            inspectServices: () => context.services(),
            now: () => new Date().toISOString(),
            verification: (value) =>
              save(path.join(checkpoint, 'rollback-verification.json'), value),
          },
          input.signal,
        ),
      );
      failed = false;
      return result;
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      try {
        context.finish(failed);
      } catch (error) {
        if (failure) {
          throw new AggregateError(
            [failure.error, error],
            'controller-rollback-and-lease-settlement-failed',
            { cause: failure.error },
          );
        }

        throw error;
      }
    }
  }
}
