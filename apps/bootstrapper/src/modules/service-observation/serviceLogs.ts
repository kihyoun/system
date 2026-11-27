import { stripVTControlCharacters } from 'node:util';
import type { ServiceName } from './serviceIdentity';

type Severity = 'debug' | 'info' | 'warning' | 'error';
export interface ServiceLogEvent {
  time: string;
  severity: Severity;
  message: string;
}
type Stream = 'stdout' | 'stderr';

const exactControllerMessages = new Set([
  'Sync authentication is configured.',
  'GitLab database already exists; initial root password was not changed.',
  'GitLab initial user: root (initial password is not a password reset).',
  'Restarting System...',
  'The public Controller version is unavailable.',
]);

function severityOf(level: string | undefined, stream: Stream): Severity {
  switch (level?.toLowerCase()) {
    case 'emerg':
    case 'alert':
    case 'crit':
    case 'critical':
    case 'err':
    case 'error':
    case 'fatal':
    case 'panic':
      return 'error';
    case 'warn':
    case 'warning':
      return 'warning';
    case 'debug':
    case 'trace':
      return 'debug';
    case 'info':
    case 'notice':
      return 'info';
    default:
      return stream === 'stderr' ? 'error' : 'info';
  }
}

function event(service: ServiceName, text: string): string | undefined {
  if (service === 'controller') {
    if (exactControllerMessages.has(text)) {
      return text;
    }

    if (/^server listening on https?:\/\/\S+$/.test(text)) {
      return 'Sync listener is ready.';
    }

    if (
      /^System Wizard (project|registration):|^System Wizard registration failed[;:]/.test(text)
    ) {
      return text.includes(' failed')
        ? 'System Wizard registration failed.'
        : 'System Wizard registration activity.';
    }

    if (/^Runner setup failed\.|^GitLab did not become ready/.test(text)) {
      return 'GitLab runner setup or readiness failed.';
    }

    const runner = /^Runner [a-zA-Z0-9_-]+ (registered|verified)\.$/.exec(text);

    if (runner) {
      return runner[1] === 'registered' ? 'Runner registered.' : 'Runner registration verified.';
    }

    if (/^Startup paused for an unfinished operation;/.test(text)) {
      return 'Startup is paused by an unfinished operation.';
    }
  }

  if (/\b(no space left on device|disk quota exceeded)\b/i.test(text)) {
    return 'An operation ran out of disk space or exceeded its disk quota.';
  }

  if (/\b(address already in use|port is already allocated)\b/i.test(text)) {
    return 'A listen address or port is already in use.';
  }

  if (/\b(permission denied|operation not permitted)\b/i.test(text)) {
    return 'An operation was refused by host or filesystem permissions.';
  }

  if (
    /\b(certificate has expired|certificate verify failed|certificate signed by unknown authority)\b/i.test(
      text,
    )
  ) {
    return 'Certificate verification failed.';
  }

  if (service === 'web' || service === 'sync' || service === 'wizard') {
    if (/\b(start worker processes|start worker process [0-9]+)\b/.test(text)) {
      return 'NGINX started a worker.';
    }

    if (/\b(connect\(\) failed|upstream timed out|no live upstreams)\b/.test(text)) {
      return 'NGINX could not reach an upstream service.';
    }

    if (/\[(?:emerg|alert|crit)\]/.test(text)) {
      return 'NGINX reported a critical startup or configuration error.';
    }

    const response = /" (5[0-9]{2}|[1-4][0-9]{2}) (?:[0-9]+|-) /.exec(text);

    if (response) {
      return 'NGINX returned HTTP ' + response[1] + '.';
    }
  }

  if (service === 'gitlab' && /\bGitLab Reconfigured!/.test(text)) {
    return 'GitLab reconfiguration completed.';
  }

  if (service === 'runners') {
    if (
      /checking for jobs.*(?:forbidden|unauthorized|403 Forbidden|401 Unauthorized)/i.test(text)
    ) {
      return 'The runner could not authenticate to check for jobs.';
    }

    if (/checking for jobs.*fail/i.test(text)) {
      return 'The runner failed to check for jobs.';
    }

    if (/\b(Configuration loaded|Starting multi-runner)\b/i.test(text)) {
      return 'The runner manager started or loaded its configuration.';
    }
  }

  if (/\b(connection refused|connection reset|i\/o timeout|connection timed out)\b/i.test(text)) {
    return 'A service connection failed or timed out.';
  }
}

function logEvent(service: ServiceName, row: string, stream: Stream): ServiceLogEvent | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?Z (.*)$/.exec(row);
  const second = match ? new Date(match[1] + '.000Z') : undefined;

  if (
    !match ||
    !second ||
    !Number.isFinite(second.valueOf()) ||
    second.toISOString().slice(0, 19) !== match[1]
  ) {
    return;
  }

  let text = stripVTControlCharacters(match[3]);
  let level = /\[([a-z]+)\]|(?:^|\s)level="?([a-z]+)"?/i.exec(text)?.slice(1).find(Boolean);

  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text) as {
        level?: unknown;
        severity?: unknown;
        msg?: unknown;
        message?: unknown;
      } | null;
      const kind = data?.level ?? data?.severity;
      const message = data?.msg ?? data?.message;
      level = typeof kind === 'string' ? kind : undefined;
      text = typeof message === 'string' ? message : '';
    } catch {
      return;
    }
  }

  const message = event(service, text);

  if (message) {
    const status = /^NGINX returned HTTP ([45])/.exec(message)?.[1];
    return {
      time: match[1] + (match[2] ?? '') + 'Z',
      severity: status === '5' ? 'error' : status === '4' ? 'warning' : severityOf(level, stream),
      message,
    };
  }
}

export function safeLogSnapshot(
  service: ServiceName,
  streams: Record<Stream, Buffer[]>,
  limit: number,
): { events: ServiceLogEvent[]; suppressed: number } {
  let count = 0;
  const available: ServiceLogEvent[] = [];
  for (const stream of ['stdout', 'stderr'] as const) {
    for (const line of Buffer.concat(streams[stream])
      .toString('utf8')
      .split(/\r?\n/)
      .filter(Boolean)) {
      count++;
      const entry = logEvent(service, line, stream);

      if (entry) {
        available.push(entry);
      }
    }
  }
  const sortKey = (value: ServiceLogEvent) =>
    value.time.slice(0, 19) +
    (value.time[19] === '.' ? value.time.slice(20, -1) : '').padEnd(9, '0');
  const recent = available
    .sort((left, right) => sortKey(left).localeCompare(sortKey(right)))
    .slice(-limit);
  return {
    events: recent,
    suppressed: count - recent.length,
  };
}
