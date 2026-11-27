import { Injectable } from '@nestjs/common';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileLock } from '../../common/runtime/fileLock';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { productVersion } from '../../common/runtime/productVersion';
import { requireValue, writePrivate } from '../host/install';
import { directoryBarrier, replaceOwned } from '../host/releaseSelection.service';
import { publicationHash } from '../release/githubTransport';
import { record } from '../release/sourceIdentity';
import { cliGeneration, CliInstallationService, runtimePackage } from './cliInstallation.service';
import { CliPublicRelease, releaseTag } from './cliPublicRelease';

interface Runtime {
  target: string;
  entry: string;
  node: string;
  version: string;
  entrySha256: string;
  manifestSha256?: string;
  bindingSha256?: string;
}

interface Pending {
  next: Runtime;
  previous: Runtime | null;
  action: 'install' | 'rollback';
}

interface Selection {
  format: 'system-cli-update-v1';
  active: Runtime;
  previous: Runtime | null;
  pending?: Pending;
}

@Injectable()
export class CliSelfUpdateService {
  constructor(
    private readonly installation: CliInstallationService,
    private readonly release: CliPublicRelease,
    private readonly child: LifecycleProcess = new ManagedChildProcess(),
  ) {}

  private get releases(): string {
    const directory = this.installation.paths.releases;
    requireValue(directory, 'cli-update-release-directory-required');
    return directory;
  }

  private get command(): string {
    return this.installation.paths.command;
  }

  private get journal(): string {
    return path.join(this.releases, 'selection.json');
  }

  private target(): string {
    this.installation.trusted(path.dirname(this.command), true);
    const link = fs.lstatSync(this.command, { throwIfNoEntry: false });
    requireValue(link?.isSymbolicLink() && link.uid === 0, 'cli-update-owned-command-required');
    return fs.readlinkSync(this.command);
  }

  private package(entry: string): string {
    const root = path.resolve(path.dirname(entry), '../..');
    requireValue(path.join(root, 'dist/cli/main.js') === entry, 'cli-update-unsupported-command');
    this.installation.trusted(root, true);
    return root;
  }

  private binding(root: string, node: string) {
    const generation = cliGeneration(root, this.releases);
    const filename = generation
      ? path.join(generation, 'installation.json')
      : this.installation.paths.binding;

    if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
      return undefined;
    }

    const binding = this.installation.privateJson(filename);
    requireValue(
      binding.format === 'system-cli-installation-v1' &&
        binding.packageRoot === root &&
        binding.nodeExecutable === node &&
        typeof binding.checkout === 'string' &&
        typeof binding.persistenceEnv === 'string',
      'cli-update-installation-binding-mismatch',
    );
    return binding;
  }

  private inspect(target: string, verifyArtifact = true): Runtime {
    const entry = this.installation.commandTarget(target);
    const root = this.package(entry);
    const code = fs.readFileSync(entry);
    const shebang = /^#!(\/[^\s]+)\n/.exec(code.subarray(0, 256).toString());
    requireValue(shebang, 'cli-update-pinned-node-required');
    const node = shebang[1];
    this.installation.trusted(node);
    requireValue(
      fs.realpathSync(node) === node && (fs.statSync(node).mode & 0o005) === 0o005,
      'cli-update-pinned-node-required',
    );
    const metadata = path.join(root, 'package.json');
    this.installation.trusted(metadata);
    const pkg = record(JSON.parse(fs.readFileSync(metadata, 'utf8')));
    requireValue(
      pkg.name === '@systembootstrapper/cli' &&
        record(pkg.bin)['system-bootstrapper'] === 'dist/cli/main.js' &&
        typeof pkg.version === 'string',
      'cli-update-package-entry-mismatch',
    );
    const version = productVersion(pkg.version);
    const binding = this.binding(root, node);
    const legacy = this.installation.paths.legacyRuntime;
    const directory =
      cliGeneration(root, this.releases) ??
      (legacy && root === runtimePackage(legacy) ? legacy : undefined);
    let manifestSha256: string | undefined;

    if (directory) {
      const accepted = this.release.manifest(directory, 'v' + version);

      if (verifyArtifact) {
        this.installation.verifyArtifact(
          root,
          node,
          accepted.receipt,
          path.join(directory, 'accepted-cli.tgz'),
        );
      }

      manifestSha256 = accepted.manifestSha256;
    } else {
      requireValue(binding, 'cli-update-unverified-legacy-runtime');
      this.installation.trusted(binding.checkout as string, true);
      const bound = record(binding.source);
      const installed = this.installation.installedSource(binding.checkout as string);
      requireValue(
        JSON.stringify(installed) === JSON.stringify(bound),
        'cli-update-legacy-source-mismatch',
      );
    }

    return {
      target,
      entry,
      node,
      version,
      entrySha256: publicationHash(code),
      ...(manifestSha256 ? { manifestSha256 } : {}),
      ...(binding ? { bindingSha256: publicationHash(JSON.stringify(binding)) } : {}),
    };
  }

  private verify(expected: Runtime) {
    requireValue(
      isDeepStrictEqual(this.inspect(expected.target), expected),
      'cli-update-retained-runtime-changed',
    );
  }

  private read(verifyArtifact = true): Selection {
    if (!fs.lstatSync(this.journal, { throwIfNoEntry: false })) {
      return {
        format: 'system-cli-update-v1',
        active: this.inspect(this.target(), verifyArtifact),
        previous: null,
      };
    }

    const selected = this.installation.privateJson(this.journal);
    requireValue(
      selected.format === 'system-cli-update-v1' && selected.active && 'previous' in selected,
      'cli-update-selection-invalid',
    );
    return selected as unknown as Selection;
  }

  private write(state: Selection): void {
    writePrivate(this.journal, Buffer.from(JSON.stringify(state) + '\n'));
  }

  private switchLink(current: string, desired: string): void {
    requireValue(this.target() === current, 'cli-update-command-changed');
    const temporary = path.join(
      path.dirname(this.command),
      '.system-bootstrapper-cli-' + crypto.randomUUID(),
    );
    try {
      fs.symlinkSync(desired, temporary);
      requireValue(this.target() === current, 'cli-update-command-changed');
      fs.renameSync(temporary, this.command);
      directoryBarrier(path.dirname(this.command));
    } finally {
      if (fs.lstatSync(temporary, { throwIfNoEntry: false })) {
        fs.unlinkSync(temporary);
      }
    }
  }

  private run(command: string, args: string[], signal?: AbortSignal, env: NodeJS.ProcessEnv = {}) {
    return this.child.run(command, args, {
      cwd: '/',
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', ...env },
      signal,
      timeout: 180000,
      maxBuffer: 64 * 1024,
    });
  }

  private async probe(runtime: Runtime, signal?: AbortSignal) {
    const result = await this.run(this.command, ['--version'], signal);
    requireValue(result.trim() === runtime.version, 'cli-update-launcher-verification-failed');
  }

  private async settle(state: Selection): Promise<Selection> {
    const pending = state.pending;
    let current = this.target();
    const { pending: _discard, ...before } = state;

    if (pending?.action === 'rollback' && current === state.active.target) {
      this.verify(pending.next);
      this.switchLink(current, pending.next.target);
      current = pending.next.target;
    }

    if (!pending || current === state.active.target) {
      requireValue(current === state.active.target, 'cli-update-command-changed');
      this.verify(state.active);

      if (pending) {
        this.write(before);
      }

      return before;
    }

    requireValue(current === pending.next.target, 'cli-update-command-changed');
    try {
      this.verify(pending.next);
      await this.probe(pending.next);
    } catch (error) {
      try {
        this.verify(state.active);
        this.switchLink(current, state.active.target);
        await this.probe(state.active);
        this.write(before);
        return before;
      } catch (recoveryError) {
        throw new AggregateError([error, recoveryError], 'cli-update-recovery-required', {
          cause: error,
        });
      }
    }
    const after: Selection = {
      format: state.format,
      active: pending.next,
      previous: pending.previous,
    };
    this.write(after);
    return after;
  }

  private async transition(state: Selection, pending: Pending, signal?: AbortSignal) {
    if (pending.action === 'install') {
      this.verify(state.active);
    }

    this.verify(pending.next);
    signal?.throwIfAborted();
    const pendingState = { ...state, pending };
    this.write(pendingState);
    try {
      this.switchLink(state.active.target, pending.next.target);
      await this.probe(pending.next, signal);
    } catch (error) {
      try {
        if (this.target() === pending.next.target) {
          this.verify(state.active);
          this.switchLink(pending.next.target, state.active.target);
          await this.probe(state.active);
        }

        requireValue(this.target() === state.active.target, 'cli-update-recovery-required');
        this.write(state);
      } catch (recoveryError) {
        throw new AggregateError([error, recoveryError], 'cli-update-recovery-required', {
          cause: error,
        });
      }
      throw error;
    }
    const active: Selection = {
      format: state.format,
      active: pending.next,
      previous: pending.previous,
    };
    this.write(active);
    return active;
  }

  private async prepare(tag: string, prior: Runtime, signal?: AbortSignal): Promise<Runtime> {
    const directory = path.join(this.releases, tag);
    const stage = fs.mkdtempSync(path.join(this.releases, '.staging-'));
    try {
      const accepted = await this.release.stage(stage, tag, signal);
      const expectedEntry = path.join(runtimePackage(directory), 'dist/cli/main.js');
      const binding = this.binding(this.package(prior.entry), prior.node);

      if (fs.lstatSync(directory, { throwIfNoEntry: false })) {
        const retained = this.inspect(expectedEntry);
        requireValue(
          retained.manifestSha256 === accepted.manifestSha256 && retained.node === prior.node,
          'cli-update-retained-release-conflict',
        );
        requireValue(
          isDeepStrictEqual(
            this.binding(runtimePackage(directory), prior.node),
            binding
              ? { ...binding, packageRoot: runtimePackage(directory), cli: accepted.receipt }
              : undefined,
          ),
          'cli-update-retained-binding-conflict',
        );
        return retained;
      }

      const npm = fs.realpathSync(path.join(path.dirname(prior.node), 'npm'));
      this.installation.trusted(npm);
      const scratch = path.join(stage, '.npm-private');
      fs.mkdirSync(scratch, { mode: 0o700 });
      const archive = path.join(stage, 'accepted-cli.tgz');
      this.installation.archive(archive);
      await this.run(
        prior.node,
        [
          npm,
          'install',
          '--offline',
          '--ignore-scripts',
          '--engine-strict',
          '--no-audit',
          '--no-fund',
          '--no-package-lock',
          '--prefix',
          path.join(stage, 'cli'),
          archive,
        ],
        signal,
        {
          HOME: scratch,
          npm_config_cache: path.join(scratch, 'cache'),
          npm_config_userconfig: path.join(scratch, 'user.npmrc'),
          npm_config_globalconfig: path.join(scratch, 'global.npmrc'),
        },
      );
      fs.rmSync(scratch, { recursive: true });
      // npm inherits the invoking user's umask. Secure the still-private installation
      // before checking ownership and executing anything from the new package.
      this.syncPublicTree(path.join(stage, 'cli'));
      const root = runtimePackage(stage);
      this.installation.verifyArtifact(root, prior.node, accepted.receipt, archive);
      const entry = path.join(root, 'dist/cli/main.js');
      const code = fs.readFileSync(entry);
      const st = fs.statSync(entry);
      replaceOwned(
        entry,
        Buffer.concat([Buffer.from('#!' + prior.node + '\n'), code.subarray(code.indexOf(10) + 1)]),
        { uid: st.uid, gid: st.gid, mode: 0o755 },
      );

      if (binding) {
        writePrivate(
          path.join(stage, 'installation.json'),
          Buffer.from(
            JSON.stringify({
              ...binding,
              packageRoot: runtimePackage(directory),
              cli: accepted.receipt,
            }) + '\n',
          ),
        );
      }

      const version = await this.run(prior.node, [entry, '--version'], signal);
      const help = await this.run(prior.node, [entry, 'self-update', '--help'], signal);
      requireValue(
        version.trim() === accepted.version && help.includes('self-update install'),
        'cli-update-target-does-not-support-atomic-selection',
      );
      fs.chmodSync(stage, 0o755);
      directoryBarrier(stage);
      signal?.throwIfAborted();
      fs.renameSync(stage, directory);
      directoryBarrier(this.releases);
      return this.inspect(expectedEntry);
    } finally {
      if (fs.existsSync(stage)) {
        fs.rmSync(stage, { recursive: true });
      }
    }
  }

  private syncPublicTree(directory: string): void {
    const files: string[] = [],
      directories: string[] = [];
    const prepare = (root: string) => {
      fs.chmodSync(root, 0o755);
      for (const item of fs.readdirSync(root, { withFileTypes: true })) {
        const filename = path.join(root, item.name);

        if (item.isDirectory()) {
          prepare(filename);
        } else if (item.isFile()) {
          const stat = fs.lstatSync(filename);
          const mode = (stat.mode & 0o111) !== 0 ? 0o755 : 0o644;

          if ((stat.mode & 0o7777) !== mode) {
            fs.chmodSync(filename, mode);
          }

          files.push(filename);
        }
      }
      directories.push(root);
    };
    prepare(directory);
    // Apply mode changes first so the filesystem can commit them together.
    for (const filename of files) {
      const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    directories.forEach(directoryBarrier);
  }

  async execute(
    action: 'install' | 'status' | 'rollback' | 'recover',
    tag?: string,
    signal?: AbortSignal,
  ) {
    requireValue(process.getuid?.() === 0, 'cli-update-requires-root');

    if (action === 'install') {
      requireValue(tag, 'cli-update-exact-version-tag-required');
      releaseTag(tag);
    }

    this.installation.trusted(path.dirname(this.releases), true);

    if (!fs.lstatSync(this.releases, { throwIfNoEntry: false })) {
      if (action === 'status') {
        return this.report(this.read(false));
      }

      const current = this.inspect(this.target());
      requireValue(current, 'cli-update-owned-command-required');
      try {
        fs.mkdirSync(this.releases, { mode: 0o755 });
        directoryBarrier(path.dirname(this.releases));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }
    }

    this.installation.trusted(this.releases, true);

    if (action === 'status') {
      return this.report(this.read(false));
    }

    const unlock = fileLock(path.join(this.releases, 'selection.lock'));
    try {
      const original = this.read();

      if (action === 'rollback' && !original.pending && original.previous) {
        const retained = await this.transition(
          original,
          {
            next: original.previous,
            previous: null,
            action,
          },
          signal,
        );
        return this.report(retained);
      }

      if (action === 'rollback' && original.pending?.action === 'install') {
        const current = this.target();
        this.verify(original.active);

        if (current === original.pending.next.target) {
          this.switchLink(current, original.active.target);
          await this.probe(original.active);
        }
      }

      let state = await this.settle(original);

      if (action === 'install' && tag && 'v' + state.active.version !== tag) {
        const next = await this.prepare(tag, state.active, signal);
        state = await this.transition(state, { next, previous: state.active, action }, signal);
      }

      return this.report(state);
    } finally {
      unlock();
    }
  }

  private report(state: Selection) {
    const current = this.target();
    requireValue(
      current === state.active.target || current === state.pending?.next.target,
      'cli-update-command-changed',
    );
    return {
      activeVersion:
        current === state.active.target ? state.active.version : state.pending?.next.version,
      previousVersion: state.previous?.version ?? null,
      pending: state.pending?.action ?? null,
    };
  }
}
