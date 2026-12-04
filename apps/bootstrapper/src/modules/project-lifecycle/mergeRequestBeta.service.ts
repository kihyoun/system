import { Injectable } from '@nestjs/common';
import { checkoutRoot } from '../../common/runtime/installationPaths';
import { uncertainFailure } from '../../common/runtime/operationError';
import { configDirectory } from '../configuration/statePaths';
import { GitlabCredentialService } from '../gitlab-provision/credential.service';
import { GitlabNativeApiService } from '../gitlab-provision/nativeApi.service';
import { GitlabNativeContextService } from '../gitlab-provision/nativeContext.service';
import { lookupJob, startJob, withProjectLock } from '../project-workflow/projectWorkflow';
import { StorageLease } from '../storage/lease';
import { CanonicalSession } from './canonicalSession';
import { accepted, row } from './evidenceCommon';
import { mergeRequestCandidate, mergeRequestJob } from './mergeRequestBetaCandidate';
import { MergeRequestBetaRuntime } from './mergeRequestBetaRuntime';

export class BetaJobDenied extends Error {}

@Injectable()
export class MergeRequestBetaService {
  constructor(
    private readonly contexts: GitlabNativeContextService,
    private readonly api: GitlabNativeApiService,
    private readonly credentials: GitlabCredentialService,
  ) {}

  async handle(action: 'deploy' | 'stop', token: string, start: boolean) {
    const checkout = checkoutRoot();
    const directory = configDirectory();
    const { receipt } = new CanonicalSession({ configDirectory: directory }).read();
    let authenticated: ReturnType<typeof mergeRequestJob>;
    try {
      const context = await this.contexts.resolve(checkout);
      authenticated = mergeRequestJob(action, await this.api.currentJob(context, token), receipt);
    } catch {
      throw new BetaJobDenied();
    }

    const { request, projectPath, userId } = authenticated;
    const id = `mr-beta-${request.projectId}-${request.jobId}-${action}`;
    const previous = lookupJob(id);

    if (previous || !start) {
      return previous;
    }

    const authority = await this.credentials.existing({ checkout });
    const read = (route: string) =>
      this.api.request(authority.context, authority.credential.token, 'GET', route);
    const get = async (route: string) => {
      const response = await read(route);
      accepted(response.status === 200);
      return response.value;
    };
    const membership = await read(`projects/${request.projectId}/members/all/${userId}`);

    if (membership.status === 403 || membership.status === 404) {
      throw new BetaJobDenied();
    }

    accepted(membership.status === 200);
    const member = row(membership.value);

    if (
      member.id !== userId ||
      member.state !== 'active' ||
      (member.access_level !== 40 && member.access_level !== 50) ||
      !(await this.api.manualJob(
        authority.context,
        authority.credential.token,
        projectPath,
        request.jobId,
      ))
    ) {
      throw new BetaJobDenied();
    }

    // Two deliveries of the same authenticated request may finish authorization together.
    const running = lookupJob(id);

    if (running) {
      return running;
    }

    return withProjectLock(id, () =>
      startJob(id, async () => {
        const env = receipt.wizardWorkflow!.environments!;
        const lease = new StorageLease(directory, {
          helperName: 'system_bootstrapper_1',
          imageId: env.helperImage,
          operation: request.operation,
        });
        let settled = true;
        try {
          const candidate =
            action === 'deploy'
              ? await mergeRequestCandidate({ get }, receipt, request)
              : undefined;
          const runtime = new MergeRequestBetaRuntime(request, token, candidate);
          await runtime.run();
          return {
            url: 'https://' + runtime.setting.host,
            mrIid: request.mrIid,
            sourceCommit: request.sourceCommit,
          };
        } catch (error) {
          settled = !uncertainFailure(error);
          throw Error(
            'The Wizard Beta job failed its candidate, ownership, readiness or routing checks.',
          );
        } finally {
          lease.release(settled);
        }
      }),
    );
  }
}
