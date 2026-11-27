import { ManagedChildProcess, type ManagedChildOperation } from '../../common/runtime/managedChild';
export interface HostAttachedProcess {
  run(
    binary: string,
    args: readonly string[],
    environment: NodeJS.ProcessEnv,
    diagnosticsOnStderr?: boolean,
  ): Promise<void>;
}
/** Interactive Docker attachment: storage's durable lease owns the operation budget. */
export class NativeHostAttachedProcess implements HostAttachedProcess {
  private readonly child = new ManagedChildProcess();

  constructor(private readonly cancellationGraceMs = 10000) {
    if (
      !Number.isSafeInteger(cancellationGraceMs) ||
      cancellationGraceMs < 1 ||
      cancellationGraceMs > 2147483647
    ) {
      throw Error('invalid-cancellation-grace');
    }
  }

  async run(
    binary: string,
    args: readonly string[],
    environment: NodeJS.ProcessEnv,
    diagnosticsOnStderr = false,
  ): Promise<void> {
    let attachment: ManagedChildOperation | undefined;
    const terminate = () => attachment?.cancel('SIGTERM'),
      interrupt = () => attachment?.cancel('SIGINT'),
      hangup = () => attachment?.cancel('SIGHUP');
    process.on('SIGTERM', terminate);
    process.on('SIGINT', interrupt);
    process.on('SIGHUP', hangup);
    try {
      attachment = this.child.start(binary, args, {
        cwd: process.cwd(),
        env: environment,
        inherit: true,
        inheritStdin: true,
        stdoutToStderr: diagnosticsOnStderr,
        timeout: null,
        termination: { graceMs: this.cancellationGraceMs },
      });
      await attachment.result;
    } catch {
      // Local attachment settlement does not establish the state of the
      // daemon-owned helper or its durable storage lease.
      throw Error('host-storage-launch-outcome-uncertain');
    } finally {
      process.off('SIGTERM', terminate);
      process.off('SIGINT', interrupt);
      process.off('SIGHUP', hangup);
    }
  }
}
