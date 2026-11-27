import {
  createPublicPayload,
  stagePublicPayload,
  verifyPublicPayload,
} from '../../common/publicPayload';
import { sourceResourcePath } from '../../common/runtime/checkoutLayout';
import { sourceCheckoutRoot } from '../../common/runtime/installationPaths';
import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  firewallDefinitionFiles,
  firewallDefinitionsDirectory,
  stageFirewallDefinitions,
} from '../firewall/definitions';

const safeFilesystemCodes = new Set([
  'ENOENT',
  'ENOTDIR',
  'EACCES',
  'EPERM',
  'ELOOP',
  'ENOSPC',
  'EROFS',
]);

export class FirewallPackageAssetsError extends Error {
  constructor(directory: string, cause: unknown) {
    const code =
      cause instanceof Error &&
      'code' in cause &&
      typeof cause.code === 'string' &&
      safeFilesystemCodes.has(cause.code)
        ? cause.code
        : undefined;
    const filename =
      cause instanceof Error && 'path' in cause
        ? firewallDefinitionFiles.find((name) => cause.path === path.join(directory, name))
        : undefined;
    const detail = ['firewall definitions', filename, code].filter(Boolean).join(', ');
    super('Package asset preparation failed (' + detail + ').', { cause });
  }
}

/** Packages shared runtime assets; evidence policies compile with the application. */
@Injectable()
export class PackageAssetsService {
  package(root: string, checkout = sourceCheckoutRoot(root)): void {
    if (!path.isAbsolute(root) || !path.isAbsolute(checkout)) {
      throw Error('absolute-package-root-required');
    }

    if (checkout !== root) {
      stagePublicPayload(checkout, root, sourceResourcePath, true);
      const definitions = path.join(checkout, firewallDefinitionsDirectory);
      try {
        stageFirewallDefinitions(definitions, path.join(root, 'dist/modules/firewall'));
      } catch (cause) {
        throw new FirewallPackageAssetsError(definitions, cause);
      }
    }

    fs.rmSync(path.join(root, 'assets/project-bootstrap/preview-setup'), {
      recursive: true,
      force: true,
    });
    fs.rmSync(path.join(root, 'assets/gitlab/guided-preview-evidence.js'), { force: true });
    fs.rmSync(path.join(root, 'assets/gitlab/guided-preview-evidence-v1.js'), { force: true });
    fs.rmSync(path.join(root, 'assets/gitlab/job-diagnostics.js'), { force: true });

    if (!fs.statSync(path.join(root, 'LICENSE')).isFile()) {
      throw Error('package-license-required');
    }

    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'assets/public-runtime.json'),
      JSON.stringify(createPublicPayload(root)) + '\n',
    );
    verifyPublicPayload(root);
  }
}
