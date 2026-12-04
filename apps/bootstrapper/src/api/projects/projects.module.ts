import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RuntimeModule } from '../runtime/runtime.module';
import { ProjectsController } from './projects.controller';
import { BetaJobsController } from './betaJobs.controller';
import { MergeRequestBetaService } from '../../modules/project-lifecycle/mergeRequestBeta.service';
import { GitlabProvisionModule } from '../../modules/gitlab-provision/gitlabProvision.module';
import { ProjectsService } from './projects.service';
import { WizardEnvironmentsModule } from '../../modules/wizard-environments/wizardEnvironments.module';

@Module({
  imports: [AuthModule, RuntimeModule, WizardEnvironmentsModule, GitlabProvisionModule],
  controllers: [ProjectsController, BetaJobsController],
  providers: [ProjectsService, MergeRequestBetaService],
})
export class ProjectsModule {}
