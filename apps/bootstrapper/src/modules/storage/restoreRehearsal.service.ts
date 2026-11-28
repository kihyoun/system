import { Inject, Injectable, Module } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ManagedChildProcess, type LifecycleProcess } from '../../common/runtime/managedChild';
import { uncertainFailure } from '../../common/runtime/operationError';
import { ProcessFailure } from '../../common/runtime/process';
import { readRecordFile } from './backupRecord';
import { assertNoNestedSeedMount, durableDirectory, seedDirectory } from './manifest';
import {
  restoreRehearsalConfiguration,
  selectRehearsal,
  type RehearsalInput,
} from './rehearsalInput';
import { requireValue, StorageError } from './types';

const rehearsalProcess = Symbol('RESTORE_REHEARSAL_PROCESS');
const label = 'org.system-bootstrapper.restore-rehearsal';
const dockerHost = 'unix:///var/run/docker.sock';
const platformPaths = { config: '/etc/gitlab', log: '/var/log/gitlab', data: '/var/opt/gitlab' };
type RehearsalPhase =
  | 'verify-pair'
  | 'restore-files'
  | 'start-isolated-gitlab'
  | 'wait-gitlab-readiness'
  | 'verify-restored-gitlab-data';

function failedAt(phase: RehearsalPhase, cause: unknown) {
  return new StorageError('restore-rehearsal-failed-at-' + phase, uncertainFailure(cause), {
    cause,
  });
}

const readyProbe = [
  'exec',
  '/opt/gitlab/embedded/bin/curl',
  '--silent',
  '--output',
  '/dev/null',
  '--write-out',
  '%{http_code}',
  '--max-time',
  '8',
  '--unix-socket',
  '/var/opt/gitlab/gitlab-workhorse/sockets/socket',
  'http://localhost/-/readiness?all=1',
];
const dataProbe = [
  "require 'json'",
  'expected = JSON.parse(STDIN.read)',
  "raise unless User.where(username: 'root').exists? && ApplicationSetting.current",
  "verified = expected['project'] && Project.find_by_full_path(expected.fetch('project'))&.repository&.commit(expected.fetch('commit'))&.id == expected.fetch('commit')",
  "raise if expected['project'] && !verified",
  'puts JSON.generate({users: User.count, projects: Project.count, mergeRequests: MergeRequest.count, runners: Ci::Runner.count, revisionVerified: !!verified})',
].join('\n');

function mounts(directory: string) {
  return Object.entries(platformPaths).map(([component, destination]) => ({
    source: path.join(directory, 'srv/gitlab', component),
    destination,
  }));
}

function object(value: unknown) {
  requireValue(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    'invalid-restore-rehearsal-evidence',
  );
  return value as Record<string, unknown>;
}

function bindingsSafe(bindings: unknown, directory: string) {
  const expected = mounts(directory);
  return (
    Array.isArray(bindings) &&
    bindings.length === expected.length &&
    expected.every(({ source, destination }) =>
      bindings.some(
        (row) =>
          row?.Type === 'bind' &&
          row.Source === source &&
          row.Destination === destination &&
          row.RW === true,
      ),
    )
  );
}

function privateWorkspace(root: string, name: string) {
  const directory = path.join(root, name);
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(path.join(directory, 'owner'), name + '\n', {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    durableDirectory(root);
    return { directory, stat: seedDirectory(directory) };
  } catch (error) {
    throw failedAt('restore-files', error);
  }
}

@Injectable()
export class RestoreRehearsalService {
  constructor(@Inject(rehearsalProcess) private readonly process: LifecycleProcess) {}

  async verify(input: RehearsalInput, signal?: AbortSignal, progress?: (phase: string) => void) {
    progress?.('verify-pair');
    let selected: ReturnType<typeof selectRehearsal>;
    try {
      selected = selectRehearsal(input);
    } catch (error) {
      // Keep the validation codes already exposed by the CLI. OS and parser
      // exceptions may contain private paths or input values.
      if (error instanceof Error && /^[a-z][a-z0-9-]+$/.test(error.message)) {
        throw error;
      }

      throw failedAt('verify-pair', error);
    }
    const { pair } = selected;
    const name = 'system-restore-check-' + randomBytes(16).toString('hex');
    const env = {
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: '/nonexistent',
      DOCKER_HOST: dockerHost,
      GITLAB_IMAGE: pair.seed.gitlabImage,
      LC_ALL: 'C',
    };
    const execute = (
      binary: string,
      args: string[],
      timeout: number | null,
      active?: AbortSignal,
      inputData?: string,
    ) =>
      this.process.run(binary, args, {
        cwd: '/',
        env,
        timeout,
        signal: active,
        input: inputData,
        maxBuffer: 65536,
      });
    const docker = (
      args: string[],
      active: AbortSignal | undefined = signal,
      timeout: number | null = 15000,
      data?: string,
    ) => execute('docker', ['--host=' + dockerHost, ...args], timeout, active, data);
    let imageId: string;
    try {
      imageId = (
        await docker(['image', 'inspect', '--format', '{{.Id}}', pair.seed.gitlabImage])
      ).trim();
    } catch (error) {
      throw failedAt('verify-pair', error);
    }
    requireValue(imageId === pair.seed.gitlabImageId, 'seed-image-identity-mismatch');
    const { directory, stat } = privateWorkspace(input.work, name);
    let id: string | undefined;
    let stage: RehearsalPhase = 'restore-files';
    const announce = (next: RehearsalPhase) => {
      stage = next;
      progress?.(stage);
    };
    const assertOwner = async (container: string, active?: AbortSignal) => {
      const inspect =
        '{{json .Id}} {{json .Image}} {{json .Name}} {{json (index .Config.Labels "' +
        label +
        '")}}';
      const identity = await execute(
        'docker',
        ['--host=' + dockerHost, 'container', 'inspect', '--format', inspect, container],
        15000,
        active,
      );
      requireValue(
        identity.trim() ===
          [container, imageId, '/' + name, name].map((item) => JSON.stringify(item)).join(' '),
        'restore-rehearsal-ownership-changed',
      );
      const isolation =
        '{"network":{{json .HostConfig.NetworkMode}},"privileged":{{json .HostConfig.Privileged}},"ports":{{json .HostConfig.PortBindings}},"mounts":{{json .Mounts}},"pid":{{json .HostConfig.PidMode}},"ipc":{{json .HostConfig.IpcMode}},"devices":{{json .HostConfig.Devices}},"capabilities":{{json .HostConfig.CapAdd}}}';
      const row = object(
        JSON.parse(
          await execute(
            'docker',
            ['--host=' + dockerHost, 'container', 'inspect', '--format', isolation, container],
            15000,
            active,
          ),
        ),
      );
      requireValue(
        row.network === 'none' &&
          row.privileged === false &&
          row.pid !== 'host' &&
          row.ipc !== 'host' &&
          (row.ports === null || Object.keys(object(row.ports)).length === 0) &&
          [row.devices, row.capabilities].every(
            (v) => v === null || (Array.isArray(v) && v.length === 0),
          ) &&
          bindingsSafe(row.mounts, directory),
        'restore-rehearsal-isolation-mismatch',
      );
    };
    let failure: unknown;
    let data:
      | {
          users: number;
          projects: number;
          mergeRequests: number;
          runners: number;
          revisionVerified: boolean;
        }
      | undefined;
    try {
      announce(stage);
      progress?.('restore-rehearsal-workspace ' + name);
      restoreRehearsalConfiguration(directory, selected);
      await execute(
        process.execPath,
        [
          require.resolve('./rehearsalCopyEntry'),
          input.seed,
          directory,
          name,
          pair.seed.generation,
          pair.seed.manifestSha256,
        ],
        null,
        signal,
      );
      const bindings = mounts(directory);
      for (const { source } of bindings) {
        seedDirectory(source, stat.dev);
      }
      for (const file of [
        'srv/gitlab/data/postgresql/data/PG_VERSION',
        'srv/gitlab/config/gitlab-secrets.json',
      ]) {
        const filename = path.join(directory, file);
        requireValue(
          fs.lstatSync(filename).isFile() && fs.realpathSync(filename) === filename,
          'required-restored-gitlab-file-missing',
        );
      }
      announce('start-isolated-gitlab');
      const result = await docker([
        'container',
        'create',
        '--pull=never',
        '--name',
        name,
        '--label',
        label + '=' + name,
        '--network',
        'none',
        '--restart=no',
        '--cpus',
        '2',
        '--memory',
        '6g',
        '--memory-swap',
        '6g',
        '--pids-limit',
        '2048',
        '--shm-size',
        '256m',
        '--log-driver',
        'none',
        '--security-opt',
        'no-new-privileges',
        '--env',
        "GITLAB_OMNIBUS_CONFIG=puma['worker_processes'] = 2",
        '--hostname',
        'restore-check.invalid',
        ...bindings.flatMap(({ source, destination }) => [
          '--mount',
          'type=bind,src=' + source + ',dst=' + destination + ',bind-propagation=rprivate',
        ]),
        imageId,
      ]);
      requireValue(/^[a-f0-9]{64}$/.test(result.trim()), 'restore-rehearsal-create-unconfirmed');
      id = result.trim();
      await assertOwner(id, signal);
      await docker(['container', 'start', id]);
      announce('wait-gitlab-readiness');
      const limit = performance.now() + 15 * 60 * 1000;
      while (true) {
        signal?.throwIfAborted();
        const running = (
          await docker(['container', 'inspect', '--format', '{{.State.Running}}', id])
        ).trim();
        requireValue(running === 'true', 'restore-rehearsal-gitlab-stopped');
        try {
          if ((await docker([readyProbe[0], id, ...readyProbe.slice(1)])).trim() === '200') {
            break;
          }
        } catch (error) {
          if (!(error instanceof ProcessFailure) || error.uncertain || signal?.aborted) {
            throw error;
          }
        }
        requireValue(performance.now() < limit, 'restore-rehearsal-gitlab-readiness-expired');
        await delay(1500, undefined, { signal });
      }
      announce('verify-restored-gitlab-data');
      const sample = object(
        JSON.parse(
          await docker(
            ['exec', '-i', id, 'gitlab-rails', 'runner', dataProbe],
            signal,
            120000,
            JSON.stringify({ project: input.project, commit: input.commit }),
          ),
        ),
      );
      const count = (key: string) => {
        const n = sample[key];
        requireValue(
          typeof n === 'number' && Number.isSafeInteger(n) && n >= 0,
          'restore-rehearsal-data-unverified',
        );
        return n;
      };
      requireValue(
        count('users') > 0 && sample.revisionVerified === Boolean(input.project),
        'restore-rehearsal-data-unverified',
      );
      data = {
        users: count('users'),
        projects: count('projects'),
        runners: count('runners'),
        mergeRequests: count('mergeRequests'),
        revisionVerified: Boolean(sample.revisionVerified),
      };
    } catch (error) {
      failure = error;
    }

    if (id) {
      try {
        await assertOwner(id);
        await execute('docker', ['--host=' + dockerHost, 'container', 'rm', '--force', id], 60000);
        const found = await execute(
          'docker',
          [
            '--host=' + dockerHost,
            'container',
            'ls',
            '--all',
            '--no-trunc',
            '--quiet',
            '--filter',
            'id=' + id,
          ],
          15000,
        );
        requireValue(!found.trim(), 'restore-rehearsal-cleanup-unconfirmed');
      } catch (error) {
        throw Object.assign(
          new AggregateError(
            [...(failure ? [failure] : []), error],
            'restore-rehearsal-cleanup-unconfirmed',
            {
              cause: failure ?? error,
            },
          ),
          { uncertain: true },
        );
      }
    }

    if (failure) {
      throw failedAt(stage, failure);
    }

    requireValue(data, 'restore-rehearsal-data-unverified');
    const observed = seedDirectory(directory, stat.dev);
    requireValue(
      observed.ino === stat.ino &&
        readRecordFile(path.join(directory, 'owner'), 128).toString() === name + '\n',
      'restore-rehearsal-ownership-changed',
    );
    assertNoNestedSeedMount(directory);
    fs.rmSync(directory, { recursive: true });
    durableDirectory(input.work);
    return {
      operation: pair.operation,
      generation: pair.seed.generation,
      configurationSha256: pair.configuration.sha256,
      manifestSha256: pair.seed.manifestSha256,
      gitlabImageId: imageId,
      configurationFiles: selected.files.length,
      ready: true,
      data,
    };
  }
}

@Module({
  providers: [
    { provide: rehearsalProcess, useClass: ManagedChildProcess },
    RestoreRehearsalService,
  ],
})
export class RestoreRehearsalModule {}
