import { sourceCheckoutRoot } from '../../common/runtime/installationPaths';
import {
  cliArtifactFiles,
  selectedCliArtifact,
  validateCliCompanion,
} from '../project-ci/cliArtifact';
import { helperInventory } from './helperInventory';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nativeProcess } from '../../common/runtime/process';
import { atomic, hash, signature } from './productionSession';
import {
  SourceIdentity,
  SourceSnapshot,
  UpgradeReceipt,
  Workflow,
  BuildReservation,
  EnvironmentReservation,
  UpgradePlan,
  UpgradeCheckpoint,
  CommitAction,
  FileRow,
  TreeRow,
  ProjectRow,
  CommitRow,
  BranchRow,
  MrRow,
  PipelineRow,
  JobRow,
  ArtifactRow,
  UpgradeOptions,
  UpgradeRequest,
} from './upgradeTypes';
const sourceRoot = sourceCheckoutRoot();
import { validate, safePath, sourceMetadata } from '../source-preparation/wizardSource.service';
import * as builds from './buildRecipe.service';
import * as environments from './environmentRecipe.service';
const sourceReceiptPath = '.system-bootstrapper/wizard-source.json';
const buildReceiptPath = '.system-bootstrapper/wizard-build.json';
const environmentReceiptPath = '.system-bootstrapper/wizard-environments.json';
const ci = '.system-bootstrapper/ci.yml';
const projectConfigurationPrefix = '# BOOTSTRAPPER_PROJECT=';
const sha = (value: string | undefined) => /^[a-f0-9]{40}$/.test(value || '');
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export function publicSetting(text: string, key: string) {
  const found = text
    .split('\n')
    .map((line) =>
      /^(?:export )?([A-Z_]+)=(?:'([^']*)'|"([^"$`\\]*)"|([A-Za-z0-9_./:@+-]+))\s*$/.exec(line),
    )
    .filter((match) => match?.[1] === key)
    .pop();
  return found && (found[2] ?? found[3] ?? found[4]);
}
export function readConfiguration(file: string) {
  const text = fs.readFileSync(file, 'utf8');
  signature(text);
  const markers = text.split('\n').filter((line) => line.startsWith(projectConfigurationPrefix));

  if (markers.length !== 1) {
    throw Error('Expected one canonical project receipt.');
  }

  const receipt: UpgradeReceipt = JSON.parse(
    Buffer.from(markers[0].slice(projectConfigurationPrefix.length), 'base64').toString(),
  );

  if (receipt.repository?.managementMode === 'source-primary') {
    throw Error(
      'Source-primary Wizard changes use native repository merge requests; legacy import/upgrade is disabled.',
    );
  }

  if (
    !receipt.defaultProject ||
    receipt.template !== 'wizard' ||
    receipt.state !== 'complete' ||
    !receipt.repository?.systemProject ||
    receipt.repository.ciPath !== ci ||
    !sha(receipt.wizardWorkflow?.importCommit)
  ) {
    throw Error('Canonical managed Wizard ownership changed.');
  }

  const environment = receipt.wizardWorkflow.environments;

  if (
    !environment ||
    environment.phase !== 'ready' ||
    environment.controller !== 'system_bootstrapper_1' ||
    Object.values(environment.deployments || {}).some(
      (slot) => slot?.active || slot?.pending || slot?.retired?.length,
    )
  ) {
    throw Error(
      'Stop active environments and reconcile pending or retired leases before upgrading.',
    );
  }

  return { text, receipt };
}
export function sourceMarker(receipt: UpgradeReceipt, snapshot: SourceSnapshot) {
  return JSON.stringify({
    version: 1,
    operation: receipt.operation,
    sourceRevision: snapshot.sourceRevision,
    manifestHash: snapshot.manifestHash,
    ...sourceMetadata(snapshot),
  });
}
export function buildMarker(build: BuildReservation, workflow: Workflow) {
  return JSON.stringify({
    version: 1,
    operation: build.operation,
    recipeHash: build.recipeHash,
    sourceRevision: workflow.sourceRevision,
    importCommit: workflow.importCommit,
  });
}
export function environmentMarker(environment: EnvironmentReservation, parent: string) {
  return JSON.stringify({
    version: 1,
    operation: environment.operation,
    recipeHash: environment.recipeHash,
    settingsHash: environment.settingsHash,
    helperImage: environment.helperImage,
    controller: environment.controller,
    parentCommit: parent,
  });
}
export class Upgrade {
  readonly config: string;
  readonly directory: string;
  readonly mainConfig: string;
  readonly lock: string;
  readonly helperImage: string;
  readonly buildProfile: string;
  readonly snapshot: SourceSnapshot;
  readonly request: UpgradeRequest;
  readonly checkHelper: () => void | Promise<void>;
  readonly token: string;

  constructor(options: UpgradeOptions) {
    this.config = options.config || '/state/.projects.env/.wizard.env';
    this.directory = options.directory || '/state/wizard-upgrades';
    this.mainConfig =
      options.mainConfig || path.join(path.dirname(path.dirname(this.config)), '.docker.env');
    this.lock = this.config + '.environments.lock';
    this.helperImage = options.helperImage;

    if (!/^sha256:[a-f0-9]{64}$/.test(this.helperImage || '')) {
      throw Error('Configure the reviewed immutable clean helper image.');
    }

    // An explicit target keeps existing build-only checkpoint identities stable.
    this.buildProfile =
      options.buildProfile === undefined ? 'node24-vite8-cleanup-v2' : options.buildProfile;

    if (
      ![
        'node24-vite8-cleanup-v2',
        'node24-vite8-overview-v3',
        'node24-vite8-ca-v4',
        'node24-vite8-quickstart-v5',
        'node24-vite8-typed-v6',
        'node24-vite8-cli-v7',
      ].includes(this.buildProfile)
    ) {
      throw Error('Configure a known modern Wizard build upgrade profile.');
    }

    this.snapshot = validate(
      options.snapshot ||
        JSON.parse(
          fs.readFileSync(path.join(sourceRoot, 'assets/wizard-source/snapshot.json'), 'utf8'),
        ),
    );
    this.request = options.request || this.api(options.credentialFile);
    this.checkHelper = options.checkHelper || this.verifyHelper.bind(this);
    this.token = crypto.randomBytes(24).toString('hex');
  }

  api(file: string | undefined): UpgradeRequest {
    if (!file) {
      throw Error('API credential file must be private.');
    }

    const info = fs.statSync(file);

    if (!info.isFile() || info.mode & 0o077) {
      throw Error('API credential file must be private.');
    }

    const credential = JSON.parse(fs.readFileSync(file, 'utf8'));
    const base = new URL(
      credential.baseUrl.replace(/\/$/, '').replace(/\/api\/v4$/, '') + '/api/v4/',
    );
    const main = fs.readFileSync(this.mainConfig, 'utf8');
    signature(main);

    if (
      base.protocol !== 'https:' ||
      base.pathname !== '/api/v4/' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.host !== publicSetting(main, 'GITLAB_HOST') ||
      typeof credential.token !== 'string' ||
      !credential.token
    ) {
      throw Error('Use a private TLS-verified GitLab credential file.');
    }

    return async (method, route, body, expected = 200) => {
      const target = new URL(route, base);

      if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) {
        throw Error('Invalid GitLab route.');
      }

      try {
        const response = await fetch(target, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(120000),
          headers: { 'PRIVATE-TOKEN': credential.token, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });

        if (response.status !== expected) {
          throw Error('status');
        }

        const text = await response.text();

        if (text.length > 16000000) {
          throw Error('size');
        }

        return JSON.parse(text);
      } catch (_) {
        throw Error('GitLab upgrade request failed; inspect the same checkpoint before retrying.');
      }
    };
  }

  async get<T>(route: string): Promise<T> {
    return (await this.request('GET', route)) as T;
  }

  prefix(receipt: UpgradeReceipt) {
    return 'projects/' + receipt.repository.id + '/';
  }

  async file(receipt: UpgradeReceipt, name: string, ref: string) {
    if (!safePath(name) || !(sha(ref) || /^[A-Za-z0-9_./-]+$/.test(ref))) {
      throw Error('Invalid repository file identity.');
    }

    return this.get<FileRow>(
      this.prefix(receipt) +
        'repository/files/' +
        encodeURIComponent(name) +
        '?ref=' +
        encodeURIComponent(ref),
    );
  }

  content(row: FileRow) {
    return Buffer.from(row.content.replace(/\n/g, ''), 'base64');
  }

  async branch(receipt: UpgradeReceipt, branch = receipt.repository.defaultBranch) {
    return (
      await this.get<BranchRow>(
        this.prefix(receipt) + 'repository/branches/' + encodeURIComponent(branch),
      )
    ).commit.id;
  }

  async matching(
    receipt: UpgradeReceipt,
    name: string,
    content: string | Buffer,
    ref: string,
    commit?: string,
  ) {
    const row = await this.file(receipt, name, ref);

    if (
      !this.content(row).equals(Buffer.isBuffer(content) ? content : Buffer.from(content)) ||
      (commit && row.last_commit_id !== commit)
    ) {
      throw Error('Managed Wizard content changed: ' + name);
    }

    return row;
  }

  async project(receipt: UpgradeReceipt) {
    const row = await this.get<ProjectRow>('projects/' + receipt.repository.id);

    if (
      row.visibility !== 'private' ||
      row.id !== receipt.repository.id ||
      row.path_with_namespace !== receipt.repository.path ||
      row.default_branch !== receipt.repository.defaultBranch ||
      row.ci_config_path !== ci ||
      row.description !== 'System Bootstrapper operation ' + receipt.operation
    ) {
      throw Error('Canonical GitLab project identity changed.');
    }

    return row;
  }

  recipe(logo: string, environment: EnvironmentReservation) {
    return environments.generate(logo, environment);
  }

  verifyHelper() {
    // Hash the entire helper dependency tree, not just its entrypoint. The
    // container has no network, credentials, volume, socket or writable root.
    const expected = helperInventory();
    try {
      const output = nativeProcess.run(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--read-only',
          '--memory',
          '128m',
          '--cpus',
          '0.5',
          '--pids-limit',
          '64',
          '--entrypoint',
          'node',
          this.helperImage,
          '/system/dist/cli/main.js',
          'helper-inventory-verify',
          expected,
        ],
        { timeout: 60000, maxBuffer: 2000000 },
      ).stdout;

      if (output !== 'verified') {
        throw Error('proof');
      }
    } catch (_) {
      throw Error(
        'The clean helper image does not contain the reviewed modern helper dependency tree.',
      );
    }
  }

  async tree(receipt: UpgradeReceipt, ref: string) {
    const rows = [];
    for (let page = 1; page <= 20; page++) {
      const found = await this.get<TreeRow[]>(
        this.prefix(receipt) +
          'repository/tree?recursive=true&per_page=100&page=' +
          page +
          '&ref=' +
          ref,
      );
      rows.push(...found);

      if (found.length < 100) {
        return rows;
      }
    }
    throw Error('Wizard repository tree exceeds its inspection bound.');
  }

  async originalSource(receipt: UpgradeReceipt) {
    const workflow = receipt.wizardWorkflow,
      files = [];
    for (const entry of await this.tree(receipt, workflow.importCommit)) {
      if (entry.type !== 'blob' || entry.path === ci || entry.path === sourceReceiptPath) {
        continue;
      }

      const row = await this.file(receipt, entry.path, workflow.importCommit);

      if (row.last_commit_id !== workflow.importCommit) {
        continue;
      }

      const content = this.content(row);
      files.push({
        path: entry.path,
        mode: row.execute_filemode ? '100755' : '100644',
        sha256: hash(content),
        content: content.toString('base64'),
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
    const companion = files.some((file) => file.path === '.gitlab/producer-v3.json')
      ? validateCliCompanion(
          JSON.parse(
            Buffer.from(
              files.find((file) => file.path === '.gitlab/cli/system-bootstrapper.tgz.json')
                ?.content || '',
              'base64',
            ).toString(),
          ),
        )
      : undefined;
    return validate({
      version: companion ? 3 : workflow.sourceLayout ? 2 : 1,
      ...(companion ? { cliArtifact: companion } : {}),
      sourceRevision: workflow.sourceRevision,
      ...sourceMetadata(workflow),
      manifestHash: workflow.manifestHash,
      files,
    });
  }

  operation(receipt: UpgradeReceipt, logo: string, buildOnly = false) {
    return hash(
      JSON.stringify(
        buildOnly
          ? {
              version: 1,
              scope: 'build-environment',
              registration: receipt.operation,
              importCommit: receipt.wizardWorkflow.importCommit,
              helper: this.helperImage,
              buildRecipeHash: builds.generate(logo, this.buildProfile).recipeHash,
            }
          : {
              version: 1,
              registration: receipt.operation,
              source: this.snapshot.manifestHash,
              helper: this.helperImage,
            },
      ),
    ).slice(0, 48);
  }

  async preservedTree(receipt: UpgradeReceipt, ref: string, managedPaths: string[]) {
    const managed = new Set(managedPaths),
      files = [];
    for (const entry of await this.tree(receipt, ref)) {
      if (entry.type === 'tree' || managed.has(entry.path)) {
        continue;
      }

      if (!safePath(entry.path)) {
        throw Error('Invalid preserved Wizard path.');
      }

      if (entry.type === 'commit' && entry.mode === '160000' && sha(entry.id)) {
        files.push({ path: entry.path, mode: entry.mode, commit: entry.id });
        continue;
      }

      if (entry.type !== 'blob' || !['100644', '100755', '120000'].includes(entry.mode)) {
        throw Error('Unsupported preserved Wizard tree entry.');
      }

      const row = await this.file(receipt, entry.path, ref);

      if (!sha(row.last_commit_id)) {
        throw Error('Invalid preserved Wizard file history.');
      }

      files.push({
        path: entry.path,
        mode: entry.mode,
        sha256: hash(this.content(row)),
        lastCommit: row.last_commit_id,
      });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  }

  async verifyPreserved(checkpoint: UpgradeCheckpoint, ref: string) {
    const actual = await this.preservedTree(
      checkpoint.receipt,
      ref,
      checkpoint.plan.managedPaths || [],
    );

    if (hash(JSON.stringify(actual)) !== checkpoint.plan.preservedTreeHash) {
      throw Error('Preserved Wizard source or import history changed.');
    }
  }

  async plan(buildOnly = false) {
    const current = readConfiguration(this.config),
      { receipt, text } = current,
      workflow = receipt.wizardWorkflow;
    const main = fs.readFileSync(this.mainConfig, 'utf8');
    signature(main);
    const project = await this.project(receipt);
    const head = await this.branch(receipt);

    if (!sha(head)) {
      throw Error('Invalid canonical branch head.');
    }

    const original = await this.originalSource(receipt),
      logo = text.slice(0, 1184);
    await this.matching(
      receipt,
      sourceReceiptPath,
      sourceMarker(receipt, original),
      head,
      workflow.importCommit,
    );
    const oldBuild = builds.select(
        logo,
        workflow.build.recipeHash,
        builds.retainedCliArtifactSha256(workflow.build) ?? original.cliArtifact?.sha256,
      ),
      oldEnvironment = this.recipe(logo, {
        ...workflow.environments,
        ...(oldBuild.cliArtifactSha256 ? { cliArtifactSha256: oldBuild.cliArtifactSha256 } : {}),
      });

    if (oldEnvironment.recipeHash !== workflow.environments.recipeHash) {
      throw Error('Old environment recipe changed.');
    }

    await this.matching(
      receipt,
      buildReceiptPath,
      buildMarker(workflow.build, workflow),
      head,
      workflow.build.activationCommit,
    );
    for (const file of oldBuild.files) {
      await this.matching(receipt, file.path, file.content, head, workflow.build.activationCommit);
    }
    const envRow = await this.file(receipt, environmentReceiptPath, head),
      envMarker = JSON.parse(this.content(envRow).toString());

    if (!sha(envMarker.parentCommit)) {
      throw Error('Old environment ancestry changed.');
    }

    await this.matching(
      receipt,
      environmentReceiptPath,
      environmentMarker(workflow.environments, envMarker.parentCommit),
      head,
      workflow.environments.activationCommit,
    );
    const oldActivation = await this.get<CommitRow>(
      this.prefix(receipt) + 'repository/commits/' + workflow.environments.activationCommit,
    );

    if (JSON.stringify(oldActivation.parent_ids) !== JSON.stringify([envMarker.parentCommit])) {
      throw Error('Old environment commit ancestry changed.');
    }

    for (const file of [...oldEnvironment.files, { path: ci, content: oldEnvironment.ci }]) {
      await this.matching(
        receipt,
        file.path,
        file.content,
        head,
        workflow.environments.activationCommit,
      );
    }
    const oldFiles = new Map(original.files.map((file) => [file.path, file]));
    const currentTree = new Set(
      (await this.tree(receipt, head)).filter((row) => row.type === 'blob').map((row) => row.path),
    );
    for (const file of buildOnly ? [] : original.files) {
      const row = await this.matching(
        receipt,
        file.path,
        Buffer.from(file.content, 'base64'),
        head,
      );

      if (!!row.execute_filemode !== (file.mode === '100755')) {
        throw Error('Managed source mode changed: ' + file.path);
      }
    }
    for (const file of buildOnly ? [] : this.snapshot.files) {
      if (!oldFiles.has(file.path) && currentTree.has(file.path)) {
        throw Error('New source path is occupied: ' + file.path);
      }
    }
    const modern = buildOnly
      ? builds.generate(logo, this.buildProfile)
      : builds.forSource(logo, this.snapshot.sourceRevision);

    if (typeof modern.profile !== 'string') {
      throw Error('The reviewed upgrade requires the modern Wizard profile.');
    }

    if (
      ![
        'node24-vite8',
        'node24-vite8-cleanup-v2',
        'node24-vite8-overview-v3',
        'node24-vite8-ca-v4',
        'node24-vite8-quickstart-v5',
        'node24-vite8-typed-v6',
        'node24-vite8-cli-v7',
      ].includes(modern.profile) ||
      (buildOnly &&
        (typeof oldBuild.profile !== 'string' ||
          ![
            'node24-vite8',
            'node24-vite8-cleanup-v2',
            'node24-vite8-overview-v3',
            'node24-vite8-ca-v4',
            'node24-vite8-quickstart-v5',
            'node24-vite8-typed-v6',
            'node24-vite8-cli-v7',
          ].includes(oldBuild.profile)))
    ) {
      throw Error('The reviewed upgrade requires the modern Wizard profile.');
    }

    if (
      buildOnly &&
      ((oldBuild.profile === 'node24-vite8-overview-v3' &&
        ![
          'node24-vite8-overview-v3',
          'node24-vite8-ca-v4',
          'node24-vite8-quickstart-v5',
          'node24-vite8-typed-v6',
          'node24-vite8-cli-v7',
        ].includes(modern.profile)) ||
        (oldBuild.profile === 'node24-vite8-ca-v4' &&
          ![
            'node24-vite8-ca-v4',
            'node24-vite8-quickstart-v5',
            'node24-vite8-typed-v6',
            'node24-vite8-cli-v7',
          ].includes(modern.profile)) ||
        (oldBuild.profile === 'node24-vite8-quickstart-v5' &&
          !['node24-vite8-quickstart-v5', 'node24-vite8-typed-v6', 'node24-vite8-cli-v7'].includes(
            modern.profile,
          )) ||
        (oldBuild.profile === 'node24-vite8-typed-v6' &&
          !['node24-vite8-typed-v6', 'node24-vite8-cli-v7'].includes(modern.profile || '')) ||
        (oldBuild.profile === 'node24-vite8-cli-v7' && modern.profile !== oldBuild.profile))
    ) {
      throw Error('Retain the overview-compatible Wizard build profile.');
    }

    if (buildOnly && modern.profile === 'node24-vite8-cli-v7') {
      const companionFiles = cliArtifactFiles(selectedCliArtifact());

      if (companionFiles.some((file) => !currentTree.has(file.path))) {
        throw Error(
          'The CLI build profile requires matching source files. Use the source migration first.',
        );
      }

      for (const file of companionFiles) {
        await this.matching(receipt, file.path, file.bytes, head);
      }
    }

    const operation = this.operation(receipt, logo, buildOnly);
    const environment = {
      ...copy(workflow.environments),
      helperImage: this.helperImage,
      buildRecipeHash: modern.recipeHash,
      cliArtifactSha256: modern.cliArtifactSha256,
    };
    const recipe = this.recipe(logo, environment);
    environment.recipeHash = recipe.recipeHash;
    const newPaths = new Set(this.snapshot.files.map((file) => file.path));
    const publicPlan: UpgradePlan = {
      version: 1,
      operation,
      projectId: receipt.repository.id,
      projectPath: receipt.repository.path,
      defaultBranch: receipt.repository.defaultBranch,
      expectedHead: head,
      configHash: hash(text),
      mainConfigHash: hash(main),
      requiresFastForward: true,
      mergeMethod: project.merge_method,
      sourceRevision: buildOnly ? workflow.sourceRevision : this.snapshot.sourceRevision,
      manifestHash: buildOnly ? workflow.manifestHash : this.snapshot.manifestHash,
      buildRecipeHash: modern.recipeHash,
      ...(modern.cliArtifactSha256 ? { cliArtifactSha256: modern.cliArtifactSha256 } : {}),
      environmentRecipeHash: recipe.recipeHash,
      helperImage: this.helperImage,
      branch: 'system-wizard-upgrade-v1-' + operation.slice(0, 16),
      updates: buildOnly
        ? [
            ...modern.files,
            ...recipe.files,
            { path: buildReceiptPath },
            { path: environmentReceiptPath },
            { path: ci },
          ].map((file) => file.path)
        : this.snapshot.files.map((file) => file.path),
      deletes: buildOnly
        ? []
        : original.files.filter((file) => !newPaths.has(file.path)).map((file) => file.path),
    };

    if (buildOnly) {
      publicPlan.scope = 'build-environment';
      publicPlan.managedPaths = [
        ...new Set(
          [
            ...oldBuild.files,
            ...oldEnvironment.files,
            ...modern.files,
            ...recipe.files,
            { path: buildReceiptPath },
            { path: environmentReceiptPath },
            { path: ci },
          ].map((file) => file.path),
        ),
      ].sort();

      if (
        publicPlan.managedPaths.includes(sourceReceiptPath) ||
        original.files.some((file) => publicPlan.managedPaths!.includes(file.path))
      ) {
        throw Error('Managed upgrade paths overlap imported source.');
      }

      publicPlan.preservedTreeHash = hash(
        JSON.stringify(await this.preservedTree(receipt, head, publicPlan.managedPaths)),
      );
    }

    return {
      ...current,
      original,
      modern,
      environment,
      recipe,
      publicPlan,
      planHash: hash(JSON.stringify(publicPlan)),
    };
  }

  checkpointPath(operation: string) {
    return path.join(this.directory, operation + '.json');
  }

  save(checkpoint: UpgradeCheckpoint) {
    atomic(this.checkpointPath(checkpoint.plan.operation), JSON.stringify(checkpoint));
  }

  load(operation: string): UpgradeCheckpoint {
    return JSON.parse(fs.readFileSync(this.checkpointPath(operation), 'utf8'));
  }

  acquire() {
    fs.mkdirSync(this.lock, { mode: 0o700 });
    try {
      fs.writeFileSync(
        path.join(this.lock, 'owner'),
        JSON.stringify({ token: this.token, helper: 'wizard-upgrade' }),
        { mode: 0o600, flag: 'wx' },
      );
    } catch (error) {
      fs.rmdirSync(this.lock);
      throw error;
    }
  }

  release() {
    if (JSON.parse(fs.readFileSync(path.join(this.lock, 'owner'), 'utf8')).token !== this.token) {
      throw Error('Upgrade lock ownership changed.');
    }

    fs.unlinkSync(path.join(this.lock, 'owner'));
    fs.rmdirSync(this.lock);
  }

  async exactCommit(
    checkpoint: UpgradeCheckpoint,
    name: string,
    parent: string,
    actions: CommitAction[],
    marker: { path: string; content: string },
  ) {
    const receipt = checkpoint.receipt,
      ref = checkpoint.plan.branch;
    const verify = async (commit: string) => {
      if (!sha(commit)) {
        throw Error('Invalid migration commit.');
      }

      const installed = await this.get<CommitRow>(
        this.prefix(receipt) + 'repository/commits/' + commit,
      );

      if (JSON.stringify(installed.parent_ids) !== JSON.stringify([parent])) {
        throw Error('Migration branch ancestry changed.');
      }

      for (const action of actions.filter((row) => !['delete', 'chmod'].includes(row.action))) {
        const content =
          action.encoding === 'base64'
            ? Buffer.from(action.content || '', 'base64')
            : action.content || '';
        await this.matching(receipt, action.file_path, content, commit, commit);
      }
      const tree = new Map(
        (await this.tree(receipt, commit))
          .filter((row) => row.type === 'blob')
          .map((row) => [row.path, row]),
      );
      for (const action of actions) {
        if (action.action === 'delete' && tree.has(action.file_path)) {
          throw Error('Obsolete source file remains.');
        }

        if (
          action.action === 'chmod' &&
          (tree.get(action.file_path)?.mode === '100755') !== action.execute_filemode
        ) {
          throw Error('Migration source mode changed.');
        }
      }
      return commit;
    };

    if (checkpoint.commits[name]) {
      return verify(checkpoint.commits[name]);
    }

    const head = await this.branch(receipt, ref);

    if (checkpoint.intents[name]) {
      if (head === parent) {
        throw Error(
          'Uncertain commit has no observable result; administrator reconciliation is required.',
        );
      }

      await this.matching(receipt, marker.path, marker.content, head, head);
      const commit = await verify(head);
      checkpoint.commits[name] = commit;
      this.save(checkpoint);
      return commit;
    }

    if (head !== parent) {
      throw Error('Migration branch changed before commit.');
    }

    checkpoint.intents[name] = { parent, actionsHash: hash(JSON.stringify(actions)) };
    this.save(checkpoint);
    const result = (await this.request(
      'POST',
      this.prefix(receipt) + 'repository/commits',
      {
        branch: ref,
        commit_message:
          'Upgrade managed Wizard v1: ' + name + (name === 'environment' ? '' : ' [skip ci]'),
        actions,
      },
      201,
    )) as CommitRow;
    const commit = await verify(result.id);
    checkpoint.commits[name] = commit;
    this.save(checkpoint);
    return commit;
  }

  async ensureBranch(checkpoint: UpgradeCheckpoint) {
    const receipt = checkpoint.receipt,
      prefix = this.prefix(receipt),
      branch = checkpoint.plan.branch;
    const rows = await this.get<BranchRow[]>(
      prefix +
        'repository/branches?search=' +
        encodeURIComponent('^' + branch + '$') +
        '&per_page=100',
    );
    const matches = rows.filter((row) => row.name === branch);

    if (matches.length > 1) {
      throw Error('Ambiguous migration branch.');
    }

    if (matches.length) {
      if (!checkpoint.branchIntent) {
        throw Error('Migration branch is already occupied.');
      }

      return;
    }

    if (checkpoint.branchIntent) {
      throw Error('Uncertain branch creation requires administrator reconciliation.');
    }

    checkpoint.branchIntent = true;
    this.save(checkpoint);
    await this.request(
      'POST',
      prefix + 'repository/branches',
      { branch, ref: checkpoint.plan.expectedHead },
      201,
    );
  }

  async ensureMr(checkpoint: UpgradeCheckpoint) {
    const receipt = checkpoint.receipt;
    const rows = await this.get<MrRow[]>(
      this.prefix(receipt) +
        'merge_requests?scope=all&source_branch=' +
        encodeURIComponent(checkpoint.plan.branch) +
        '&per_page=100',
    );
    const matches = rows.filter(
      (row) =>
        row.source_project_id === receipt.repository.id &&
        row.target_project_id === receipt.repository.id &&
        row.source_branch === checkpoint.plan.branch &&
        row.target_branch === receipt.repository.defaultBranch,
    );

    if (matches.length > 1 || (matches.length && !checkpoint.mrIntent)) {
      throw Error('Migration MR is occupied or ambiguous.');
    }

    if (matches.length) {
      if (matches[0].state !== 'opened') {
        throw Error('Migration MR is no longer open.');
      }

      checkpoint.mr = { iid: matches[0].iid, webUrl: matches[0].web_url };
      this.save(checkpoint);
      return;
    }

    if (checkpoint.mrIntent) {
      throw Error('Uncertain MR creation requires administrator reconciliation.');
    }

    checkpoint.mrIntent = true;
    this.save(checkpoint);
    const mr = (await this.request(
      'POST',
      this.prefix(receipt) + 'merge_requests',
      {
        source_branch: checkpoint.plan.branch,
        target_branch: receipt.repository.defaultBranch,
        title:
          checkpoint.plan.scope === 'build-environment'
            ? 'Upgrade managed Wizard build and environment recipes'
            : 'Upgrade managed Wizard source and toolchain in place',
        description:
          'Versioned migration ' +
          checkpoint.plan.operation +
          (checkpoint.plan.scope === 'build-environment'
            ? '. Preserve current source and import history; review only managed recipes and required build/browser checks.'
            : '. Review the pinned public source, required modern build/browser checks and preserved receipt.') +
          ' Merge without squash/rebase; adoption and Production rollout are separate operator steps.',
        remove_source_branch: false,
        squash: false,
      },
      201,
    )) as MrRow;
    checkpoint.mr = { iid: mr.iid, webUrl: mr.web_url };
    this.save(checkpoint);
  }

  async stage(confirmedHash: string, buildOnly = false) {
    const value = await this.plan(buildOnly);

    if (confirmedHash !== value.planHash) {
      throw Error('Preview and confirm the exact migration plan hash.');
    }

    this.acquire();
    try {
      if (
        fs.readFileSync(this.config, 'utf8') !== value.text ||
        hash(fs.readFileSync(this.mainConfig)) !== value.publicPlan.mainConfigHash ||
        (await this.project(value.receipt)).merge_method !== value.publicPlan.mergeMethod ||
        (await this.branch(value.receipt)) !== value.publicPlan.expectedHead
      ) {
        throw Error('Canonical configuration or main changed after preview.');
      }

      await this.checkHelper();
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      let checkpoint: UpgradeCheckpoint;
      try {
        checkpoint = this.load(value.publicPlan.operation);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }

        checkpoint = {
          version: 1,
          phase: 'staging',
          plan: value.publicPlan,
          planHash: value.planHash,
          originalConfiguration: value.text,
          receipt: value.receipt,
          commits: {},
          intents: {},
        };
        this.save(checkpoint);
      }

      if (checkpoint.planHash !== value.planHash) {
        throw Error('Existing upgrade checkpoint has a different reviewed plan.');
      }

      await this.ensureBranch(checkpoint);
      const preparationPaths = [
        ...(buildOnly ? [] : value.original.files.map((file) => file.path)),
        ...builds
          .select(
            value.text.slice(0, 1184),
            value.receipt.wizardWorkflow.build.recipeHash,
            builds.retainedCliArtifactSha256(value.receipt.wizardWorkflow.build) ??
              value.original.cliArtifact?.sha256,
          )
          .files.map((file) => file.path),
        ...this.recipe(value.text.slice(0, 1184), {
          ...value.receipt.wizardWorkflow.environments,
          cliArtifactSha256:
            builds.retainedCliArtifactSha256(value.receipt.wizardWorkflow.build) ??
            value.original.cliArtifact?.sha256,
        }).files.map((file) => file.path),
        ...(buildOnly ? [] : [buildReceiptPath]),
        environmentReceiptPath,
      ];
      const preparationMarker = JSON.stringify({
        version: 1,
        operation: value.publicPlan.operation,
        phase: 'preparation',
      });
      const preparationActions = [
        ...preparationPaths.map((filePath) => ({ action: 'delete', file_path: filePath })),
        {
          action: 'update',
          file_path: buildOnly ? buildReceiptPath : sourceReceiptPath,
          content: preparationMarker,
        },
      ];
      const prepared = await this.exactCommit(
        checkpoint,
        'preparation',
        value.publicPlan.expectedHead,
        preparationActions,
        { path: buildOnly ? buildReceiptPath : sourceReceiptPath, content: preparationMarker },
      );

      if (buildOnly) {
        await this.verifyPreserved(checkpoint, prepared);
      }

      const actions: CommitAction[] = [];
      for (const file of buildOnly ? [] : this.snapshot.files) {
        actions.push({
          action: 'create',
          file_path: file.path,
          encoding: 'base64',
          content: file.content,
        });

        if (file.mode === '100755') {
          actions.push({ action: 'chmod', file_path: file.path, execute_filemode: true });
        }
      }
      const source = sourceMarker(value.receipt, this.snapshot);
      actions.push({ action: 'update', file_path: sourceReceiptPath, content: source });
      const imported = buildOnly
        ? value.receipt.wizardWorkflow.importCommit
        : await this.exactCommit(checkpoint, 'source', prepared, actions, {
            path: sourceReceiptPath,
            content: source,
          });
      const workflow = buildOnly
        ? value.receipt.wizardWorkflow
        : {
            ...value.receipt.wizardWorkflow,
            ...sourceMetadata(this.snapshot),
            sourceRevision: this.snapshot.sourceRevision,
            manifestHash: this.snapshot.manifestHash,
            importCommit: imported,
          };
      const build = {
        version: 1,
        operation: value.publicPlan.operation,
        recipeHash: value.modern.recipeHash,
        ...(value.modern.cliArtifactSha256
          ? { cliArtifactSha256: value.modern.cliArtifactSha256 }
          : {}),
      };
      const marker = buildMarker(build, workflow);
      const buildActions = [
        ...value.modern.files,
        { path: ci, content: value.modern.ci },
        { path: buildReceiptPath, content: marker },
      ].map((file) => ({
        action:
          file.path === ci || (buildOnly && file.path === buildReceiptPath) ? 'update' : 'create',
        file_path: file.path,
        content: file.content,
      }));
      const built = await this.exactCommit(
        checkpoint,
        'build',
        buildOnly ? prepared : imported,
        buildActions,
        { path: buildReceiptPath, content: marker },
      );

      if (buildOnly) {
        await this.verifyPreserved(checkpoint, built);
      }

      await this.ensureMr(checkpoint);
      const envMarker = environmentMarker(value.environment, built);
      const envActions = [
        ...value.recipe.files,
        { path: ci, content: value.recipe.ci },
        { path: environmentReceiptPath, content: envMarker },
      ].map((file) => ({
        action: file.path === ci ? 'update' : 'create',
        file_path: file.path,
        content: file.content,
      }));
      const installed = await this.exactCommit(checkpoint, 'environment', built, envActions, {
        path: environmentReceiptPath,
        content: envMarker,
      });

      if (buildOnly) {
        await this.verifyPreserved(checkpoint, installed);
      }

      if ((await this.branch(value.receipt, value.publicPlan.branch)) !== installed) {
        throw Error('Migration branch advanced after its verified environment commit.');
      }

      checkpoint.phase = 'awaiting-reviewed-merge';
      this.save(checkpoint);
      return {
        version: 1,
        projectId: value.receipt.repository.id,
        branch: value.publicPlan.branch,
        mr: checkpoint.mr,
        sourceCommit: imported,
        buildCommit: built,
        environmentCommit: installed,
        phase: checkpoint.phase,
      };
    } finally {
      this.release();
    }
  }

  async adoptionPlan(buildOnly = false) {
    const current = readConfiguration(this.config),
      { receipt, text } = current;
    const main = fs.readFileSync(this.mainConfig, 'utf8');
    signature(main);
    const operation = this.operation(receipt, text.slice(0, 1184), buildOnly);
    const checkpoint = this.load(operation);

    if ((checkpoint.plan.scope === 'build-environment') !== buildOnly) {
      throw Error('Migration scope changed.');
    }

    if (!checkpoint.commits.environment) {
      throw Error('Migration has not completed staging.');
    }

    if ((await this.project(receipt)).merge_method !== 'ff') {
      throw Error('Configure the reviewed fast-forward merge method before adoption.');
    }

    const previous = checkpoint.receipt,
      workflow = previous.wizardWorkflow,
      logo = text.slice(0, 1184);
    const modern = builds.select(
      logo,
      checkpoint.plan.buildRecipeHash,
      checkpoint.plan.cliArtifactSha256,
    );
    const environment = {
      ...copy(workflow.environments),
      helperImage: this.helperImage,
      buildRecipeHash: modern.recipeHash,
      cliArtifactSha256: modern.cliArtifactSha256,
    };
    const recipe = this.recipe(logo, environment);
    environment.recipeHash = recipe.recipeHash;
    const importedWorkflow = buildOnly
      ? workflow
      : {
          ...workflow,
          ...sourceMetadata(this.snapshot),
          sourceRevision: this.snapshot.sourceRevision,
          manifestHash: this.snapshot.manifestHash,
          importCommit: checkpoint.commits.source,
        };
    const build = {
      version: 1,
      operation,
      recipeHash: modern.recipeHash,
      ...(modern.cliArtifactSha256 ? { cliArtifactSha256: modern.cliArtifactSha256 } : {}),
      activationCommit: checkpoint.commits.build,
    };
    const head = await this.branch(receipt),
      prefix = this.prefix(receipt);
    const mr = await this.get<MrRow>(prefix + 'merge_requests/' + checkpoint.mr!.iid);

    if (
      head !== checkpoint.commits.environment ||
      mr.state !== 'merged' ||
      mr.source_project_id !== receipt.repository.id ||
      mr.target_project_id !== receipt.repository.id ||
      mr.target_branch !== receipt.repository.defaultBranch ||
      mr.sha !== checkpoint.commits.environment ||
      mr.squash_commit_sha
    ) {
      throw Error('Fast-forward the reviewed migration without squash/rebase before adopting.');
    }

    for (const name of buildOnly
      ? ['preparation', 'build', 'environment']
      : ['preparation', 'source', 'build', 'environment']) {
      const commit = await this.get<CommitRow>(
        prefix + 'repository/commits/' + checkpoint.commits[name],
      );
      const expected =
        name === 'preparation'
          ? checkpoint.plan.expectedHead
          : checkpoint.commits[
              (
                {
                  source: 'preparation',
                  build: buildOnly ? 'preparation' : 'source',
                  environment: 'build',
                } as Record<string, string>
              )[name]
            ];

      if (JSON.stringify(commit.parent_ids) !== JSON.stringify([expected])) {
        throw Error('Preserve migration commit ancestry.');
      }
    }
    for (const file of buildOnly ? [] : this.snapshot.files) {
      const row = await this.matching(
        receipt,
        file.path,
        Buffer.from(file.content, 'base64'),
        head,
        checkpoint.commits.source,
      );

      if (!!row.execute_filemode !== (file.mode === '100755')) {
        throw Error('Migrated source mode changed.');
      }
    }
    const remaining = new Set((await this.tree(receipt, head)).map((row) => row.path));

    if (checkpoint.plan.deletes.some((name) => remaining.has(name))) {
      throw Error('Obsolete source remains after merge.');
    }

    if (buildOnly) {
      await this.verifyPreserved(checkpoint, head);
    } else {
      await this.matching(
        receipt,
        sourceReceiptPath,
        sourceMarker(receipt, this.snapshot),
        head,
        checkpoint.commits.source,
      );
    }

    for (const file of [
      ...modern.files,
      { path: buildReceiptPath, content: buildMarker(build, importedWorkflow) },
    ]) {
      await this.matching(receipt, file.path, file.content, head, checkpoint.commits.build);
    }
    for (const file of [
      ...recipe.files,
      { path: ci, content: recipe.ci },
      {
        path: environmentReceiptPath,
        content: environmentMarker(environment, checkpoint.commits.build),
      },
    ]) {
      await this.matching(receipt, file.path, file.content, head, checkpoint.commits.environment);
    }
    const pipelines = await this.get<PipelineRow[]>(
      prefix + 'merge_requests/' + checkpoint.mr!.iid + '/pipelines?per_page=100',
    );
    const matches = pipelines
      .filter(
        (row) => row.sha === checkpoint.commits.environment && row.source === 'merge_request_event',
      )
      .sort((a, b) => b.id - a.id);

    if (!matches.length) {
      throw Error('The exact migration MR pipeline is missing.');
    }

    const pipeline = await this.get<PipelineRow>(prefix + 'pipelines/' + matches[0].id);

    if (
      pipeline.id !== matches[0].id ||
      pipeline.status !== 'success' ||
      pipeline.sha !== checkpoint.commits.environment ||
      pipeline.source !== 'merge_request_event'
    ) {
      throw Error('The exact modern migration pipeline must succeed.');
    }

    const jobs = await this.get<JobRow[]>(
      prefix + 'pipelines/' + pipeline.id + '/jobs?per_page=100&include_retried=false',
    );
    const artifacts: ArtifactRow[] = [];
    for (const [name, filename] of [
      ['build:wizard', 'build-evidence.json'],
      ['test:wizard', 'wizard-evidence.json'],
    ]) {
      const job = jobs.filter((row) => row.name === name).sort((a, b) => b.id - a.id)[0];

      if (
        !job ||
        job.status !== 'success' ||
        job.allow_failure !== false ||
        job.commit?.id !== pipeline.sha
      ) {
        throw Error('Modern checks must be required and successful.');
      }

      const artifact = await this.get<ArtifactRow>(
        prefix + 'jobs/' + job.id + '/artifacts/' + filename,
      );

      if (
        artifact.version !== 1 ||
        artifact.sourceCommit !== pipeline.sha ||
        artifact.pipelineId !== pipeline.id
      ) {
        throw Error('Migration artifact identity changed.');
      }

      artifacts.push(artifact);
    }
    const [built, smoke] = artifacts;
    const registry = new URL(publicSetting(main, 'GITLAB_REGISTRY_URL') || '');

    if (
      !['http:', 'https:'].includes(registry.protocol) ||
      registry.username ||
      registry.password ||
      registry.pathname !== '/' ||
      registry.search ||
      registry.hash
    ) {
      throw Error('Invalid own registry configuration.');
    }

    if (Number(publicSetting(main, 'GITLAB_REGISTRY_DOMAIN_MODE') || 0) < 2) {
      registry.port = '5050';
    }

    const registryPrefix = registry.host + '/' + receipt.repository.path + '@sha256:';

    if (
      built.unitTests !== true ||
      built.testRunner !== 'vitest' ||
      built.lint !== true ||
      built.typecheck !== true ||
      built.productionBuild !== true ||
      !['http', 'renderedUI', 'projects', 'spa', 'configurationBackup', 'cubeSignature'].every(
        (key) => smoke[key] === true,
      ) ||
      smoke.imageRef !== built.imageRef ||
      typeof built.imageRef !== 'string' ||
      !built.imageRef.startsWith(registryPrefix) ||
      !/^[a-f0-9]{64}$/.test(built.imageRef.slice(registryPrefix.length))
    ) {
      throw Error('Modern migration evidence is incomplete or disagrees.');
    }

    const adopted =
      workflow.upgradeHistory?.some((row) => row.operation === operation) ||
      receipt.wizardWorkflow.upgradeHistory?.some((row) => row.operation === operation);

    if (
      (!adopted && text !== checkpoint.originalConfiguration) ||
      hash(main) !== checkpoint.plan.mainConfigHash
    ) {
      throw Error('Canonical configuration changed before adoption.');
    }

    if (
      adopted &&
      (receipt.wizardWorkflow.sourceRevision !== checkpoint.plan.sourceRevision ||
        receipt.wizardWorkflow.environments.recipeHash !== recipe.recipeHash)
    ) {
      throw Error('Adopted migration receipt changed.');
    }

    const publicPlan = {
      version: 1,
      action: 'adopt',
      operation,
      projectId: receipt.repository.id,
      configHash: hash(text),
      mainConfigHash: hash(main),
      mainHead: head,
      sourceRevision: checkpoint.plan.sourceRevision,
      pipelineId: pipeline.id,
      sourceCommit: pipeline.sha,
      imageRef: built.imageRef,
      alreadyAdopted: !!adopted,
      ...(buildOnly ? { scope: 'build-environment' } : {}),
    };
    return {
      publicPlan,
      planHash: hash(JSON.stringify(publicPlan)),
      checkpoint,
      current,
      workflow: importedWorkflow,
      build: {
        ...build,
        phase: 'candidate-verified',
        pipeline: {
          id: pipeline.id,
          sha: pipeline.sha,
          status: pipeline.status,
          webUrl: pipeline.web_url,
        },
        artifact: { imageRef: built.imageRef, sourceCommit: pipeline.sha, pipelineId: pipeline.id },
      },
      environment: {
        ...environment,
        activationCommit: checkpoint.commits.environment,
        phase: 'ready',
      },
    };
  }

  async adopt(confirmedHash: string, buildOnly = false) {
    const value = await this.adoptionPlan(buildOnly);

    if (value.planHash !== confirmedHash) {
      throw Error('Preview and confirm the exact adoption plan hash.');
    }

    this.acquire();
    try {
      const head = await this.branch(value.current.receipt);

      if (
        fs.readFileSync(this.config, 'utf8') !== value.current.text ||
        hash(fs.readFileSync(this.mainConfig)) !== value.publicPlan.mainConfigHash ||
        head !== value.publicPlan.mainHead
      ) {
        throw Error('Canonical configuration or main changed after adoption preview.');
      }

      if (value.publicPlan.alreadyAdopted) {
        value.checkpoint.phase = 'adopted';
        value.checkpoint.adoptedConfigHash = hash(value.current.text);
        this.save(value.checkpoint);
        return { phase: 'adopted', unchanged: true };
      }

      const receipt = copy(value.current.receipt),
        previous = copy(receipt.wizardWorkflow);
      delete previous.upgradeHistory;
      const history = [
        ...(receipt.wizardWorkflow.upgradeHistory || []),
        {
          version: 1,
          operation: value.publicPlan.operation,
          previous,
          ...(buildOnly ? { scope: 'build-environment' } : {}),
          sourceRevision: value.publicPlan.sourceRevision,
          mrIid: value.checkpoint.mr!.iid,
          pipelineId: value.publicPlan.pipelineId,
          imageRef: value.publicPlan.imageRef,
        },
      ];
      receipt.wizardWorkflow = {
        ...value.workflow,
        build: value.build,
        environments: value.environment,
        upgradeHistory: history,
      };
      const next = value.current.text
        .split('\n')
        .map((line) =>
          line.startsWith(projectConfigurationPrefix)
            ? projectConfigurationPrefix + Buffer.from(JSON.stringify(receipt)).toString('base64')
            : line,
        )
        .join('\n');
      signature(next);
      atomic(this.config, next);
      value.checkpoint.phase = 'adopted';
      value.checkpoint.adoptedConfigHash = hash(next);
      this.save(value.checkpoint);
      return {
        phase: 'adopted',
        projectId: receipt.repository.id,
        sourceRevision: value.publicPlan.sourceRevision,
        imageRef: value.publicPlan.imageRef,
      };
    } finally {
      this.release();
    }
  }
}
