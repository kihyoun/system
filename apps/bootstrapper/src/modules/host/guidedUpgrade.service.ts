import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { fileLock } from '../../common/runtime/fileLock';
import { atomic } from '../gitlab-upgrade/checkpointFiles';
import { upgradeStatus } from '../gitlab-upgrade/status';
import { record } from '../release/sourceIdentity';
import { UpgradeReadCredentialService } from '../gitlab-provision/upgradeReadCredential.service';
import { readBackupPair } from '../storage/backupPair';
import { readBackupStatus } from '../storage/backupRecord';
import { validate as validateStorage } from '../storage/validation';
import {
  RuntimeVerificationService,
  serviceOrigin,
} from '../host-bootstrap/runtimeVerification.service';
import { CandidateGitLabService } from './candidateGitlab.service';
import { HostInstallService, requireValue as ensure } from './install';
import { assertOperationActive } from './operationCancellation';
import { bytesSha, directoryBarrier } from './releaseSelection.service';
import { readPrivateInput } from './privateInput';
import { PublicUpgradePreparationService } from './publicUpgradePreparation.service';
import { PublicUpgradeBackupService } from './publicUpgradeBackup.service';
import {
  PublicGitlabPrerequisiteService,
  type PublicGitlabInput,
} from './publicGitlabPrerequisite.service';
import { PublicUpgradeService, type PublicUpgradeInput } from './publicUpgrade.service';
import { UpgradePrerequisiteService } from './upgradePrerequisite.service';
import { upgradePath, type UpgradeEdge, semver } from './upgradeGraph';
import type { RuntimeConfig } from './runtimeInspection';

type Row = Record<string, unknown>;
type Phase =
  | 'planned'
  | 'pre-backup-started'
  | 'pre-backup-verified'
  | 'gitlab-started'
  | 'gitlab-verified'
  | 'paired-planning'
  | 'paired-planned'
  | 'paired-started'
  | 'verified'
  | 'paired-recovery-started'
  | 'paired-rolled-back'
  | 'gitlab-recovery-started'
  | 'gitlab-rolled-back';
type GuideOperation =
  | 'plan'
  | 'apply'
  | 'status'
  | 'recover-paired'
  | 'recover-gitlab'
  | 'backup'
  | 'recover-credential';
export interface GuidedUpgradeInput {
  operation: GuideOperation;
  checkout: string;
  persistenceEnv: string;
  directory: string;
  repository: string;
  target?: string;
  backupFile?: string;
  postBackupFile?: string;
  confirmation?: string;
  checkpointConfirmation?: string;
  timeout: number;
  backupTimeout: number;
  signal?: AbortSignal;
  progress?(phase: string): void;
}
interface GuidedPlan {
  format: 'system-guided-upgrade-plan-v1';
  edge: UpgradeEdge;
  checkout: string;
  persistenceEnv: string;
  directory: string;
  repository: string;
  timeout: number;
  backupTimeout: number;
  targetSha256: string;
  provenanceSha256: string;
  sourceRevision: string;
  configurationSha256: string;
  releaseSelectionSha256: string;
  persistenceSha256: string;
  backupFile: string;
  pairedBackupFile: string;
  postBackupFile?: string;
  pairedDirectory: string;
  initialPairedPlanSha256?: string;
  gitlab?: { directory: string; checkpoint: string; planSha256: string };
}
interface PostBackup {
  state: 'started' | 'verified' | 'failed' | 'unconfirmed';
  directory: string;
  file: string;
  operation?: string;
  receiptSha256?: string;
}
interface GuidedState {
  format: 'system-guided-upgrade-operation-v1';
  phase: Phase;
  planSha256: string;
  pairedPlanSha256?: string;
  gitlabCheckpointSha256?: string;
  postBackup?: PostBackup;
}
const sha = /^[a-f0-9]{64}$/;
const phaseNames: ReadonlySet<string> = new Set<Phase>([
  'planned',
  'pre-backup-started',
  'pre-backup-verified',
  'gitlab-started',
  'gitlab-verified',
  'paired-planning',
  'paired-planned',
  'paired-started',
  'verified',
  'paired-recovery-started',
  'paired-rolled-back',
  'gitlab-recovery-started',
  'gitlab-rolled-back',
]);
const exists = (filename: string) => fs.lstatSync(filename, { throwIfNoEntry: false });
const json = (filename: string) => record(JSON.parse(readPrivateInput(filename).toString()));
const write = (filename: string, value: unknown) => atomic(filename, JSON.stringify(value) + '\n');
const detail = (config: RuntimeConfig) => path.join(config._root, 'configuration');

function privateDirectory(directory: string, fresh = false): void {
  if (fresh) {
    ensure(!exists(directory), 'guided-upgrade-directory-already-exists');
    const parent = path.dirname(directory);
    let ancestor = parent;
    while (!exists(ancestor)) {
      ancestor = path.dirname(ancestor);
    }
    ensure(fs.realpathSync(ancestor) === ancestor, 'unsafe-guided-upgrade-directory');
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    ensure(fs.realpathSync(parent) === parent, 'unsafe-guided-upgrade-directory');
    fs.mkdirSync(directory, { mode: 0o700 });
    directoryBarrier(parent);
  }

  const stat = fs.lstatSync(directory);
  ensure(
    stat.isDirectory() &&
      fs.realpathSync(directory) === directory &&
      stat.uid === process.geteuid?.() &&
      (stat.mode & 0o077) === 0,
    'private-guided-upgrade-directory-required',
  );
}

@Injectable()
export class GuidedUpgradeService {
  constructor(
    private readonly host: HostInstallService,
    private readonly runtime: RuntimeVerificationService,
    private readonly preparation: PublicUpgradePreparationService,
    private readonly backup: PublicUpgradeBackupService,
    private readonly gitlab: PublicGitlabPrerequisiteService,
    private readonly paired: PublicUpgradeService,
    private readonly prerequisite: UpgradePrerequisiteService,
    private readonly credentials: UpgradeReadCredentialService,
    private readonly api: CandidateGitLabService,
  ) {}

  private gitlabInput(
    plan: GuidedPlan,
    input: GuidedUpgradeInput,
    operation: PublicGitlabInput['operation'],
    confirmation?: string,
  ): PublicGitlabInput {
    return {
      operation,
      checkout: plan.checkout,
      persistenceEnv: plan.persistenceEnv,
      directory: plan.gitlab!.directory,
      repository: plan.repository,
      target: plan.edge.to,
      timeout: plan.timeout,
      confirmation,
      signal: input.signal,
    };
  }

  private async pairedInput(
    plan: GuidedPlan,
    input: GuidedUpgradeInput,
    config: RuntimeConfig,
    operation: PublicUpgradeInput['operation'],
    confirmation?: string,
    beforeDispatch?: () => void,
  ) {
    const request: PublicUpgradeInput = {
      operation,
      checkout: plan.checkout,
      persistenceEnv: plan.persistenceEnv,
      directory: plan.pairedDirectory,
      repository: plan.repository,
      target: plan.edge.to,
      timeout: plan.timeout,
      backupTimeout: plan.backupTimeout,
      backupFile: plan.pairedBackupFile,
      gitlabCheckpoint: plan.gitlab?.checkpoint,
      confirmation,
      signal: input.signal,
      progress: input.progress,
    };

    if (operation === 'status') {
      return this.paired.execute(request);
    }

    return this.credentials.use(this.credentialOptions(input, config), (secret) => {
      const gitlabRead = this.api.withCredential(serviceOrigin(config, 'GITLAB'), secret);
      beforeDispatch?.();
      return this.paired.execute({ ...request, gitlabRead });
    });
  }

  private credentialOptions(input: GuidedUpgradeInput, config: RuntimeConfig) {
    return {
      directory: input.directory,
      checkout: input.checkout,
      configDirectory: path.join(config._root, 'gitlab/config'),
      signal: input.signal,
    };
  }

  private fingerprints(config: RuntimeConfig, persistenceEnv: string) {
    return {
      configurationSha256: bytesSha(readPrivateInput(config._main)),
      releaseSelectionSha256: bytesSha(
        readPrivateInput(path.join(detail(config), '.release-images.json')),
      ),
      persistenceSha256: bytesSha(readPrivateInput(persistenceEnv)),
    };
  }

  private async authority(plan: GuidedPlan, config: RuntimeConfig, before: boolean) {
    const target = await this.preparation.inputs(plan.repository, plan.edge.to, plan.checkout);
    ensure(
      bytesSha(target.raw) === plan.targetSha256 &&
        bytesSha(target.proofBytes) === plan.provenanceSha256 &&
        target.release.sourceRevision === plan.sourceRevision,
      'guided-upgrade-publication-changed',
    );
    this.paired.source.verifyCheckout(target.release, plan.checkout);
    const current = this.fingerprints(config, plan.persistenceEnv);
    ensure(
      current.persistenceSha256 === plan.persistenceSha256 &&
        (!before ||
          (current.configurationSha256 === plan.configurationSha256 &&
            current.releaseSelectionSha256 === plan.releaseSelectionSha256)),
      'guided-upgrade-installation-changed',
    );
    return target;
  }

  private async plan(input: GuidedUpgradeInput, config: RuntimeConfig): Promise<Row> {
    ensure(
      input.target && semver.test(input.target) && input.backupFile,
      'guided-target-and-backup-required',
    );
    const target = await this.preparation.inputs(input.repository, input.target, input.checkout);
    this.paired.source.verifyCheckout(target.release, input.checkout);
    const previous = await this.preparation.installed(
      config,
      input.repository,
      input.checkout,
      input.target,
    );
    const route = upgradePath(target.graph, String(previous.version), input.target);
    ensure(
      route.status === 'supported' && route.transitions.length === 1,
      'guided-upgrade-select-next-supported-release',
    );
    const edge = route.transitions[0];
    this.preparation.verifyHost(target.metadata);
    await this.preparation.syncIdle(config);
    const suffix = 'guided-' + path.basename(input.directory);
    const pairedBackupFile = edge.databaseMigration
      ? input.backupFile + '.paired.zip'
      : input.backupFile;
    const files = [
      ...new Set([
        input.backupFile,
        pairedBackupFile,
        ...(input.postBackupFile ? [input.postBackupFile] : []),
      ]),
    ];
    ensure(
      !input.postBackupFile || files.length === (edge.databaseMigration ? 3 : 2),
      'guided-upgrade-backup-filenames-must-differ',
    );
    for (const file of files) {
      await this.backup.target(config, file, input.checkout, input.persistenceEnv);
    }
    const saved: GuidedPlan = {
      format: 'system-guided-upgrade-plan-v1',
      edge,
      directory: input.directory,
      checkout: input.checkout,
      repository: input.repository,
      persistenceEnv: input.persistenceEnv,
      timeout: input.timeout,
      backupTimeout: input.backupTimeout,
      backupFile: input.backupFile,
      pairedBackupFile,
      postBackupFile: input.postBackupFile,
      pairedDirectory: path.join(config._root, 'recovery/public-upgrades', suffix),
      targetSha256: bytesSha(target.raw),
      provenanceSha256: bytesSha(target.proofBytes),
      sourceRevision: String(target.release.sourceRevision),
      ...this.fingerprints(config, input.persistenceEnv),
    };
    ensure(!exists(saved.pairedDirectory), 'guided-upgrade-paired-directory-already-exists');

    if (edge.databaseMigration) {
      const directory = path.join(detail(config), 'gitlab-prerequisites', suffix);
      saved.gitlab = { directory, checkpoint: '', planSha256: '' };
      const prepared = await this.gitlab.execute(this.gitlabInput(saved, input, 'prepare'));
      const expected = path.join(detail(config), 'gitlab-upgrades/public-' + suffix);
      ensure(prepared.checkpointDir === expected, 'guided-upgrade-gitlab-checkpoint-mismatch');
      const native = await this.gitlab.execute(this.gitlabInput(saved, input, 'plan'));
      ensure(
        native.checkpointDir === expected &&
          typeof native.planSha256 === 'string' &&
          sha.test(native.planSha256),
        'guided-upgrade-gitlab-plan-unverified',
      );
      saved.gitlab = { directory, checkpoint: expected, planSha256: native.planSha256 };
    } else {
      const paired = await this.pairedInput(saved, input, config, 'plan');
      const retained = bytesSha(readPrivateInput(path.join(saved.pairedDirectory, 'plan.json')));
      ensure(paired.confirmPlanSha256 === retained, 'guided-upgrade-paired-plan-mismatch');
      saved.initialPairedPlanSha256 = retained;
    }

    const filename = path.join(input.directory, 'plan.json');
    write(filename, saved);
    const planSha256 = bytesSha(readPrivateInput(filename));
    write(path.join(input.directory, 'operation.json'), {
      format: 'system-guided-upgrade-operation-v1',
      phase: saved.gitlab ? 'planned' : 'paired-planned',
      planSha256,
      pairedPlanSha256: saved.initialPairedPlanSha256,
    });
    return { ...saved, confirmPlanSha256: planSha256 };
  }

  private load(
    input: GuidedUpgradeInput,
    config: RuntimeConfig,
  ): { plan: GuidedPlan; state: GuidedState } {
    const bytes = readPrivateInput(path.join(input.directory, 'plan.json'));
    const plan = record(JSON.parse(bytes.toString())) as unknown as GuidedPlan;
    const state = json(path.join(input.directory, 'operation.json')) as unknown as GuidedState;
    const suffix = 'guided-' + path.basename(input.directory);
    ensure(
      plan.format === 'system-guided-upgrade-plan-v1' &&
        plan.directory === input.directory &&
        semver.test(plan.edge.from) &&
        semver.test(plan.edge.to) &&
        [
          plan.targetSha256,
          plan.provenanceSha256,
          plan.configurationSha256,
          plan.releaseSelectionSha256,
          plan.persistenceSha256,
        ].every((value) => typeof value === 'string' && sha.test(value)) &&
        plan.checkout === input.checkout &&
        plan.persistenceEnv === input.persistenceEnv &&
        plan.pairedDirectory === path.join(config._root, 'recovery/public-upgrades', suffix) &&
        !!plan.gitlab === plan.edge.databaseMigration &&
        (!plan.gitlab ||
          (plan.gitlab.directory === path.join(detail(config), 'gitlab-prerequisites', suffix) &&
            plan.gitlab.checkpoint ===
              path.join(detail(config), 'gitlab-upgrades/public-' + suffix) &&
            sha.test(plan.gitlab.planSha256))) &&
        state.format === 'system-guided-upgrade-operation-v1' &&
        phaseNames.has(state.phase) &&
        (state.pairedPlanSha256 === undefined || sha.test(state.pairedPlanSha256)) &&
        (!plan.initialPairedPlanSha256 ||
          state.pairedPlanSha256 === plan.initialPairedPlanSha256) &&
        (state.gitlabCheckpointSha256 === undefined || sha.test(state.gitlabCheckpointSha256)) &&
        state.planSha256 === bytesSha(bytes) &&
        (input.operation === 'status' || input.confirmation === state.planSha256),
      'guided-upgrade-approved-plan-mismatch',
    );
    return { plan, state };
  }

  private save(input: GuidedUpgradeInput, state: GuidedState, phase: Phase) {
    state.phase = phase;
    write(path.join(input.directory, 'operation.json'), state);
    input.progress?.(phase);
  }

  private verifyBackup(config: RuntimeConfig, directory: string, file: string) {
    const filename = path.join(directory, 'backup.json');
    const bytes = readPrivateInput(filename);
    const receipt = record(JSON.parse(bytes.toString()));
    ensure(
      receipt.configurationFile === file &&
        typeof receipt.operation === 'string' &&
        /^[a-f0-9]{32}$/.test(receipt.operation),
      'guided-upgrade-backup-receipt-mismatch',
    );
    const { seed } = validateStorage(
      {
        PERSISTENCE_MODE: config.PERSISTENCE_MODE,
        PERSISTENT_MOUNT: config.PERSISTENT_MOUNT,
        PERSISTENT_DIR: config._root,
        PERSISTENT_UUID: config.PERSISTENT_UUID,
        SEED_MOUNT: config.SEED_MOUNT,
        SEED_DIR: config.SEED_DIR,
        SEED_UUID: config.SEED_UUID,
      },
      fs.readFileSync,
      '',
    );
    const { pair } = readBackupPair(detail(config), receipt.operation, seed);
    ensure(
      pair.configuration.sha256 === receipt.sha256 &&
        bytesSha(readPrivateInput(file, 64 * 1024 ** 2)) === receipt.sha256 &&
        pair.seed.manifestSha256 === record(receipt.seed).manifestSha256,
      'guided-upgrade-backup-receipt-mismatch',
    );
    return { operation: receipt.operation, receiptSha256: bytesSha(bytes) };
  }

  private failedBackup(config: RuntimeConfig, directory: string): string | undefined {
    try {
      const id = json(path.join(directory, 'backup-operation.json')).id;

      if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) {
        return;
      }

      const status = readBackupStatus(detail(config), id);

      if (
        ['failed', 'partial'].includes(status.state) &&
        !exists(path.join(detail(config), '.storage-operation-lock'))
      ) {
        return id;
      }
    } catch {
      // An unavailable receipt cannot establish a settled failure.
    }
  }

  private async apply(
    input: GuidedUpgradeInput,
    config: RuntimeConfig,
    plan: GuidedPlan,
    state: GuidedState,
  ) {
    ensure(
      !state.phase.includes('recover') && !state.phase.includes('rolled-back'),
      'guided-upgrade-recovery-already-started',
    );
    const target = await this.authority(
      plan,
      config,
      ['planned', 'pre-backup-started', 'pre-backup-verified'].includes(state.phase) ||
        (!plan.gitlab && state.phase === 'paired-planned'),
    );

    if (plan.gitlab) {
      const directory = path.join(input.directory, 'pre-migration-backup');

      if (state.phase === 'planned') {
        await this.preparation.installed(config, plan.repository, plan.checkout, plan.edge.to);
        await this.backup.target(config, plan.backupFile, plan.checkout, plan.persistenceEnv);
        privateDirectory(directory, true);
        this.save(input, state, 'pre-backup-started');
        await this.backup.matching(
          config,
          directory,
          { configurationBackup: plan.backupFile, configurationSha256: plan.configurationSha256 },
          plan.backupTimeout,
          input.signal,
          input.progress,
        );
      }

      if (state.phase === 'pre-backup-started') {
        this.verifyBackup(config, directory, plan.backupFile);
        this.save(input, state, 'pre-backup-verified');
      }

      if (state.phase === 'pre-backup-verified') {
        const native = await this.gitlab.execute(this.gitlabInput(plan, input, 'plan'));
        ensure(native.planSha256 === plan.gitlab.planSha256, 'guided-upgrade-gitlab-plan-changed');
        assertOperationActive(input.signal);
        this.save(input, state, 'gitlab-started');
        await this.gitlab.execute(this.gitlabInput(plan, input, 'promote', plan.gitlab.planSha256));
      }

      if (state.phase === 'gitlab-started') {
        const status = await this.gitlab.execute(this.gitlabInput(plan, input, 'status'));
        ensure(
          status.phase === 'promoted' &&
            status.locked === false &&
            status.checkpointDir === plan.gitlab.checkpoint,
          'guided-upgrade-gitlab-outcome-unconfirmed',
        );
        const cold = this.prerequisite.verify(
          config._root,
          plan.gitlab.checkpoint,
          plan.sourceRevision,
          target.security,
        );
        ensure(
          cold.checkpointSha256 === status.checkpointSha256 && sha.test(cold.checkpointSha256),
          'guided-upgrade-cold-checkpoint-mismatch',
        );
        state.gitlabCheckpointSha256 = cold.checkpointSha256;
        this.save(input, state, 'gitlab-verified');
      }
    }

    if (state.phase === 'planned' || state.phase === 'gitlab-verified') {
      this.save(input, state, 'paired-planning');
      await this.pairedInput(plan, input, config, 'plan');
    }

    if (state.phase === 'paired-planning') {
      const bytes = readPrivateInput(path.join(plan.pairedDirectory, 'plan.json'));
      const paired = record(JSON.parse(bytes.toString()));
      ensure(
        paired.format === 'system-public-upgrade-plan-v1' &&
          paired.targetVersion === plan.edge.to &&
          paired.installedVersion === plan.edge.from &&
          paired.repository === plan.repository &&
          paired.targetSha256 === plan.targetSha256 &&
          paired.provenanceSha256 === plan.provenanceSha256 &&
          paired.configurationBackup === plan.pairedBackupFile &&
          paired.configurationSha256 === bytesSha(readPrivateInput(config._main)) &&
          (!plan.gitlab ||
            (record(paired.gitlabPrerequisite).checkpoint === plan.gitlab.checkpoint &&
              record(paired.gitlabPrerequisite).checkpointSha256 === state.gitlabCheckpointSha256)),
        'guided-upgrade-paired-plan-mismatch',
      );
      state.pairedPlanSha256 = bytesSha(bytes);
      this.save(input, state, 'paired-planned');
    }

    if (state.phase === 'paired-planned') {
      assertOperationActive(input.signal);
      this.save(input, state, 'paired-started');
      await this.pairedInput(plan, input, config, 'apply', state.pairedPlanSha256);
    }

    if (state.phase === 'paired-started') {
      const parsed = await this.pairedInput(plan, input, config, 'status');
      const native = record(parsed.operation);
      ensure(
        parsed.controller === 'completed' &&
          native.phase === 'completed' &&
          native.version === plan.edge.to &&
          native.sourceRevision === plan.sourceRevision &&
          native.dataSampleVerified === true &&
          native.configurationPreserved === true &&
          native.runnerRegistryOperationalChecks === true,
        'guided-upgrade-paired-outcome-unconfirmed',
      );
      this.save(input, state, 'verified');
    }

    ensure(state.phase === 'verified', 'guided-upgrade-outcome-unconfirmed');
  }

  private async postBackup(
    input: GuidedUpgradeInput,
    config: RuntimeConfig,
    plan: GuidedPlan,
    state: GuidedState,
    file: string,
  ) {
    ensure(state.phase === 'verified', 'guided-upgrade-verification-required-before-backup');
    ensure(
      file !== plan.backupFile && file !== plan.pairedBackupFile,
      'guided-upgrade-backup-filenames-must-differ',
    );
    const old = state.postBackup;

    if (old?.state === 'verified') {
      ensure(file === old.file, 'guided-post-backup-already-verified-for-another-path');
      this.verifyBackup(config, old.directory, old.file);
      return;
    }

    if (old?.state === 'started' || old?.state === 'unconfirmed') {
      const completed = path.join(old.directory, 'backup.json');

      if (exists(completed)) {
        state.postBackup = {
          ...old,
          ...this.verifyBackup(config, old.directory, old.file),
          state: 'verified',
        };
        this.save(input, state, 'verified');
        ensure(file === old.file, 'guided-post-backup-already-verified-for-another-path');
        return;
      }

      const id = this.failedBackup(config, old.directory);
      ensure(id, 'guided-post-backup-outcome-unconfirmed');
      state.postBackup = { ...old, operation: id, state: 'failed' };
      this.save(input, state, 'verified');
    }

    await this.authority(plan, config, false);
    const running = await this.preparation.installed(config, plan.repository, plan.checkout);
    ensure(
      running.version === plan.edge.to && record(running.source).revision === plan.sourceRevision,
      'guided-post-backup-runtime-changed',
    );
    await this.backup.target(config, file, plan.checkout, plan.persistenceEnv);
    const directory = path.join(input.directory, 'post-backup-' + randomBytes(12).toString('hex'));
    privateDirectory(directory, true);
    state.postBackup = { state: 'started', directory, file };
    this.save(input, state, 'verified');
    try {
      await this.backup.matching(
        config,
        directory,
        {
          configurationBackup: file,
          configurationSha256: bytesSha(readPrivateInput(config._main)),
        },
        plan.backupTimeout,
        input.signal,
        input.progress,
      );
      state.postBackup = {
        ...state.postBackup,
        ...this.verifyBackup(config, directory, file),
        state: 'verified',
      };
    } catch {
      const operation = this.failedBackup(config, directory);
      state.postBackup = {
        ...state.postBackup,
        operation,
        state: operation ? 'failed' : 'unconfirmed',
      };
    }
    this.save(input, state, 'verified');
  }

  async execute(input: GuidedUpgradeInput): Promise<Row> {
    ensure(
      this.host.rootUser() &&
        [input.checkout, input.persistenceEnv, input.directory].every(
          (name) => path.isAbsolute(name) && path.resolve(name) === name,
        ),
      'guided-upgrade-private-host-inputs-required',
    );
    ensure(
      Number.isInteger(input.timeout) &&
        input.timeout >= 60 &&
        input.timeout <= 1800 &&
        Number.isInteger(input.backupTimeout) &&
        input.backupTimeout >= 60 &&
        input.backupTimeout <= 7200,
      'guided-upgrade-bounded-timeouts-required',
    );
    assertOperationActive(input.signal);
    const config = await this.runtime.settings(
      input.persistenceEnv,
      input.checkout,
      { ...this.host.environment, PERSISTENCE_CHECK_ONLY: '1' },
      input.signal,
    );
    ensure(
      path.dirname(input.directory) === path.join(config._root, 'recovery/guided-upgrades') &&
        /^[a-z0-9][a-z0-9-]{0,60}$/.test(path.basename(input.directory)),
      'invalid-guided-upgrade-directory',
    );

    if (input.operation === 'plan') {
      privateDirectory(input.directory, !exists(input.directory));
    } else {
      privateDirectory(input.directory);
    }

    const reviewed = () =>
      exists(path.join(input.directory, 'plan.json')) &&
      exists(path.join(input.directory, 'operation.json'));
    const partial = () => ({
      phase: 'plan-unconfirmed',
      credential: this.credentials.inspect(input.directory)?.state ?? 'unused',
    });

    if (input.operation === 'status') {
      if (!reviewed()) {
        return partial();
      }

      const { plan, state } = this.load(input, config);
      const report = this.report(input, plan, state);

      if (plan.gitlab) {
        try {
          const native = upgradeStatus(plan.gitlab.checkpoint, detail(config));
          report.gitlabRecovery = {
            phase:
              typeof native.phase === 'string' && /^[a-z][a-z0-9-]*$/.test(native.phase)
                ? native.phase
                : 'unconfirmed',
            locked: native.locked,
            checkpointSha256:
              typeof native.checkpointSha256 === 'string' && sha.test(native.checkpointSha256)
                ? native.checkpointSha256
                : undefined,
          };
        } catch {
          report.gitlabRecovery = { phase: 'unconfirmed' };
        }
      }

      return report;
    }

    const leave = fileLock(path.join(detail(config), '.guided-upgrade.lock'));
    try {
      if (input.operation === 'recover-credential' && !reviewed()) {
        await this.credentials.reconcile(this.credentialOptions(input, config));
        return partial();
      }

      if (input.operation === 'plan' && !exists(path.join(input.directory, 'plan.json'))) {
        return await this.plan(input, config);
      }

      const { plan, state } = this.load(
        { ...input, operation: input.operation === 'plan' ? 'status' : input.operation },
        config,
      );

      if (input.operation === 'plan') {
        ensure(
          input.target === plan.edge.to &&
            input.repository === plan.repository &&
            input.backupFile === plan.backupFile &&
            input.postBackupFile === plan.postBackupFile,
          'guided-upgrade-different-plan-directory-required',
        );
        return { ...plan, confirmPlanSha256: state.planSha256 };
      }

      if (input.operation === 'recover-credential') {
        await this.credentials.reconcile(this.credentialOptions(input, config));
      } else if (input.operation === 'apply') {
        this.requireCredentialSettled(input.directory);
        await this.apply(input, config, plan, state);

        if (plan.postBackupFile && !state.postBackup) {
          try {
            const after = await this.runtime.settings(
              plan.persistenceEnv,
              plan.checkout,
              { ...this.host.environment, PERSISTENCE_CHECK_ONLY: '1' },
              input.signal,
            );
            ensure(
              after._root === config._root && after._main === config._main,
              'guided-post-backup-runtime-changed',
            );
            await this.postBackup(input, after, plan, state, plan.postBackupFile);
          } catch {
            state.postBackup = { state: 'failed', directory: '', file: plan.postBackupFile };
            this.save(input, state, 'verified');
          }
        }
      } else if (input.operation === 'backup') {
        this.requireCredentialSettled(input.directory);
        ensure(input.postBackupFile, 'guided-post-backup-filename-required');
        await this.postBackup(input, config, plan, state, input.postBackupFile);
      } else if (input.operation === 'recover-paired' && state.phase !== 'paired-rolled-back') {
        this.requireCredentialSettled(input.directory);
        ensure(
          state.pairedPlanSha256 &&
            ['paired-started', 'verified', 'paired-recovery-started'].includes(state.phase),
          'guided-paired-recovery-not-started',
        );

        let native = await this.pairedInput(plan, input, config, 'status');
        const rollback = (value: Row) =>
          value.controller === 'rolled-back' &&
          record(value.operation).phase === 'rolled-back' &&
          record(value.operation).databaseRewound === false;

        if (!rollback(native)) {
          ensure(native.controller !== 'not-started', 'guided-paired-recovery-not-started');

          if (state.phase === 'paired-recovery-started') {
            ensure(
              ['rollback-started', 'rolled-back'].includes(String(native.controller)),
              'guided-paired-recovery-unconfirmed',
            );
          }

          // Native recovery resumes its exact owned lease or verifies an
          // already completed rollback before closing the public journal.
          await this.pairedInput(plan, input, config, 'recover', state.pairedPlanSha256, () => {
            assertOperationActive(input.signal);

            if (state.phase !== 'paired-recovery-started') {
              this.save(input, state, 'paired-recovery-started');
            }
          });
          native = await this.pairedInput(plan, input, config, 'status');
        }

        ensure(rollback(native), 'guided-paired-recovery-unconfirmed');
        this.save(input, state, 'paired-rolled-back');
      } else if (input.operation === 'recover-gitlab' && state.phase === 'gitlab-rolled-back') {
        ensure(
          state.gitlabCheckpointSha256 &&
            input.checkpointConfirmation === state.gitlabCheckpointSha256,
          'guided-gitlab-rollback-checkpoint-confirmation-mismatch',
        );
      } else if (input.operation === 'recover-gitlab') {
        this.requireCredentialSettled(input.directory);

        if (plan.gitlab && state.phase === 'gitlab-started' && !state.gitlabCheckpointSha256) {
          const native = await this.gitlab.execute(this.gitlabInput(plan, input, 'status'));
          ensure(
            native.checkpointDir === plan.gitlab.checkpoint &&
              typeof native.checkpointSha256 === 'string' &&
              sha.test(native.checkpointSha256),
            'guided-gitlab-cold-checkpoint-unverified',
          );
          state.gitlabCheckpointSha256 = native.checkpointSha256;
        }

        ensure(
          plan.gitlab &&
            state.gitlabCheckpointSha256 &&
            input.checkpointConfirmation === state.gitlabCheckpointSha256 &&
            [
              'gitlab-started',
              'gitlab-verified',
              'paired-planning',
              'paired-planned',
              'paired-rolled-back',
              'gitlab-recovery-started',
            ].includes(state.phase),
          'guided-gitlab-recovery-requires-cold-checkpoint-and-settled-paired-boundary',
        );

        if (state.phase !== 'gitlab-recovery-started') {
          const rollback = this.gitlabInput(plan, input, 'rollback', state.gitlabCheckpointSha256);

          if (state.phase === 'paired-rolled-back') {
            rollback.pairedCheckpoint = String(
              json(path.join(plan.pairedDirectory, 'plan.json')).checkpoint,
            );
          }

          this.save(input, state, 'gitlab-recovery-started');
          await this.gitlab.execute(rollback);
        }

        const rolled = await this.gitlab.execute(this.gitlabInput(plan, input, 'status'));
        ensure(
          rolled.phase === 'restored-checkpoint' &&
            rolled.locked === false &&
            rolled.checkpointSha256 === state.gitlabCheckpointSha256,
          'guided-gitlab-recovery-unconfirmed',
        );
        this.save(input, state, 'gitlab-rolled-back');
      }

      return this.report(input, plan, state);
    } finally {
      leave();
    }
  }

  private report(input: GuidedUpgradeInput, plan: GuidedPlan, state: GuidedState): Row {
    return {
      ...state,
      target: plan.edge.to,
      gitlabCheckpoint: plan.gitlab?.checkpoint,
      pairedDirectory: plan.pairedDirectory,
      credential: this.credentials.inspect(input.directory)?.state ?? 'unused',
      upgrade: state.phase === 'verified' ? 'verified' : 'inspect-phase',
      postBackup: state.postBackup ?? { state: 'available-on-request' },
    };
  }

  private requireCredentialSettled(directory: string): void {
    const receipt = this.credentials.inspect(directory);
    ensure(
      !receipt || receipt.state === 'revoked',
      'upgrade-read-credential-reconciliation-required',
    );
  }
}
