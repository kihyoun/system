import { Body, Controller, Header, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwtAuth.guard';
import { SyncHttpError } from '../http/syncHttpError';
import { configDirectory } from '../../modules/configuration/statePaths';
import { firewallControl, isFirewallOperation } from '../../modules/firewall/control';
import { defaultPolicy, parsePolicy } from '../../modules/firewall/policy';
import { firewallDigest } from '../../modules/firewall/state';

@Controller('firewall')
@UseGuards(JwtAuthGuard)
export class FirewallController {
  @Post(':operation')
  @Header('Cache-Control', 'no-store')
  async run(@Param('operation') operation: string, @Body() input: unknown) {
    if (!isFirewallOperation(operation)) {
      throw new SyncHttpError(404, { message: 'Unknown firewall operation.' });
    }

    try {
      if (process.env.SYSTEM_BOOTSTRAPPER_STAGED_CONTROLLER === '1') {
        if (operation !== 'verify') {
          throw Error('firewall-host-management-disabled-in-staged-controller');
        }

        const policy = parsePolicy(input ?? defaultPolicy());
        return { valid: true, policy, sha256: firewallDigest(policy) };
      }

      return await firewallControl(configDirectory(), operation, input);
    } catch (error) {
      const code =
        error instanceof Error &&
        /^(?:invalid-|overlapping-|unsafe-)?firewall-[a-z0-9-]{1,100}$/.test(error.message)
          ? error.message
          : 'firewall-operation-unavailable';
      throw new SyncHttpError(409, { message: 'The firewall operation was refused.', code });
    }
  }
}
