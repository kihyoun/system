export const serviceNames = ['controller', 'wizard', 'web', 'sync', 'gitlab', 'runners'] as const;
export type ServiceName = (typeof serviceNames)[number];

const coreServices = {
  bootstrapper: 'controller',
  wizard: 'wizard',
  web: 'web',
  sync: 'sync',
  gitlab: 'gitlab',
} as const;
export function ownedServiceNamePattern(service?: ServiceName): string {
  const runner = '([a-z0-9][a-z0-9_-]{0,62}_)?runner_docker_[1-9][0-9]?';
  const core = Object.entries(coreServices)
    .filter(([, name]) => service === undefined || name === service)
    .map(([name]) => name)
    .join('|');
  const platform = 'system[-_](' + core + ')[-_]1';
  const pattern =
    service === 'runners' ? runner : service === undefined ? platform + '|' + runner : platform;
  return '^/?(' + pattern + ')$';
}

export const states = [
  'created',
  'running',
  'paused',
  'restarting',
  'removing',
  'exited',
  'dead',
] as const;
type ContainerState = (typeof states)[number];
export const healthStates = ['starting', 'healthy', 'unhealthy'] as const;
type Health = (typeof healthStates)[number];
export interface ServiceInstance {
  service: ServiceName;
  instance: string;
  state: ContainerState;
  health: Health | null;
  restartCount: number;
  exitCode: number | null;
  outOfMemory: boolean;
}
export interface OwnedInstance extends ServiceInstance {
  id: string;
}

export const containerId = /^[a-f0-9]{64}$/;
const integer = (value: unknown): value is number => Number.isSafeInteger(value);
const enumValue = <T extends string>(choices: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && choices.some((choice) => choice === value);

function runnerInstance(row: Record<string, unknown>, name: string): string | undefined {
  const match = /^(runner|[a-z0-9][a-z0-9_-]{0,62}_runner)_docker_([1-9][0-9]?)$/.exec(name);

  if (!match || match[1] !== row.project || row.dockerBind !== true) {
    return;
  }

  const [, pool, index] = match;
  const modern = row.composeService === 'docker_' + index && row.number === '1';
  const legacy = row.composeService === 'docker' && row.number === index;

  if (
    (!modern && !legacy) ||
    (modern &&
      (typeof row.runnerConfig !== 'string' ||
        !row.runnerConfig.endsWith('/runners/' + pool + '/' + index + '/config')))
  ) {
    return;
  }

  return pool + '/' + index;
}

export function ownedInstance(value: unknown, listed: Set<string>): OwnedInstance | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return;
  }

  const row = value as Record<string, unknown>;

  if (
    typeof row.id !== 'string' ||
    !listed.has(row.id) ||
    typeof row.name !== 'string' ||
    !row.name.startsWith('/') ||
    (row.oneOff !== '' && row.oneOff !== 'False' && row.oneOff !== 'false') ||
    !enumValue(states, row.state) ||
    (row.health !== null && !enumValue(healthStates, row.health)) ||
    !integer(row.restarts) ||
    row.restarts < 0 ||
    !integer(row.exitCode) ||
    typeof row.outOfMemory !== 'boolean'
  ) {
    return;
  }

  const name = row.name.slice(1);
  const match = /^system([_-])(bootstrapper|wizard|web|sync|gitlab)\1[1]$/.exec(name);
  const core = match?.[2] as keyof typeof coreServices | undefined;
  const runner = runnerInstance(row, name);
  let service: ServiceName, instance: string;

  if (core && row.project === 'system' && row.composeService === core && row.number === '1') {
    service = coreServices[core];
    instance = service;
  } else if (runner) {
    service = 'runners';
    instance = runner;
  } else {
    return;
  }

  return {
    id: row.id,
    service,
    instance,
    state: row.state,
    health: row.health,
    restartCount: row.restarts,
    exitCode: row.state === 'dead' || row.state === 'exited' ? row.exitCode : null,
    outOfMemory: row.outOfMemory,
  };
}
