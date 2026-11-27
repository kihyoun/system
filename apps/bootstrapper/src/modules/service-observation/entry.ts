import { NestFactory } from '@nestjs/core';
import { ProcessFailure } from '../../common/runtime/process';
import { serviceNames, type ServiceName } from './serviceIdentity';
import { ServiceObservationModule } from './serviceObservation.module';
import { ServiceObservationService } from './serviceObservation.service';

const choices = serviceNames.join('|');
const usage = {
  status: 'Usage: system-bootstrapper status [' + choices + '] [--json]',
  logs: 'Usage: system-bootstrapper logs <' + choices + '> [--lines 1..200] [--json]',
};

function options(command: 'status' | 'logs', args: string[]) {
  const flags = new Set<string>();
  let service: ServiceName | undefined;
  let lines = 60;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const selected = serviceNames.find((name) => name === arg);

    if (selected && !service) {
      service = selected;
    } else if (arg === '--json' && !flags.has(arg)) {
      flags.add(arg);
    } else if (
      command === 'logs' &&
      arg === '--lines' &&
      !flags.has(arg) &&
      /^(?:[1-9][0-9]?|1[0-9]{2}|200)$/.test(args[index + 1] ?? '')
    ) {
      flags.add(arg);
      lines = Number(args[++index]);
    } else {
      return;
    }
  }

  if (command === 'logs' && !service) {
    return;
  }

  return { service, lines, json: flags.has('--json') };
}

function statusText(result: Awaited<ReturnType<ServiceObservationService['status']>>): string {
  return result.services
    .flatMap((group) =>
      group.instances.length
        ? group.instances.map((row) =>
            [
              row.service === row.instance ? row.service : row.service + ' ' + row.instance,
              row.state,
              row.health ?? 'no health check',
              'restarts ' + row.restartCount,
              ...(row.exitCode === null ? [] : ['exit ' + row.exitCode]),
              ...(row.outOfMemory ? ['out of memory'] : []),
            ].join('  '),
          )
        : [group.service + '  absent'],
    )
    .join('\n');
}

function logsText(result: Awaited<ReturnType<ServiceObservationService['logs']>>): string {
  const lines = result.instances.flatMap((item) => [
    item.instance + '  ' + item.state,
    ...item.events.map((event) => event.time + '  ' + event.severity + '  ' + event.message),
    ...(item.state === 'available' ? ['Suppressed lines ' + item.suppressed] : []),
  ]);

  if (result.instances.length === 0) {
    lines.push(result.service + '  absent');
  }

  if (result.omittedInstances) {
    lines.push('Additional instances omitted ' + result.omittedInstances);
  }

  return lines.join('\n');
}

export async function main(command: 'status' | 'logs', args: string[]): Promise<void> {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    process.stdout.write(usage[command] + '\n');
    return;
  }

  const selected = options(command, args);

  if (!selected) {
    process.stderr.write(usage[command] + '\n');
    process.exitCode = 2;
    return;
  }

  const cancellation = new AbortController();
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
  const watched = Object.keys(signals) as (keyof typeof signals)[];
  const cancel = (signal: keyof typeof signals) => {
    cancellation.abort();
    process.exitCode = signals[signal];
  };
  for (const signal of watched) {
    process.on(signal, cancel);
  }
  let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>> | undefined;
  try {
    app = await NestFactory.createApplicationContext(ServiceObservationModule, {
      logger: false,
      abortOnError: false,
    });
    const observer = app.get(ServiceObservationService);
    const { service, lines, json } = selected;
    const { signal } = cancellation;

    if (command === 'logs' && service) {
      const result = await observer.logs(service, lines, signal);
      signal.throwIfAborted();
      process.stdout.write((json ? JSON.stringify(result) : logsText(result)) + '\n');

      if (result.instances.some((item) => item.state !== 'available')) {
        process.exitCode = 1;
      }
    } else {
      const result = await observer.status(service, signal);
      signal.throwIfAborted();
      process.stdout.write((json ? JSON.stringify(result) : statusText(result)) + '\n');
    }
  } catch (error) {
    if (cancellation.signal.aborted) {
      process.stderr.write('Service observation cancelled.\n');
      return;
    }

    const hint =
      error instanceof ProcessFailure
        ? 'Could not inspect the local Docker daemon. Run on the platform host with Docker access.'
        : 'The local Docker service inventory could not be read safely.';
    process.stderr.write(hint + '\n');
    process.exitCode = 1;
  } finally {
    try {
      await app?.close();
    } finally {
      for (const signal of watched) {
        process.off(signal, cancel);
      }
    }
  }
}
