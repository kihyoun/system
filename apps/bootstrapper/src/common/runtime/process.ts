import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';

// Only source-owned verbs can appear in diagnostics. Operands, options and
// plugin names may contain private paths, URLs or credentials.
const commands: Record<string, string[]> = {
  docker: [
    'container inspect',
    'container ls',
    'container rm',
    'image inspect',
    'image ls',
    'image rm',
    'volume inspect',
    'volume ls',
    'volume create',
    'volume rm',
    'network inspect',
    'network rm',
    'buildx build',
    'buildx inspect',
    'compose up',
    'compose stop',
    'build',
    'create',
    'exec',
    'inspect',
    'login',
    'pull',
    'push',
    'run',
    'start',
    'stop',
    'tag',
    'wait',
  ],
  git: ['cat-file', 'checkout', 'clone', 'fetch', 'ls-tree', 'merge-base', 'rev-parse', 'status'],
  rsync: [],
  tar: [],
  findmnt: [],
  mountpoint: [],
  node: [],
  npm: ['ci', 'install', 'pack'],
  ssh: [],
  scp: [],
  systemctl: ['start', 'stop', 'reload', 'restart', 'is-active'],
};

export function processOperation(binary: string, args: readonly string[]): string {
  const name = basename(binary);

  if (!Object.hasOwn(commands, name)) {
    return 'native-process';
  }

  const verb = commands[name].find((command) =>
    command.split(' ').every((word, index) => args[index] === word),
  );
  return verb ? name + ' ' + verb : name;
}

export interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string | Buffer;
  timeout?: number;
  maxBuffer?: number;
  /** Exact source-owned output lines mapped to safe codes; never retains child output. */
  controlledFailureCodes?: Readonly<Record<string, string>>;
}
export interface ProcessResult {
  stdout: string;
  stderr: string;
  /** A successful run always has status zero. All other outcomes throw. */
  status: 0;
}
export interface ProcessRunner {
  run(binary: string, args: readonly string[], options?: ProcessOptions): ProcessResult;
}
export class ProcessFailure extends Error {
  readonly code = 'external-command-failed';
  constructor(
    readonly binary: string,
    readonly status: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly uncertain: boolean,
    readonly controlledCode?: string,
    readonly operation = processOperation(binary, []),
  ) {
    // Deliberately omit argv, environment and command output: these may contain secrets.
    super('external-command-failed');
    this.name = 'ProcessFailure';
  }

  diagnostic() {
    return {
      operation: this.operation,
      reason: this.uncertain ? 'outcome-unconfirmed' : 'nonzero-exit',
      status: this.status,
      signal: this.signal,
      uncertain: this.uncertain,
      code: this.controlledCode,
    };
  }
}
/** Return one unambiguous opted-in code from exact complete output lines. */
export function selectControlledFailureCode(
  stdout: string,
  stderr: string,
  codes?: Readonly<Record<string, string>>,
): string | undefined {
  if (!codes) {
    return;
  }

  const lines = new Set((stdout + '\n' + stderr).split(/\r?\n/));
  const matched = new Set(
    Object.entries(codes)
      .filter(
        ([line, code]) =>
          line.length > 0 &&
          line.length <= 256 &&
          typeof code === 'string' &&
          /^[a-z][a-z0-9-]{0,63}$/.test(code) &&
          lines.has(line),
      )
      .map(([, code]) => code),
  );
  return matched.size === 1 ? [...matched][0] : undefined;
}
export class NativeProcessRunner implements ProcessRunner {
  run(binary: string, args: readonly string[], options: ProcessOptions = {}): ProcessResult {
    const result = spawnSync(binary, [...args], {
      encoding: 'utf8',
      timeout: options.timeout ?? 180000,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
      cwd: options.cwd,
      env: options.env ?? process.env,
      input: options.input,
      shell: false,
    });

    if (result.error || result.status !== 0 || result.signal !== null) {
      let controlledCode: string | undefined;

      if (
        options.controlledFailureCodes &&
        !result.error &&
        result.signal === null &&
        result.status !== null &&
        result.status > 0
      ) {
        controlledCode = selectControlledFailureCode(
          result.stdout,
          result.stderr,
          options.controlledFailureCodes,
        );
      }

      throw new ProcessFailure(
        binary,
        result.status,
        result.signal,
        !!result.error || result.status === null || result.signal !== null,
        controlledCode,
        processOperation(binary, args),
      );
    }

    return { stdout: result.stdout, stderr: result.stderr, status: 0 };
  }
}
export const nativeProcess = new NativeProcessRunner();
