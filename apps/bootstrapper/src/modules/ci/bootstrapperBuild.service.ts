import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWithJobCache } from '../cleanup/buildCache';
import { Injectable } from '@nestjs/common';
import { CommittedContextService } from './committedContext.service';
import { contextSelection, runtimeDockerfile } from './contextSelection';
import { readTrackedWizardSource } from '../release/sourceIdentity';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
/** Retains the native upstream build role without passing registry credentials in argv. */
@Injectable()
export class BootstrapperBuildService {
  constructor(
    private readonly context: CommittedContextService,
    private readonly process: LifecycleProcess = new ManagedChildProcess(),
  ) {}

  async build(root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<void> {
    if (
      !path.isAbsolute(root) ||
      ![env.CI_REGISTRY, env.CI_REGISTRY_USER, env.CI_REGISTRY_PASSWORD, env.IMAGE_TAG].every(
        (value) => typeof value === 'string' && value.length > 0 && !/[\r\n\0]/.test(value),
      )
    ) {
      throw Error('native-registry-build-inputs-required');
    }

    const revision = this.context.git(root, ['rev-parse', 'HEAD'], env).toString().trim();

    if (!/^[a-f0-9]{40}$/.test(revision) || revision !== env.CI_COMMIT_SHA) {
      throw Error('bootstrapper-build-checkout-revision-mismatch');
    }

    const tracked = this.context
      .git(root, ['ls-tree', revision, 'wizard', 'apps/wizard'], env)
      .toString();
    const { sourceLayout } = readTrackedWizardSource(tracked.trim());
    const selection = contextSelection(sourceLayout);
    const entries = this.context.entries(root, revision, env);
    this.context.verifySourceSelection(
      entries,
      selection.includedRuntime,
      selection.bootstrapperSource,
    );
    const files = entries.filter((entry) => selection.includedRuntime(entry.name));
    const dockerfile = selection.physical(runtimeDockerfile);
    this.context.requireRegular(files, 'Runtime build refuses links and nested submodules.');

    if (!files.some((entry) => entry.name === dockerfile)) {
      throw Error('bootstrapper-runtime-dockerfile-missing');
    }

    const config = fs.mkdtempSync(path.join(os.tmpdir(), 'system-native-build-'));
    fs.chmodSync(config, 0o700);
    const run = (args: string[], input?: string) =>
      this.process.run('docker', ['--config', config, ...args], {
        cwd: root,
        env,
        signal,
        input,
        timeout: null,
        inherit: input === undefined,
      });
    try {
      const archive = path.join(config, 'context.tar');
      this.context.createArchive(root, files, archive, env, revision);
      this.context.verifyArchive(
        archive,
        files.map((entry) => entry.name),
        env,
      );
      await run(
        ['login', '--username', env.CI_REGISTRY_USER!, '--password-stdin', env.CI_REGISTRY!],
        env.CI_REGISTRY_PASSWORD! + '\n',
      );
      await buildWithJobCache(
        this.process,
        [
          '--config',
          config,
          'build',
          '--provenance=false',
          '--sbom=false',
          '-f',
          dockerfile,
          '-t',
          env.IMAGE_TAG!,
          '-',
        ],
        { cwd: root, env, signal, timeout: null, inherit: true, inputFile: archive },
      );
      await run(['push', env.IMAGE_TAG!]);
    } finally {
      fs.rmSync(config, { recursive: true, force: true });
    }
  }
}
