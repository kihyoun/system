function dockerOperation(command: string[]): string | undefined {
  const [program, socket, verb, action] = command;

  if (program !== 'docker' || socket !== '--host=unix:///var/run/docker.sock') {
    return;
  }

  if (verb === 'image' && ['load', 'inspect', 'ls', 'tag'].includes(action)) {
    return 'image-' + action;
  }

  if (verb === 'container' && action === 'ls') {
    return 'container-ls';
  }

  if (verb === 'inspect' || verb === 'update') {
    return 'container-' + verb;
  }

  if (verb === 'stop') {
    return 'container-stop';
  }

  if (
    verb === 'compose' &&
    action === '--compatibility' &&
    command[4] === '-p' &&
    command[5] === 'system' &&
    command[6] === '-f' &&
    command[8] === 'up'
  ) {
    return 'compose-up';
  }
}

/** Keep private arguments and child output out of the recoverable failure record. */
export class ControllerCommandFailure extends Error {
  readonly operation?: string;

  constructor(
    command: string[],
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly outputLimit: boolean,
  ) {
    super('controller-command-failed');
    this.operation = dockerOperation(command);
  }
}
