import { Module, type DynamicModule } from '@nestjs/common';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { FirewallService } from './firewall.service';
import { FirewallStore } from './state';
import { FirewallKernel } from './kernel';
import { FirewallNetworkDiscovery } from './networkDiscovery';
import { FirewallLayers } from './layers';
import { FirewallJournal } from './events';

@Module({})
export class FirewallModule {
  static register(state: string, process: ProcessRunner = nativeProcess): DynamicModule {
    return {
      module: FirewallModule,
      providers: [
        { provide: FirewallStore, useValue: new FirewallStore(state) },
        { provide: FirewallKernel, useValue: new FirewallKernel(process) },
        { provide: FirewallNetworkDiscovery, useValue: new FirewallNetworkDiscovery(process) },
        { provide: FirewallLayers, useValue: new FirewallLayers(process) },
        { provide: FirewallJournal, useValue: new FirewallJournal(process) },
        {
          provide: FirewallService,
          inject: [
            FirewallStore,
            FirewallKernel,
            FirewallNetworkDiscovery,
            FirewallLayers,
            FirewallJournal,
          ],
          useFactory: (...dependencies: ConstructorParameters<typeof FirewallService>) =>
            new FirewallService(...dependencies),
        },
      ],
      exports: [FirewallService],
    };
  }
}
