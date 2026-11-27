import { DockerCleanupBackend } from '../cleanup/dockerCleanup';
import { cleanupAuthority } from '../cleanup/authority';
import { ProcessFailure } from '../../common/runtime/process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { dockerBuild } from './dockerBuild';
import { contextSourcePath, controllerDockerfile } from './contextSelection';
import { hasNestedSource } from '../../common/runtime/checkoutLayout';
import { isMonorepoSourceLayout, sourceWizardPath } from '../../common/runtime/sourceLayout';
import {
  buildMetadataLabelArguments,
  candidateBuildMetadata,
  installWizardBuildInput,
  verifyCandidateBuildLabels,
  verifyWizardBuildOutput,
} from '../../common/runtime/buildMetadata';

type Check = 'isolated' | 'wizard-browser' | 'candidate-image';
const components = [
  'all',
  'gitlab',
  'sync',
  'gitlab-runner',
  'bootstrapper',
  'nginx',
  'wizard',
  'shared',
  'performance',
];

/** Runs repository checks inside resource-bounded children without daemon access. */
@Injectable()
export class ContainerCheckService {
  constructor(private readonly process: LifecycleProcess = new ManagedChildProcess()) {}

  async execute(
    kind: Check,
    root: string,
    env: NodeJS.ProcessEnv,
    selection: string,
    signal?: AbortSignal,
  ) {
    if (!['isolated', 'wizard-browser', 'candidate-image'].includes(kind)) {
      throw Error('unknown-container-check');
    }

    if (![env.CI_PROJECT_ID, env.CI_JOB_ID].every((value) => /^\d+$/.test(value || ''))) {
      throw Error('numeric-ci-identities-required');
    }

    const cleanupOnly = selection === 'cleanup';

    if (
      !cleanupOnly &&
      (kind === 'isolated' ? !components.includes(selection) : selection !== 'run')
    ) {
      throw Error('invalid-container-check-selection');
    }

    const browser = kind === 'wizard-browser';
    const candidate = kind === 'candidate-image';
    const resource = `system-${browser ? 'wizard-browser' : candidate ? 'candidate-check' : 'tests'}-${env.CI_PROJECT_ID}-${env.CI_JOB_ID}`;
    const image = `system-${browser ? 'wizard-browser' : candidate ? 'candidate' : 'component-tests'}:ci-${env.CI_PROJECT_ID}-${env.CI_JOB_ID}`;
    const standaloneWizard = `system-wizard-standalone:ci-${env.CI_PROJECT_ID}-${env.CI_JOB_ID}`;
    const report = path.join(
      root,
      'test-results',
      browser ? 'wizard-browser' : candidate ? 'candidate-image' : 'cleanup',
    );
    const labels: Record<string, string> = {
      'org.system-bootstrapper.test-project': env.CI_PROJECT_ID!,
      'org.system-bootstrapper.test-job': env.CI_JOB_ID!,
      'org.system-bootstrapper.test-kind': kind,
      'org.system-bootstrapper.cleanup-authority': cleanupAuthority(env),
    };
    const labelArgs = Object.entries(labels).flatMap(([key, value]) => [
      '--label',
      `${key}=${value}`,
    ]);
    fs.mkdirSync(report, { recursive: true });
    const run = async (
      args: string[],
      timeout: number | null = null,
      inputFile?: string,
      independent = false,
    ) => {
      const operation =
        args[0] === '--config'
          ? 'create'
          : ['container', 'image'].includes(args[0])
            ? `${args[0]} ${args[1]}`
            : args[0];
      const started = Date.now();
      console.log(`[${kind}] docker ${operation}: started`);

      try {
        const result = await this.process.run('docker', args, {
          cwd: root,
          env,
          timeout,
          inputFile,
          signal: independent ? undefined : signal,
        });
        console.log(`[${kind}] docker ${operation}: passed (${Date.now() - started} ms)`);
        return result;
      } catch (error) {
        console.error(
          `[${kind}] docker ${operation}: failed (${Date.now() - started} ms)`,
          error instanceof ProcessFailure
            ? {
                status: error.status,
                signal: error.signal,
                uncertain: error.uncertain,
              }
            : { status: null, signal: null, uncertain: true },
        );
        throw error;
      }
    };

    const list = (type: string, name: string) =>
      run(
        [
          type,
          'ls',
          ...(type === 'container' ? ['--all'] : []),
          '--filter',
          type === 'container' ? `name=^/${name}$` : `reference=${name}`,
          '--format',
          type === 'container' ? '{{.Names}}' : '{{.Repository}}:{{.Tag}}',
        ],
        80000,
      );
    const cleanup = async (phase: string) => {
      let failure: unknown;
      try {
        await new DockerCleanupBackend(this.process).removeCurrentJobResources(root, env, [
          { scope: 'containers', name: resource },
          { scope: 'images', name: image },
          ...(browser && hasNestedSource(root)
            ? [{ scope: 'images' as const, name: standaloneWizard }]
            : []),
        ]);
      } catch (error) {
        failure = error;
      }
      fs.writeFileSync(
        path.join(report, `${browser || candidate ? 'cleanup-' : ''}${phase}.json`),
        JSON.stringify({ container: resource, image, status: failure ? 'failed' : 'passed' }) +
          '\n',
      );

      if (failure) {
        throw failure;
      }
    };

    if (cleanupOnly) {
      return cleanup('after-script');
    }

    const context = path.join(
      root,
      browser ? '.wizard-browser-context' : candidate ? '.candidate-context' : '.test-context',
    );

    if (
      !/^[0-9a-f]{40}$/.test(env.CI_COMMIT_SHA || '') ||
      fs.readFileSync(path.join(context, 'revision'), 'utf8').trim() !== env.CI_COMMIT_SHA
    ) {
      throw Error('stale-container-check-context');
    }

    const archive = path.join(context, 'context.tar');
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) {
      hash.update(chunk);
    }

    if (hash.digest('hex') !== fs.readFileSync(path.join(context, 'sha256'), 'utf8').trim()) {
      throw Error('container-check-context-checksum-mismatch');
    }

    const prepared: unknown = JSON.parse(
      fs.readFileSync(path.join(context, 'manifest.json'), 'utf8'),
    );

    if (
      !prepared ||
      typeof prepared !== 'object' ||
      !('revision' in prepared) ||
      prepared.revision !== env.CI_COMMIT_SHA
    ) {
      throw Error('container-check-manifest-revision-mismatch');
    }

    const recordedLayout = 'sourceLayout' in prepared ? prepared.sourceLayout : undefined;
    const layout = isMonorepoSourceLayout(recordedLayout) ? recordedLayout : undefined;

    if (
      (recordedLayout !== undefined && !layout) ||
      hasNestedSource(root) !== (layout === 'system-monorepo-v2')
    ) {
      throw Error('container-check-context-layout-mismatch');
    }

    const standalone = browser && layout === 'system-monorepo-v2';

    // Refuse collisions before building or arming cleanup; existing resources are untouched.
    if (
      (await list('container', resource)).trim() ||
      (await list('image', image)).trim() ||
      (standalone && (await list('image', standaloneWizard)).trim())
    ) {
      throw Error('container-check-resource-already-exists');
    }

    const config = fs.mkdtempSync(path.join(os.tmpdir(), 'container-check-'));
    fs.chmodSync(config, 0o700);
    fs.writeFileSync(path.join(config, 'config.json'), '{}\n', { mode: 0o600 });
    let primary: unknown;
    try {
      await dockerBuild(
        this.process,
        [
          'build',
          ...labelArgs,
          ...(kind === 'isolated' && selection === 'bootstrapper' && layout === 'system-monorepo-v2'
            ? ['--target', 'isolated-backup-ssh']
            : []),
          '-f',
          browser
            ? 'tests/wizard-browser.Dockerfile'
            : candidate
              ? contextSourcePath(layout, controllerDockerfile)
              : 'tests/Dockerfile',
          '-t',
          image,
          '-',
        ],
        { cwd: root, env, timeout: null, inputFile: archive, signal },
        path.join(report, 'build.log'),
      );

      if (standalone) {
        const staged = path.join(config, 'source');
        fs.mkdirSync(staged);
        await this.process.run('tar', ['-xf', archive, '-C', staged], {
          cwd: root,
          env,
          timeout: 60_000,
          signal,
        });
        const wizard = path.join(staged, sourceWizardPath(layout));
        const versionFile = await this.process.run(
          'git',
          ['show', env.CI_COMMIT_SHA + ':VERSION'],
          {
            cwd: root,
            env,
            timeout: 3000,
            signal,
          },
        );
        const metadata = candidateBuildMetadata(versionFile, env.CI_COMMIT_SHA, env);
        installWizardBuildInput(wizard, metadata);
        await dockerBuild(
          this.process,
          [
            'build',
            ...labelArgs,
            ...buildMetadataLabelArguments(metadata),
            '--provenance=false',
            '--sbom=false',
            '-f',
            path.join(wizard, 'Dockerfile'),
            '-t',
            standaloneWizard,
            wizard,
          ],
          { cwd: root, env, timeout: null, signal },
          path.join(report, 'standalone-build.log'),
        );
        const imageId = (
          await run(['image', 'inspect', '--format', '{{.Id}}', standaloneWizard])
        ).trim();

        if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) {
          throw Error('standalone-wizard-image-id-invalid');
        }

        verifyCandidateBuildLabels(
          JSON.parse(
            await run(['image', 'inspect', '--format', '{{json .Config.Labels}}', imageId]),
          ),
          metadata,
        );
        verifyWizardBuildOutput(
          JSON.parse(
            await run(
              [
                'run',
                '--rm',
                '--network',
                'none',
                '--memory',
                '64m',
                '--pids-limit',
                '16',
                ...labelArgs,
                '--entrypoint',
                'cat',
                imageId,
                '/usr/share/nginx/html/wizard-build.json',
              ],
              30000,
            ),
          ),
          metadata,
        );
        fs.writeFileSync(
          path.join(report, 'standalone-image.json'),
          JSON.stringify({ revision: env.CI_COMMIT_SHA, sourceLayout: layout, imageId, metadata }) +
            '\n',
        );
      }

      if (candidate) {
        const imageId = (await run(['image', 'inspect', '--format', '{{.Id}}', image])).trim();

        if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) {
          throw Error('candidate-image-id-invalid');
        }

        fs.writeFileSync(
          path.join(report, 'image.json'),
          JSON.stringify({ revision: env.CI_COMMIT_SHA, imageId }) + '\n',
        );
      }

      await run([
        '--config',
        config,
        'create',
        '--name',
        resource,
        ...labelArgs,
        '--init',
        '--network',
        'none',
        '--memory',
        candidate ? '1g' : '2g',
        '--cpus',
        '2',
        '--pids-limit',
        candidate ? '128' : '512',
        ...(candidate ? ['--entrypoint', 'node'] : []),
        image,
        ...(candidate
          ? ['/system/dist/cli/main.js', 'ci', 'candidate-runtime', '/system']
          : browser
            ? []
            : [selection]),
      ]);
      await run(['start', resource]);
      try {
        const status = (await run(['wait', resource])).trim();

        console.log(
          `[${kind}] container exit status: ${/^\d+$/.test(status) ? status : 'invalid'}`,
        );

        if (status !== '0') {
          primary = /^\d+$/.test(status)
            ? new ProcessFailure(
                'container-check',
                Number(status),
                null,
                false,
                undefined,
                kind === 'isolated' ? `isolated-${selection}` : kind,
              )
            : Error('container-check-invalid-exit-status');
        }
      } catch (error) {
        primary = error;
      }
      try {
        process.stdout.write(await run(['logs', resource], 150000, undefined, true));
      } catch (error) {
        primary ??= error;
      }

      if (!candidate) {
        try {
          await run(
            [
              'cp',
              `${resource}:/candidate/test-results/${browser ? 'wizard-browser/.' : '.'}`,
              browser ? report : path.join(root, 'test-results/'),
            ],
            200000,
            undefined,
            true,
          );
        } catch (error) {
          primary ??= error;
        }
      }
    } catch (error) {
      primary ??= error;
    }
    try {
      await cleanup('on-exit');
    } catch (error) {
      primary ??= error;
    }
    fs.rmSync(config, { recursive: true, force: true });

    if (
      browser &&
      (!fs.existsSync(path.join(report, 'junit.xml')) ||
        fs.statSync(path.join(report, 'junit.xml')).size === 0)
    ) {
      fs.writeFileSync(
        path.join(report, 'junit.xml'),
        '<?xml version="1.0"?><testsuite name="wizard-browser" tests="1" failures="1"><testcase name="full-native-browser-suite"><failure message="Browser build, launch, report copy or execution failed; see job log"/></testcase></testsuite>\n',
      );
      primary ??= Error('browser-check-missing-junit');
    }

    if (candidate) {
      fs.writeFileSync(
        path.join(report, 'junit.xml'),
        `<?xml version="1.0"?><testsuite name="candidate-image" tests="1" failures="${primary ? 1 : 0}"><testcase name="full-system-build-and-runtime">${primary ? '<failure message="Candidate build or runtime validation failed; see job log"/>' : ''}</testcase></testsuite>\n`,
      );
    }

    if (primary) {
      throw primary;
    }
  }
}
