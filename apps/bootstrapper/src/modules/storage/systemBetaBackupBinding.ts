import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import {
  canonicalWizardReceipt,
  systemBetaBindingEntry,
} from '../project-lifecycle/canonicalWizardReceipt';
import { validateDefaultBranchBinding } from '../project-lifecycle/systemBetaBinding';
import { readRecordFile, sha256, validDigest } from './backupRecord';
import { requireValue, StorageError } from './types';

export interface SystemBetaBackupBinding {
  content: string;
  sha256: string;
}

const bindingLimit = 10_000;
const invalidBinding = 'invalid-system-beta-backup-binding';
const numberFields = [
  'version',
  'mrIid',
  'wizardProjectId',
  'namespaceId',
  'projectId',
  'pipelineId',
  'candidateJobId',
];
const stringFields = [
  'sourceLayout',
  'operation',
  'environmentHash',
  'wizardProjectPath',
  'wizardDefaultBranch',
  'projectPath',
  'defaultBranch',
  'sourceCommit',
  'wizardSourceTree',
  'helperImage',
  'wizardImageId',
  'wizardImageRef',
];

function immutableImageReference(value: string): boolean {
  const ipv6 = /^\[([0-9a-fA-F:.]+)\](?::[0-9]+)?\//.exec(value);
  const reference = ipv6 ? value.slice(ipv6[0].length) : value;
  return (
    (!ipv6 || isIP(ipv6[1]) === 6) &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(reference) &&
    !reference.includes('://')
  );
}

export function verifySystemBetaBackupBinding(value: unknown, wizard: Buffer | undefined) {
  requireValue(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === 2 &&
      'content' in value &&
      typeof value.content === 'string' &&
      'sha256' in value &&
      validDigest(value.sha256),
    invalidBinding,
  );
  const { content, sha256: digest } = value;
  const bytes = Buffer.from(content);
  requireValue(
    wizard &&
      bytes.length <= bindingLimit &&
      bytes.toString('utf8') === content &&
      sha256(bytes) === digest,
    invalidBinding,
  );
  try {
    const binding: unknown = JSON.parse(content);
    const fieldCount = numberFields.length + stringFields.length;
    requireValue(
      binding &&
        typeof binding === 'object' &&
        !Array.isArray(binding) &&
        Object.keys(binding).length === fieldCount &&
        // JSON.parse omits duplicate keys, while the portable copy retains their bytes.
        [...content.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/gs)].filter((match) => match[1]).length ===
          fieldCount,
      invalidBinding,
    );
    const fields = binding as Record<string, unknown>;
    requireValue(
      numberFields.every((key) => typeof fields[key] === 'number') &&
        stringFields.every((key) => typeof fields[key] === 'string'),
      invalidBinding,
    );
    const receipt = canonicalWizardReceipt(wizard.toString('utf8'));
    const selected = validateDefaultBranchBinding(binding, { receipt });
    requireValue(
      /^[a-f0-9]{48}$/.test(selected.operation) &&
        /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(selected.wizardProjectPath) &&
        !selected.wizardProjectPath.split('/').some((part) => part === '.' || part === '..') &&
        !/[\s\x00-\x1f\x7f]/.test(selected.wizardDefaultBranch) &&
        selected.wizardDefaultBranch &&
        immutableImageReference(selected.wizardImageRef),
      invalidBinding,
    );
    return { binding: { content, sha256: digest }, receipt };
  } catch (cause) {
    throw new StorageError(invalidBinding, false, { cause });
  }
}

export function readSystemBetaBackupBinding(state: string): SystemBetaBackupBinding | undefined {
  const filename = path.join(state, systemBetaBindingEntry);
  try {
    const projects = fs.lstatSync(path.dirname(filename), { throwIfNoEntry: false });
    requireValue(!projects || projects.isDirectory(), 'unsafe-system-beta-binding');
    const bytes = readRecordFile(filename, bindingLimit);
    const content = bytes.toString('utf8');
    requireValue(Buffer.from(content).equals(bytes), invalidBinding);
    return { content, sha256: sha256(bytes) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    if (error instanceof StorageError && error.code === invalidBinding) {
      throw error;
    }

    throw new StorageError('unsafe-system-beta-binding', false, { cause: error });
  }
}
