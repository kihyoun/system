import { Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import { fileLock } from '../../common/runtime/fileLock';
import { prepareCheckoutRuntimeFiles } from './checkoutRuntime';
import type { CliInstallationService } from './cliInstallation.service';
import { checkoutRoot, sourceBootstrapperRoot } from '../../common/runtime/installationPaths';
import {
  isMonorepoSourceLayout,
  sourceWizardPath,
  sourceWizardPaths,
  type MonorepoSourceLayout,
} from '../../common/runtime/sourceLayout';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { HostInstallService, privateFile, reference } from '../host/install';
import { readNpmReceipt } from '../release/npmIdentity';
import { QuickstartPreflightService } from './quickstartPreflight.service';
import { UbuntuHostService } from './ubuntu.service';

/** Post-Node fresh installation; every mutation belongs to the accepted CLI runtime. */
@Injectable()
export class QuickstartService {
  constructor(
    readonly child: LifecycleProcess = new ManagedChildProcess(),
    readonly ubuntu = new UbuntuHostService(),
    readonly installer = new HostInstallService(),
    readonly packageRoot = checkoutRoot(),
    readonly request: typeof fetch = fetch,
    readonly preflight = new QuickstartPreflightService(),
    readonly runtimeVerifier?: Pick<CliInstallationService, 'verifyArtifact'>,
  ) {}

  private accepted(manifest: string, artifact?: string) {
    privateFile(manifest);
    const selected = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    const source = selected.source,
      receipt = readNpmReceipt(selected.quickstart?.cli);

    if (
      selected.format !== 'system-accepted-release-v1' ||
      !isMonorepoSourceLayout(source?.sourceLayout) ||
      !/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git$/.test(
        source.repository || '',
      ) ||
      !/^[a-f0-9]{40}$/.test(source.wizardSourceTree || '') ||
      receipt.version !== selected.version ||
      receipt.sourceRevision !== source.revision ||
      receipt.sourceTree !== source.tree ||
      selected.acceptance?.requiredChecksPassed !== true ||
      selected.acceptance?.controllerWizardSameAttempt !== true
    ) {
      throw Error('Accepted same-source CLI and monorepo release required.');
    }

    if (artifact) {
      if (!this.runtimeVerifier) {
        throw Error('Accepted runtime verifier required.');
      }

      try {
        this.runtimeVerifier.verifyArtifact(this.packageRoot, process.execPath, receipt, artifact);
      } catch (error) {
        throw Error('checkout-runtime-artifact-verification-failed', { cause: error });
      }
    }

    return {
      source: {
        repository: String(source.repository),
        revision: receipt.sourceRevision,
        tree: receipt.sourceTree,
        version: receipt.version,
        layout: source.sourceLayout,
        wizardTree: String(source.wizardSourceTree),
      },
      controller: reference(selected.images?.controller?.reference),
      wizard: reference(selected.images?.wizard?.reference),
    };
  }

  async prepareCheckoutRuntime(
    checkout: string,
    manifest: string,
    artifact: string,
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
  ): Promise<void> {
    const { source } = this.accepted(manifest, artifact);
    await this.hydrate(checkout, source, env, signal);
  }

  async install(
    checkout: string,
    manifest: string,
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
    artifact?: string,
  ): Promise<void> {
    const { source, controller, wizard } = this.accepted(manifest, artifact);

    if (!path.isAbsolute(checkout) || fs.lstatSync(checkout, { throwIfNoEntry: false })) {
      throw Error('Fresh absolute checkout required.');
    }

    await this.preflight.check(env, signal);
    await this.ubuntu.install(env, signal);
    const run = (binary: string, args: string[]) =>
      this.child.run(binary, args, { cwd: '/', env, signal, timeout: 1800000 });
    // Hooks are disabled for both network fetch and checkout of the accepted commit.
    await run('git', [
      '-c',
      'core.hooksPath=/dev/null',
      'clone',
      '--no-checkout',
      '--',
      source.repository,
      checkout,
    ]);
    await run('git', [
      '-C',
      checkout,
      '-c',
      'core.hooksPath=/dev/null',
      'checkout',
      '--detach',
      source.revision,
    ]);
    await this.hydrate(checkout, source, env, signal);
    await this.installer.install(
      {
        controller,
        wizard,
        persistenceEnv: '/etc/system-bootstrapper/persistence.env',
        releaseMetadata: manifest,
      },
      checkout,
    );
    await this.ready(signal);
  }

  private async hydrate(
    checkout: string,
    source: {
      revision: string;
      tree: string;
      version: string;
      layout: MonorepoSourceLayout;
      wizardTree: string;
    },
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!path.isAbsolute(checkout) || fs.realpathSync(checkout) !== path.resolve(checkout)) {
      throw Error('Exact absolute checkout required.');
    }

    const git = async (...args: string[]) =>
      (
        await this.child.run(
          'git',
          ['-C', checkout, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
          {
            cwd: '/',
            env: {
              PATH: env.PATH,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_OPTIONAL_LOCKS: '0',
              GIT_NO_LAZY_FETCH: '1',
              GIT_NO_REPLACE_OBJECTS: '1',
            },
            signal,
            timeout: 30000,
          },
        )
      ).trim();
    const gitDirectory = await git('rev-parse', '--absolute-git-dir');
    const actualCheckout = await git('rev-parse', '--show-toplevel');

    if (
      !path.isAbsolute(gitDirectory) ||
      actualCheckout !== path.resolve(checkout) ||
      fs.realpathSync(gitDirectory) !== gitDirectory
    ) {
      throw Error('Accepted source tree mismatch.');
    }

    const directory = fs.lstatSync(gitDirectory);

    if (
      !directory.isDirectory() ||
      directory.uid !== process.geteuid?.() ||
      (directory.mode & 0o022) !== 0
    ) {
      throw Error('Owner-controlled Git directory required.');
    }

    const release = fileLock(path.join(gitDirectory, 'system-bootstrapper-runtime.lock'));
    try {
      const wizardPath = sourceWizardPath(source.layout);
      const packageDestination = sourceBootstrapperRoot(checkout);
      const nested = source.layout === 'system-monorepo-v2';

      if (
        /^extensions\.partialclone$|^remote\..+\.promisor$/im.test(
          await git('config', '--local', '--list', '--name-only'),
        ) ||
        (await git('rev-parse', 'HEAD')) !== source.revision ||
        (await git('rev-parse', 'HEAD^{tree}')) !== source.tree ||
        (await git('ls-tree', 'HEAD', ...sourceWizardPaths)) !==
          `040000 tree ${source.wizardTree}\t${wizardPath}` ||
        nested !== (packageDestination !== checkout)
      ) {
        throw Error('Accepted source tree mismatch.');
      }

      if (await git('status', '--porcelain=v1', '--untracked-files=all')) {
        throw Error('checkout-runtime-clean-checkout-required');
      }

      const metadata = JSON.parse(
        fs.readFileSync(path.join(packageDestination, 'package.json'), 'utf8'),
      );
      const version = fs.readFileSync(path.join(checkout, 'VERSION'), 'utf8').trim();

      if (
        version !== source.version ||
        metadata.name !== '@systembootstrapper/cli' ||
        metadata.version !== source.version ||
        metadata.bin?.['system-bootstrapper'] !== 'dist/cli/main.js'
      ) {
        throw Error('checkout-runtime-checkout-package-mismatch');
      }

      prepareCheckoutRuntimeFiles(
        this.packageRoot,
        packageDestination,
        gitDirectory,
        nested,
        signal,
      );
    } finally {
      release();
    }
  }

  async ready(signal?: AbortSignal, timeout = 180000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      try {
        const bounded = AbortSignal.any([
          AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now()))),
          ...(signal ? [signal] : []),
        ]);
        const configuration = await this.request('http://127.0.0.1/configuration', {
          signal: bounded,
          redirect: 'error',
        });
        const reader = configuration.body?.getReader();
        let size = 0,
          html = '';
        try {
          if (reader) {
            while (true) {
              const row = await reader.read();

              if (row.done) {
                break;
              }

              size += row.value.length;

              if (size > 1024 * 1024) {
                throw Error('Readiness response too large.');
              }

              html += Buffer.from(row.value).toString();
            }
          }
        } finally {
          await reader?.cancel();
        }
        const sync = await this.request('http://127.0.0.1/sync/status', {
          signal: bounded,
          redirect: 'error',
        });
        await sync.body?.cancel();

        if (configuration.status === 200 && /<html/i.test(html) && sync.status === 401) {
          return;
        }
      } catch {
        signal?.throwIfAborted();
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.min(2000, Math.max(1, deadline - Date.now())));
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          resolve();
        }
        signal?.addEventListener('abort', done, { once: true });
      });
    }
    throw Error(
      'Wizard/Sync readiness timed out; preserve installed state and inspect native Docker logs.',
    );
  }
}
