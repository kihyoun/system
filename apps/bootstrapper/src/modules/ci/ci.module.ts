import { ImageCompatibilityService } from '../build/imageCompatibility.service';
import { BootstrapperBuildService } from './bootstrapperBuild.service';
import { CodeqlToolchainService } from './codeqlToolchain.service';
import { DocumentationCheckService } from './documentation.service';
import { CandidateRuntimeService } from './candidateRuntime.service';
import { ContainerCheckService } from './containerCheck.service';
import { CodeqlParentService } from './codeqlParent.service';
import { CodeqlService } from './codeql.service';
import { ContextModule } from './context.module';
import { CommittedContextService } from './committedContext.service';
import { Module } from '@nestjs/common';
import { PlatformCheckService } from './platform.service';
@Module({
  imports: [ContextModule],
  providers: [
    ImageCompatibilityService,
    {
      provide: BootstrapperBuildService,
      inject: [CommittedContextService],
      useFactory: (context: CommittedContextService) => new BootstrapperBuildService(context),
    },
    { provide: CodeqlToolchainService, useFactory: () => new CodeqlToolchainService() },
    { provide: DocumentationCheckService, useFactory: () => new DocumentationCheckService() },
    { provide: CandidateRuntimeService, useFactory: () => new CandidateRuntimeService() },
    { provide: ContainerCheckService, useFactory: () => new ContainerCheckService() },
    { provide: CodeqlParentService, useFactory: () => new CodeqlParentService() },
    { provide: CodeqlService, useFactory: () => new CodeqlService() },
    { provide: PlatformCheckService, useFactory: () => new PlatformCheckService() },
  ],
  exports: [
    ImageCompatibilityService,
    BootstrapperBuildService,
    CodeqlToolchainService,
    DocumentationCheckService,
    CandidateRuntimeService,
    ContainerCheckService,
    PlatformCheckService,
    CodeqlService,
    CodeqlParentService,
  ],
})
export class CiModule {}
