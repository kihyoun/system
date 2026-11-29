import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { fileLock } from '../../common/runtime/fileLock';
import { readPrivateInput } from '../host/privateInput';
import { atomic } from '../gitlab-upgrade/checkpointFiles';
import { record } from '../release/sourceIdentity';
import { GitlabCredentialService, type GitlabCredentialOptions } from './credential.service';
import { GitlabNativeApiService, type GitlabMethod } from './nativeApi.service';
import { GitlabProvisionError } from './gitlabProvisionError';

export interface UpgradeCredentialOptions extends GitlabCredentialOptions {
  directory: string;
}
interface CredentialReceipt {
  format: 'system-upgrade-read-credential-v1';
  state: 'requested' | 'issued' | 'revoked';
  name: string;
  expiresAt: string;
  userId: number;
  tokenId?: number;
}
const journalFilename = 'read-credential.json';
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const uncertain = (code: string, cause?: unknown) =>
  Object.assign(new GitlabProvisionError(code, { cause }), { uncertain: true });
function requireCredential(condition: unknown, code: string): asserts condition {
  if (!condition) {
    throw new GitlabProvisionError(code);
  }
}
function read(directory: string): CredentialReceipt | undefined {
  const filename = path.join(directory, journalFilename);

  if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
    return;
  }

  const row = record(
    JSON.parse(
      readPrivateInput(filename, 4096, { owner: process.geteuid?.(), mode: 0o600 }).toString(),
    ),
  );
  requireCredential(
    row.format === 'system-upgrade-read-credential-v1' &&
      ['requested', 'issued', 'revoked'].includes(String(row.state)) &&
      typeof row.name === 'string' &&
      /^system-bootstrapper-upgrade-read-[a-f0-9]{32}$/.test(row.name) &&
      typeof row.expiresAt === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.expiresAt) &&
      positive(row.userId) &&
      (row.state === 'requested' ? row.tokenId === undefined : positive(row.tokenId)),
    'upgrade-read-credential-journal-invalid',
  );
  return row as unknown as CredentialReceipt;
}
function save(directory: string, row: CredentialReceipt): void {
  atomic(path.join(directory, journalFilename), JSON.stringify(row) + '\n');
}
function directoryGuard(directory: string) {
  const stat = fs.lstatSync(directory);
  requireCredential(
    path.isAbsolute(directory) &&
      fs.realpathSync(directory) === directory &&
      stat.isDirectory() &&
      stat.uid === process.geteuid?.() &&
      (stat.mode & 0o077) === 0,
    'private-upgrade-credential-directory-required',
  );
  return fileLock(path.join(directory, '.read-credential.lock'));
}
function exactToken(
  token: Record<string, unknown>,
  row: CredentialReceipt,
): token is typeof token & { id: number } {
  return (
    positive(token.id) &&
    token.user_id === row.userId &&
    token.name === row.name &&
    token.expires_at === row.expiresAt &&
    Array.isArray(token.scopes) &&
    token.scopes.length === 1 &&
    token.scopes[0] === 'read_api' &&
    (row.tokenId === undefined || row.tokenId === token.id)
  );
}

/** Issue a short-lived read-only token using the already owned instance credential. */
@Injectable()
export class UpgradeReadCredentialService {
  constructor(
    private readonly credentials: GitlabCredentialService,
    private readonly api: GitlabNativeApiService,
  ) {}

  private async authority(options: UpgradeCredentialOptions, cleanup = false) {
    const existing = await this.credentials.existing({
      checkout: options.checkout,
      configDirectory: options.configDirectory,
      signal: cleanup ? undefined : options.signal,
    });
    const { context, credential, account } = existing;
    const call = (method: GitlabMethod, route: string, body?: unknown) =>
      this.api.request(context, credential.token, method, route, body);
    const user = await call('GET', 'user');
    const self = await call('GET', 'personal_access_tokens/self');
    requireCredential(
      user.status === 200 && self.status === 200,
      'upgrade-read-credential-authority-invalid',
    );
    const administrator = record(user.value);
    const token = record(self.value);
    requireCredential(
      administrator.id === account.id &&
        administrator.username === account.username &&
        administrator.state === 'active' &&
        administrator.is_admin === true &&
        token.id === credential.id &&
        token.user_id === account.id &&
        token.active === true &&
        token.revoked === false,
      'upgrade-read-credential-authority-invalid',
    );
    return { userId: account.id, call };
  }

  private async revoke(options: UpgradeCredentialOptions, expected: CredentialReceipt) {
    const { userId, call } = await this.authority(options, true);
    requireCredential(userId === expected.userId, 'upgrade-read-credential-owner-changed');
    const readToken = async (id: number) => {
      const response = await call('GET', 'personal_access_tokens/' + id);
      requireCredential(response.status === 200, 'upgrade-read-credential-reconciliation-required');
      const token = record(response.value);
      requireCredential(exactToken(token, expected), 'upgrade-read-credential-owner-changed');
      return token;
    };
    let id = expected.tokenId;

    if (id === undefined) {
      const matching: Record<string, unknown>[] = [];
      let page = 1;
      for (; page <= 10; page++) {
        const query =
          'personal_access_tokens?user_id=' +
          userId +
          '&search=' +
          expected.name +
          '&per_page=100&page=' +
          page;
        const response = await call('GET', query);
        requireCredential(
          response.status === 200 && Array.isArray(response.value),
          'upgrade-read-credential-reconciliation-required',
        );
        matching.push(
          ...response.value.map(record).filter((token) => token.name === expected.name),
        );

        if (response.value.length < 100) {
          break;
        }
      }
      requireCredential(
        page <= 10 && matching.length === 1 && exactToken(matching[0], expected),
        'upgrade-read-credential-reconciliation-required',
      );
      id = matching[0].id;
    }

    const previous = await readToken(id);

    if (previous.revoked !== true) {
      try {
        await call('DELETE', 'personal_access_tokens/' + id);
      } catch {
        // A lost DELETE response can only be settled by a positive readback.
      }
    }

    const final = await readToken(id);
    requireCredential(
      final.revoked === true && final.active === false,
      'upgrade-read-credential-revocation-unconfirmed',
    );
    save(options.directory, { ...expected, tokenId: id, state: 'revoked' });
  }

  inspect(directory: string): CredentialReceipt | undefined {
    return read(directory);
  }

  async reconcile(options: UpgradeCredentialOptions): Promise<void> {
    const release = directoryGuard(options.directory);
    try {
      const receipt = read(options.directory);

      if (receipt && receipt.state !== 'revoked') {
        await this.revoke(options, receipt);
      }
    } catch (error) {
      throw uncertain('upgrade-read-credential-reconciliation-required', error);
    } finally {
      release();
    }
  }

  async use<T>(
    options: UpgradeCredentialOptions,
    action: (secret: string) => Promise<T>,
  ): Promise<T> {
    const release = directoryGuard(options.directory);
    try {
      const prior = read(options.directory);
      requireCredential(
        !prior || prior.state === 'revoked',
        'upgrade-read-credential-reconciliation-required',
      );
      const authority = await this.authority(options);
      const expiresAt = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
      let receipt: CredentialReceipt = {
        format: 'system-upgrade-read-credential-v1',
        state: 'requested',
        name: 'system-bootstrapper-upgrade-read-' + randomBytes(16).toString('hex'),
        userId: authority.userId,
        expiresAt,
      };
      save(options.directory, receipt);
      let result: T | undefined;
      let failure: unknown;
      try {
        const response = await authority.call(
          'POST',
          'users/' + receipt.userId + '/personal_access_tokens',
          { name: receipt.name, scopes: ['read_api'], expires_at: expiresAt },
        );
        requireCredential(response.status === 201, 'upgrade-read-credential-create-unconfirmed');
        const token = record(response.value);
        requireCredential(
          exactToken(token, receipt) &&
            token.revoked === false &&
            token.active === true &&
            typeof token.token === 'string' &&
            token.token.length > 0 &&
            token.token.length < 4096 &&
            !/[\r\n\0]/.test(token.token),
          'upgrade-read-credential-response-invalid',
        );
        receipt = { ...receipt, tokenId: token.id, state: 'issued' };
        save(options.directory, receipt);
        result = await action(token.token);
      } catch (error) {
        failure = error;
      }

      try {
        await this.revoke(options, receipt);
      } catch (error) {
        throw uncertain('upgrade-read-credential-revocation-unconfirmed', failure ?? error);
      }

      if (failure !== undefined) {
        throw failure;
      }

      return result as T;
    } finally {
      release();
    }
  }
}
