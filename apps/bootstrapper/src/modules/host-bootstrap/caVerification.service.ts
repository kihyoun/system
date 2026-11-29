import { Injectable } from '@nestjs/common';
import { checkoutResource } from '../../common/runtime/checkoutLayout';
import { checkoutPath } from '../../common/runtime/installationPaths';
import * as policy from '../../common/caPolicy.mjs';
export type { CaProvenance } from '../../common/caPolicy.mjs';
export const certificates = policy.certificates;
export function readCaProvenance(directory = checkoutPath('config/ca')) {
  return policy.readCaProvenance(directory);
}
export function check(values: readonly string[], provenance = readCaProvenance()): number {
  return policy.check(values, provenance);
}
/** The bootstrap entry and installed runtime share the same trust policy. */
@Injectable()
export class CaVerificationService {
  bundle(checkout: string) {
    return policy.verifyBundle(checkout, checkoutResource(checkout, 'config/ca'));
  }

  system(
    checkout: string,
    environment: NodeJS.ProcessEnv = process.env,
    execArguments = process.execArgv,
  ) {
    return policy.verifySystem(
      checkout,
      environment,
      execArguments,
      checkoutResource(checkout, 'config/ca'),
    );
  }
}
