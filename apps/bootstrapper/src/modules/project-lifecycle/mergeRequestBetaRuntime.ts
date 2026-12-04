import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Runtime } from './environmentRuntime';
import { ImageRow } from './environmentTypes';
import { BetaBinding, betaBindingForRequest, validate } from './systemBetaBinding';
import { DeploymentRequest } from './types';

/** Runs only in the installed controller. The MR supplies the isolated Wizard image. */
export class MergeRequestBetaRuntime extends Runtime {
  systemBetaBinding?: BetaBinding;
  private pulled = false;

  constructor(
    request: DeploymentRequest,
    private readonly jobToken: string,
    private readonly candidate?: BetaBinding,
  ) {
    super(request);
    this.helperName = 'system_bootstrapper_1';
  }

  protected override selectedSystemBinding() {
    this.systemBetaBinding =
      this.request.action === 'stop'
        ? betaBindingForRequest(this.context, this.request)
        : validate(this.candidate, this.context, this.request);
    return this.systemBetaBinding;
  }

  protected override async verifyExecutor() {
    const controller = await this.inspected(this.helperName);
    const review = this.environment.deployments?.review;

    if (
      this.request.mrIid <= 0 ||
      this.request.delivery !== 'system' ||
      this.request.kind !== 'beta' ||
      this.environment.managementMode !== 'system-monorepo' ||
      review?.active ||
      review?.pending ||
      review?.retired?.length ||
      !controller?.running ||
      controller.image !== this.environment.helperImage ||
      controller.labels?.['com.docker.compose.project'] !== 'system' ||
      controller.labels?.['com.docker.compose.service'] !== 'bootstrapper'
    ) {
      throw Error('A reserved System Beta and its trusted installed controller are required.');
    }
  }

  protected override async candidateImages(binding: BetaBinding) {
    // Called after GitLab has verified the candidate artifact, including the registry digest.
    const registry = new URL(this.context.publicSettings.GITLAB_REGISTRY_URL);

    if (Number(this.context.publicSettings.GITLAB_REGISTRY_DOMAIN_MODE || 0) < 2) {
      registry.port = '5050';
    }

    if (
      registry.protocol !== 'https:' ||
      registry.username ||
      registry.password ||
      !binding.wizardImageRef.startsWith(
        registry.host + '/' + binding.projectPath + '/successor-wizard@sha256:',
      )
    ) {
      throw Error('The accepted Wizard image must belong to the configured HTTPS registry.');
    }

    if (!this.pulled) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-beta-registry-'));
      const client = ['--config', directory];
      try {
        await this.command(
          [...client, 'login', '--username', 'gitlab-ci-token', '--password-stdin', registry.host],
          this.jobToken,
          { timeout: 30000 },
        );
        await this.command([...client, 'pull', binding.wizardImageRef], '', { timeout: 180000 });
        this.pulled = true;
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }

    return this.json<ImageRow[]>(['image', 'inspect', binding.wizardImageRef]);
  }
}
