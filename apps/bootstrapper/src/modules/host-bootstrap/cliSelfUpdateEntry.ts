import { NestFactory } from '@nestjs/core';
import { CliSelfUpdateService } from './cliSelfUpdate.service';
import { HostBootstrapModule } from './hostBootstrap.module';

const usage =
  'Usage: system-bootstrapper self-update install vMAJOR.MINOR.PATCH | status | rollback | recover';

export async function selfUpdateMain(args: string[]) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    process.stdout.write(usage + '\n');
    return;
  }

  const [action, tag] = args;

  if (
    (action === 'install' && args.length !== 2) ||
    (action !== 'install' &&
      (args.length !== 1 || !['status', 'rollback', 'recover'].includes(action)))
  ) {
    process.stderr.write(usage + '\n');
    process.exitCode = 2;
    return;
  }

  const cancellation = new AbortController();
  const cancel = () => cancellation.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) {
    process.on(signal, cancel);
  }
  let app: Awaited<ReturnType<typeof NestFactory.createApplicationContext>> | undefined;
  try {
    app = await NestFactory.createApplicationContext(HostBootstrapModule, {
      logger: false,
      abortOnError: false,
    });
    const result = await app
      .get(CliSelfUpdateService)
      .execute(action as 'install' | 'status' | 'rollback' | 'recover', tag, cancellation.signal);
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    try {
      await app?.close();
    } finally {
      for (const signal of signals) {
        process.off(signal, cancel);
      }
    }
  }
}
