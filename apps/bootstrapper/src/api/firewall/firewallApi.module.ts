import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FirewallController } from './firewall.controller';

@Module({ imports: [AuthModule], controllers: [FirewallController] })
export class FirewallApiModule {}
