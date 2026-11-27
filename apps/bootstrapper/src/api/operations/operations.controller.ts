import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwtAuth.guard';
import { RuntimeService } from '../runtime/runtime.service';
import { OperationsService } from './operations.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class OperationsController {
  constructor(
    private readonly operations: OperationsService,
    private readonly runtime: RuntimeService,
  ) {}

  @Get('status')
  status() {
    return this.operations.status();
  }

  @Get('operations/credentials')
  @Header('Cache-Control', 'no-store')
  credentials() {
    return this.operations.credentials();
  }

  @Post('command/backup')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  backup(@Body() body: unknown) {
    return this.operations.backup(body);
  }

  @Get('backup/latest')
  @Header('Cache-Control', 'no-store')
  backupLatest() {
    return { operation: this.operations.backupLatest() };
  }

  @Get('backup/:id')
  @Header('Cache-Control', 'no-store')
  backupStatus(@Param('id') id: string) {
    return this.operations.backupStatus(id);
  }

  @Get('backup/:id/download')
  @Header('Cache-Control', 'no-store')
  download(@Param('id') id: string, @Res() response: Response) {
    const result = this.operations.backupDownload(id);
    response.attachment('bootstrapper.zip').type('application/zip').send(result.bytes);
  }

  @Patch('command/system/patch')
  patch() {
    return this.operations.patch();
  }

  @Patch('command/seed')
  async seed(@Res() response: Response) {
    this.respondAndRestart(response, await this.operations.seed());
  }

  @Patch('command/restart')
  async restart(@Res() response: Response) {
    this.respondAndRestart(response, await this.operations.restart());
  }

  private respondAndRestart(response: Response, body: unknown) {
    this.runtime.restartAfterResponse(response, { onDisconnect: true });

    if (!response.destroyed) {
      response.status(200).json(body);
    }
  }

  @Patch('command/harvest')
  harvest() {
    return this.operations.harvest();
  }

  @Patch('command/runners/register')
  registerRunners() {
    return this.operations.registerRunners();
  }

  @Patch('command/runners/unregister')
  unregisterRunners() {
    return this.operations.unregisterRunners();
  }
}
