import fs from 'node:fs';
import { Module } from '@nestjs/common';
import { ManagedChildProcess } from '../../common/runtime/managedChild';
import { BuildCleanupBackend } from './buildCleanupBackend';
import { measureDockerStorage } from './capacity';
import { CleanupService, cleanupPorts, type CleanupPorts } from './cleanup.service';
import { DockerCleanupBackend } from './dockerCleanup';
import { createRunnerCacheEligibility } from './dockerRunnerCache';
import { CleanupFiles } from './files';
import { GitlabCleanupBackend } from './gitlabCleanupBackend';
import { CleanupLease } from './lease';

@Module({
  providers: [
    ManagedChildProcess,
    CleanupFiles,
    GitlabCleanupBackend,
    {
      provide: BuildCleanupBackend,
      inject: [ManagedChildProcess],
      useFactory: (child: ManagedChildProcess) => new BuildCleanupBackend(child),
    },
    {
      provide: DockerCleanupBackend,
      inject: [ManagedChildProcess, GitlabCleanupBackend],
      useFactory: (child: ManagedChildProcess, gitlab: GitlabCleanupBackend) =>
        new DockerCleanupBackend(child, createRunnerCacheEligibility(gitlab)),
    },
    {
      provide: CleanupLease,
      inject: [ManagedChildProcess, GitlabCleanupBackend],
      useFactory: (child: ManagedChildProcess, gitlab: GitlabCleanupBackend) =>
        new CleanupLease(child, (context, job) => gitlab.jobState(context, job)),
    },
    {
      provide: cleanupPorts,
      inject: [
        DockerCleanupBackend,
        BuildCleanupBackend,
        GitlabCleanupBackend,
        CleanupFiles,
        CleanupLease,
        ManagedChildProcess,
      ],
      useFactory: (
        docker: DockerCleanupBackend,
        build: BuildCleanupBackend,
        gitlab: GitlabCleanupBackend,
        files: CleanupFiles,
        lease: CleanupLease,
        child: ManagedChildProcess,
      ): CleanupPorts => ({
        backends: {
          containers: docker,
          images: docker,
          networks: docker,
          volumes: docker,
          'runner-cache': docker,
          'build-cache': build,
          artifacts: gitlab,
          registry: gitlab,
          files,
        },
        acquire: (context) => lease.acquire(context),
        currentJob: async (context) =>
          !!(await lease.currentExecutor(context)) || (await gitlab.currentJob(context)),
        jobState: (context, job) => gitlab.jobState(context, job),
        usage: async (context, scopes) => {
          const workspace = fs.statfsSync(context.root);
          const daemon = scopes.some(
            (scope) => !['files', 'artifacts', 'registry'].includes(scope),
          );
          return {
            workspaceAvailableBytes: workspace.bavail * workspace.bsize,
            ...(daemon ? await measureDockerStorage(context, child) : {}),
          };
        },
      }),
    },
    CleanupService,
  ],
  exports: [CleanupService],
})
export class CleanupModule {}
