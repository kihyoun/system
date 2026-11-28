import { Inject, Injectable } from '@nestjs/common';
import {
  ManagedChildFailure,
  type ChildOptions,
  type LifecycleProcess,
} from '../../common/runtime/managedChild';
import { ProcessFailure } from '../../common/runtime/process';
import {
  containerId,
  ownedInstance,
  ownedServiceNamePattern,
  serviceNames,
  type OwnedInstance,
  type ServiceInstance,
  type ServiceName,
} from './serviceIdentity';
import { safeLogSnapshot, type ServiceLogEvent } from './serviceLogs';

export const observationProcess = Symbol('SERVICE_OBSERVATION_PROCESS');
const nativeEnvironment = () => {
  const env = { ...process.env };
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) {
    delete env[key];
  }
  return env;
};
// Treat missing and empty Compose labels alike when checking ownership.
const label = (key: string) =>
  '{{json (or (and $labels (index $labels "com.docker.compose.' + key + '")) "")}}';
const inspectFormat =
  '{{$labels := index .Config "Labels"}}' +
  '{{$hasSocket := false}}{{$config := ""}}{{range .Mounts}}{{if eq .Type "bind"}}' +
  '{{if and (eq .Source "/var/run/docker.sock") (eq .Destination "/var/run/docker.sock")}}{{$hasSocket = true}}{{end}}' +
  '{{if eq .Destination "/etc/gitlab-runner"}}{{$config = .Source}}{{end}}{{end}}{{end}}' +
  '{"id":{{json .Id}},"name":{{json .Name}},"state":{{json .State.Status}},' +
  // Docker omits Health for containers without a health check.
  '"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}},' +
  '"exitCode":{{json .State.ExitCode}},"restarts":{{json .RestartCount}},"outOfMemory":{{json .State.OOMKilled}},' +
  '"project":' +
  label('project') +
  ',"composeService":' +
  label('service') +
  ',"number":' +
  label('container-number') +
  ',"oneOff":' +
  label('oneoff') +
  ',' +
  '"dockerBind":{{json $hasSocket}},"runnerConfig":{{json $config}}}';

type LogState = 'available' | 'unavailable' | 'output-limit' | 'changed';
interface InstanceLogs {
  instance: string;
  state: LogState;
  events: ServiceLogEvent[];
  suppressed: number;
}

@Injectable()
export class ServiceObservationService {
  constructor(@Inject(observationProcess) private readonly process: LifecycleProcess) {}

  private docker(
    args: string[],
    signal: AbortSignal,
    options: Partial<Pick<ChildOptions, 'maxBuffer' | 'timeout' | 'output'>> = {},
  ) {
    return this.process.run('docker', ['--host=unix:///var/run/docker.sock', ...args], {
      cwd: '/',
      env: nativeEnvironment(),
      signal,
      timeout: 3000,
      maxBuffer: 128 * 1024,
      ...options,
    });
  }

  private async scan(
    signal: AbortSignal,
    service?: ServiceName,
    retry = true,
  ): Promise<OwnedInstance[]> {
    const output = await this.docker(
      [
        'container',
        'ls',
        '--all',
        '--no-trunc',
        '--filter',
        'name=' + ownedServiceNamePattern(service),
        '--format',
        '{{.ID}}',
      ],
      signal,
    );
    const ids = output.trim().split('\n').filter(Boolean);

    if (ids.length > 100 || ids.some((id) => !containerId.test(id))) {
      throw Error('service-inventory-limit-or-invalid-identity');
    }

    if (ids.length === 0) {
      return [];
    }

    let details: string;
    try {
      details = await this.docker(
        ['container', 'inspect', '--format', inspectFormat, ...ids],
        signal,
      );
    } catch (error) {
      if (
        retry &&
        error instanceof ProcessFailure &&
        error.status === 1 &&
        !error.uncertain &&
        !signal.aborted
      ) {
        return this.scan(signal, service, false);
      }

      throw error;
    }
    const selected = new Set(ids);
    const instances = details
      .trim()
      .split('\n')
      .flatMap((line) => {
        const item = ownedInstance(JSON.parse(line) as unknown, selected);
        return item && (service === undefined || item.service === service) ? [item] : [];
      });
    const keys = new Set(instances.map((row) => row.instance));

    if (keys.size !== instances.length) {
      throw Error('service-inventory-ambiguous');
    }

    return instances.sort((left, right) =>
      left.instance.localeCompare(right.instance, 'en', { numeric: true }),
    );
  }

  async status(service: ServiceName | undefined, signal: AbortSignal) {
    const rows = await this.scan(signal, service);
    return {
      services: (service ? [service] : serviceNames).map((name) => {
        const instances: ServiceInstance[] = rows
          .filter((row) => row.service === name)
          .map(({ id: _id, ...row }) => row);
        return { service: name, presence: instances.length ? 'present' : 'absent', instances };
      }),
    };
  }

  private async instanceLogs(
    selected: OwnedInstance,
    lines: number,
    signal: AbortSignal,
  ): Promise<InstanceLogs> {
    const streams = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    try {
      await this.docker(
        ['container', 'logs', '--timestamps', '--tail', String(lines), selected.id],
        signal,
        {
          timeout: 5000,
          maxBuffer: 256 * 1024,
          output: (chunk, stream) => streams[stream].push(chunk),
        },
      );
    } catch (error) {
      signal.throwIfAborted();
      const state =
        error instanceof ManagedChildFailure && error.failureKind === 'output-limit'
          ? 'output-limit'
          : 'unavailable';
      return { instance: selected.instance, state, events: [], suppressed: 0 };
    }
    return {
      instance: selected.instance,
      state: 'available',
      ...safeLogSnapshot(selected.service, streams, lines),
    };
  }

  async logs(service: ServiceName, lines: number, signal: AbortSignal) {
    const all = await this.scan(signal, service);
    const selected = all.slice(0, 8);
    const items: InstanceLogs[] = [];
    for (let index = 0; index < selected.length; index += 4) {
      items.push(
        ...(await Promise.all(
          selected.slice(index, index + 4).map((row) => this.instanceLogs(row, lines, signal)),
        )),
      );
    }
    const active = all.length ? await this.scan(signal, service) : [];
    const instances = items.map((item, index): InstanceLogs =>
      active.some((row) => row.id === selected[index].id && row.instance === item.instance)
        ? item
        : { instance: item.instance, state: 'changed', events: [], suppressed: 0 },
    );
    return { service, lines, omittedInstances: all.length - selected.length, instances };
  }
}
