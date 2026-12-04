import { Body, Controller, Get, Headers, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  BetaJobDenied,
  MergeRequestBetaService,
} from '../../modules/project-lifecycle/mergeRequestBeta.service';
import { SyncHttpError } from '../http/syncHttpError';

/** GitLab job-token authentication is scoped exclusively to the owning job on these two routes. */
@Controller('projects/wizard/beta-jobs')
export class BetaJobsController {
  constructor(private readonly jobs: MergeRequestBetaService) {}

  @Post(':action')
  start(
    @Param('action') action: string,
    @Headers('job-token') token: unknown,
    @Body() body: unknown,
    @Res() response: Response,
  ) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
      throw new SyncHttpError(400, { message: 'Send an empty JSON object.' });
    }

    return this.reply(action, token, true, response);
  }

  @Get(':action')
  status(
    @Param('action') action: string,
    @Headers('job-token') token: unknown,
    @Res() response: Response,
  ) {
    return this.reply(action, token, false, response);
  }

  private async reply(action: string, token: unknown, start: boolean, response: Response) {
    if (action !== 'deploy' && action !== 'stop') {
      throw new SyncHttpError(404);
    }

    if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{8,4096}$/.test(token)) {
      throw new SyncHttpError(401, { message: 'GitLab job token required.' });
    }

    const job = await this.jobs.handle(action, token, start).catch((error: unknown) => {
      throw error instanceof BetaJobDenied
        ? new SyncHttpError(403, { message: 'This job is not authorized for Wizard Beta.' })
        : new SyncHttpError(409, {
            message: 'Wizard Beta is unavailable. Check its reservation or active operation.',
          });
    });
    response.set('Cache-Control', 'no-store');

    if (!job) {
      throw new SyncHttpError(404, { message: 'No operation for this job.' });
    }

    if (job.state === 'running') {
      return response.status(202).json({ state: 'running' });
    }

    if (job.state !== 'complete') {
      throw new SyncHttpError(409, {
        message: 'The Wizard Beta operation did not complete successfully.',
      });
    }

    return response
      .status(200)
      .json({ url: job.url, mrIid: job.mrIid, sourceCommit: job.sourceCommit });
  }
}
