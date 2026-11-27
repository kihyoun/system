import {
  serviceOrigin,
  type RuntimeVerificationService,
} from '../host-bootstrap/runtimeVerification.service';
import { decodeBackupStatus, object, type BackupStatus } from '../storage/backupRecord';
import { requireValue } from './install';
import type { RuntimeConfig } from './runtimeInspection';

export class BackupSyncClient {
  private token?: string;
  private readonly origin: string;

  constructor(
    private readonly settings: RuntimeConfig,
    private readonly runtime: Pick<RuntimeVerificationService, 'http'>,
  ) {
    requireValue(settings.SYNC_ENABLE === 'true', 'coordinated-backup-requires-enabled-sync');
    this.origin = serviceOrigin(settings, 'SYNC');
  }

  private async request(route: string, signal: AbortSignal, body?: object) {
    if (!this.token) {
      const login = await this.runtime.http(this.origin + '/login', signal, {
        username: this.settings.SYNC_USER,
        password: this.settings.SYNC_PASS,
      });
      requireValue(login.status === 200, 'backup-sync-authentication-failed');
      const token = object(JSON.parse(login.body.toString())).accessToken;
      requireValue(
        typeof token === 'string' && token.length > 0,
        'backup-sync-authentication-failed',
      );
      this.token = token;
    }

    const response = await this.runtime.http(this.origin + route, signal, body, {
      Authorization: 'Bearer ' + this.token,
    });

    if (response.status === 401) {
      this.token = undefined;
    }

    return response;
  }

  async start(signal: AbortSignal): Promise<BackupStatus> {
    let response;
    try {
      response = await this.request('/command/backup', signal, {});
    } catch (error) {
      if (error instanceof Error && error.message === 'backup-sync-authentication-failed') {
        throw error;
      }

      throw Error('backup-submission-unconfirmed-check-backup-status', { cause: error });
    }
    requireValue(
      response.status === 202,
      response.status === 409
        ? 'backup-start-refused-check-operation-and-storage'
        : 'backup-start-request-failed',
    );
    return decodeBackupStatus(JSON.parse(response.body.toString()));
  }

  async status(id: string, signal: AbortSignal): Promise<BackupStatus> {
    requireValue(/^[a-f0-9]{32}$/.test(id), 'invalid-backup-operation');
    const route = '/backup/' + id;
    let response = await this.request(route, signal);

    if (response.status === 401) {
      response = await this.request(route, signal);
    }

    requireValue(response.status === 200, 'backup-status-request-failed');
    return decodeBackupStatus(JSON.parse(response.body.toString()), id);
  }
}
