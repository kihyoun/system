import crypto from 'node:crypto';
import type { EnvironmentReservation } from './upgradeTypes';

const prefix = '# BOOTSTRAPPER_PROJECT=';
export const canonicalWizardEntry = '.projects.env/.wizard.env';
export const systemBetaBindingEntry = canonicalWizardEntry + '.system-beta.json';

export interface CanonicalReceipt {
  defaultProject: boolean;
  template: string;
  state: string;
  operation: string;
  namespaceId: number;
  repository: {
    id: number;
    path: string;
    defaultBranch: string;
    ciPath: string;
    systemProject: boolean;
    managementMode?: string;
    namespaceId?: number;
  };
  sourcePrimary?: unknown;
  wizardWorkflow?: {
    environments?: EnvironmentReservation;
  };
}

export function canonicalWizardReceipt(text: string): CanonicalReceipt {
  if (
    text[807] !== '$' ||
    crypto.createHash('md5').update(text.slice(0, 1184)).digest('hex') !==
      'bd4a8426355824593a5e21ad759830c1'
  ) {
    throw new Error('signature');
  }

  const lines = text.split('\n').filter((line) => line.startsWith(prefix));

  if (lines.length !== 1) {
    throw new Error('receipt');
  }

  const receipt: CanonicalReceipt = JSON.parse(
    Buffer.from(lines[0].slice(prefix.length), 'base64').toString(),
  );

  if (
    receipt?.defaultProject !== true ||
    receipt.template !== 'wizard' ||
    receipt.state !== 'complete' ||
    receipt.repository?.systemProject !== true ||
    !(
      (receipt.repository.managementMode === 'source-primary' &&
        receipt.repository.ciPath === '.gitlab/primary.yml') ||
      (!receipt.repository.managementMode &&
        receipt.repository.ciPath === '.system-bootstrapper/ci.yml')
    )
  ) {
    throw new Error('ownership');
  }

  return receipt;
}
