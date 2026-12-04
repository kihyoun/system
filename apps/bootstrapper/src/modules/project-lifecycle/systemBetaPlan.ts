import { Runtime } from './environmentRuntime';
import { RuntimeContext, ImageRow } from './environmentTypes';
import {
  BetaBinding,
  sha,
  environmentHash,
  requireAvailableBeta,
  validateDefaultBranchBinding,
} from './systemBetaBinding';
export async function plan(runtime: Pick<Runtime, 'canonical' | 'json'>, input: unknown) {
  const value = input as Partial<BetaBinding>;
  const context = await runtime.canonical<RuntimeContext>('read');
  const environment = context.receipt.wizardWorkflow.environments;

  if (!environment || value.operation !== environment.operation) {
    throw new Error('The selected environment reservation changed.');
  }

  const repository = context.receipt.repository;
  const candidate = {
    ...value,
    version: 2,
    sourceLayout:
      value.sourceLayout !== undefined
        ? value.sourceLayout
        : (environment.sourceLayout ?? 'system-monorepo-v1'),
    mrIid: value.mrIid === undefined ? 0 : value.mrIid,
    operation: environment.operation,
    wizardProjectId: repository.id,
    wizardProjectPath: repository.path,
    wizardDefaultBranch: repository.defaultBranch,
    environmentHash: environmentHash(environment),
  };
  const binding = validateDefaultBranchBinding(candidate, context);
  requireAvailableBeta(environment, binding);

  const image = (await runtime.json<ImageRow[]>(['image', 'inspect', binding.helperImage]))[0];

  if (
    image?.Id !== binding.helperImage ||
    image.Config?.Labels?.['org.opencontainers.image.revision'] !== binding.sourceCommit ||
    image.Config?.Labels?.['org.system-bootstrapper.test-job'] !== String(binding.candidateJobId)
  ) {
    throw new Error('The selected immutable helper is not the selected System candidate.');
  }

  const result = {
    binding,
    configurationHash: context.contentHash,
    previousBindingHash: context.systemBetaBindingHash,
  };
  return { ...result, planHash: sha(JSON.stringify(result)) };
}
