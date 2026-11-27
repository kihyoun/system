import {
  CliInstallationService,
  cliInstallationPaths,
  nativeCliInstallationPaths,
} from './cliInstallation.service';
import { HostInspectionService } from './inspection.service';
import { RuntimeVerificationService } from './runtimeVerification.service';
import { HostInitializeService } from './initialize.service';
import { HostInstallService } from '../host/install';
import { QuickstartPreflightService } from './quickstartPreflight.service';
import { QuickstartService } from './quickstart.service';
import { UbuntuHostService } from './ubuntu.service';
import { RetainedRecoveryService } from './recovery.service';
import { Module } from '@nestjs/common';
import { HostCertificateService } from './certificate.service';
import { LocalHostService } from './local.service';
import { BuildToolsModule } from './buildTools.module';
import { CaVerificationService } from './caVerification.service';
import { CliPublicRelease } from './cliPublicRelease';
import { CliSelfUpdateService } from './cliSelfUpdate.service';
@Module({
  imports: [BuildToolsModule],
  providers: [
    { provide: HostInspectionService, useFactory: () => new HostInspectionService() },
    {
      provide: RuntimeVerificationService,
      inject: [HostInstallService],
      useFactory: (host: HostInstallService) => new RuntimeVerificationService(host),
    },
    {
      provide: HostInitializeService,
      inject: [
        RetainedRecoveryService,
        RuntimeVerificationService,
        UbuntuHostService,
        HostCertificateService,
      ],
      useFactory: (
        recovery: RetainedRecoveryService,
        verification: RuntimeVerificationService,
        ubuntu: UbuntuHostService,
        certificates: HostCertificateService,
      ) => new HostInitializeService(recovery, verification, ubuntu, certificates),
    },
    { provide: HostInstallService, useFactory: () => new HostInstallService() },
    { provide: cliInstallationPaths, useFactory: nativeCliInstallationPaths },
    CliInstallationService,
    { provide: CliPublicRelease, useFactory: () => new CliPublicRelease() },
    {
      provide: CliSelfUpdateService,
      inject: [CliInstallationService, CliPublicRelease],
      useFactory: (installation: CliInstallationService, release: CliPublicRelease) =>
        new CliSelfUpdateService(installation, release),
    },
    { provide: QuickstartPreflightService, useFactory: () => new QuickstartPreflightService() },
    {
      provide: QuickstartService,
      inject: [
        UbuntuHostService,
        HostInstallService,
        QuickstartPreflightService,
        CliInstallationService,
      ],
      useFactory: (
        ubuntu: UbuntuHostService,
        installer: HostInstallService,
        preflight: QuickstartPreflightService,
        runtimeVerifier: CliInstallationService,
      ) =>
        new QuickstartService(
          undefined,
          ubuntu,
          installer,
          undefined,
          undefined,
          preflight,
          runtimeVerifier,
        ),
    },
    { provide: UbuntuHostService, useFactory: () => new UbuntuHostService() },
    { provide: RetainedRecoveryService, useFactory: () => new RetainedRecoveryService() },
    { provide: HostCertificateService, useFactory: () => new HostCertificateService() },
    { provide: LocalHostService, useFactory: () => new LocalHostService() },
    CaVerificationService,
  ],
  exports: [
    HostInspectionService,
    RuntimeVerificationService,
    HostInitializeService,
    QuickstartService,
    BuildToolsModule,
    HostCertificateService,
    LocalHostService,
    UbuntuHostService,
    RetainedRecoveryService,
    CaVerificationService,
  ],
})
export class HostBootstrapModule {}
