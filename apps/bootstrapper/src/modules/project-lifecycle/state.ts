import crypto from 'node:crypto';
import {
  DeploymentRequest,
  DeploymentRecord,
  DeploymentSlot,
  EnvironmentSetting,
  MergeRequestJobOrder,
} from './types';
export const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
export function isMergeRequestBeta(
  request: DeploymentRequest,
): request is DeploymentRequest & MergeRequestJobOrder {
  return request.kind === 'beta' && request.delivery === 'system' && request.mrIid > 0;
}

export function validMergeRequestJobOrder(value: unknown): value is MergeRequestJobOrder {
  return (
    !!value &&
    typeof value === 'object' &&
    'startedAt' in value &&
    typeof value.startedAt === 'number' &&
    Number.isSafeInteger(value.startedAt) &&
    value.startedAt > 0 &&
    'jobId' in value &&
    typeof value.jobId === 'number' &&
    Number.isSafeInteger(value.jobId) &&
    value.jobId > 0
  );
}

export function validRequest(request: unknown): DeploymentRequest {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Invalid environment job identity.');
  }

  const value = request as Record<string, unknown>;

  if (value.delivery === 'system' && value.kind === 'review' && value.action !== 'stop') {
    throw new Error('System Review deployment is retired; only owned legacy stop is supported.');
  }

  if (
    typeof value.action !== 'string' ||
    typeof value.kind !== 'string' ||
    typeof value.sourceCommit !== 'string' ||
    typeof value.operation !== 'string' ||
    !['deploy', 'stop'].includes(String(value.action)) ||
    !['review', 'beta'].includes(String(value.kind)) ||
    !['projectId', 'pipelineId', 'jobId'].every(
      (key) => Number.isSafeInteger(value[key]) && typeof value[key] === 'number' && value[key] > 0,
    ) ||
    !/^[a-f0-9]{40}$/.test(String(value.sourceCommit || '')) ||
    !/^[a-f0-9]{48}$/.test(String(value.operation || '')) ||
    typeof value.mrIid !== 'number' ||
    !Number.isSafeInteger(value.mrIid) ||
    value.mrIid < 0 ||
    (value.kind === 'review' && value.mrIid === 0) ||
    (value.kind === 'beta' &&
      value.mrIid > 0 &&
      (value.delivery !== 'system' ||
        typeof value.startedAt !== 'number' ||
        !Number.isSafeInteger(value.startedAt) ||
        value.startedAt <= 0))
  ) {
    throw new Error('Invalid environment job identity.');
  }

  return request as DeploymentRequest;
}
export function record(
  request: DeploymentRequest,
  host: string,
  imageRef: string,
): DeploymentRecord {
  validRequest(request);

  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host) || !/^.+@sha256:[a-f0-9]{64}$/.test(imageRef)) {
    throw new Error('Invalid environment artifact or host.');
  }

  const identity =
    'p' +
    request.projectId +
    (request.kind === 'review' ? '-mr' + request.mrIid : '-beta') +
    (isMergeRequestBeta(request) ? '-mr' + request.mrIid : '');
  const generation = 'p' + request.pipelineId + '-j' + request.jobId;
  return {
    ...request,
    host,
    imageRef,
    generation,
    state: 'pending',
    containerName: 'wizard-env-' + identity + '-' + generation,
    networkName: 'wizard-env-' + identity,
    environment:
      request.kind === 'review' ? 'review/' + request.projectId + '/mr-' + request.mrIid : 'beta',
  };
}
export function sameCandidate(
  a: DeploymentRequest | null | undefined,
  b: DeploymentRequest | null | undefined,
) {
  return (
    !!a &&
    !!b &&
    a.projectId === b.projectId &&
    a.pipelineId === b.pipelineId &&
    a.sourceCommit === b.sourceCommit &&
    a.mrIid === b.mrIid &&
    a.operation === b.operation
  );
}

export function sameGeneration(
  a: DeploymentRecord | null | undefined,
  b: DeploymentRecord | null | undefined,
) {
  return sameCandidate(a, b) && a?.jobId === b?.jobId;
}

function earlierJob(a: MergeRequestJobOrder, b: MergeRequestJobOrder) {
  return a.startedAt < b.startedAt || (a.startedAt === b.startedAt && a.jobId < b.jobId);
}

export function before(a: DeploymentRequest, b: DeploymentRequest) {
  if (isMergeRequestBeta(a) && isMergeRequestBeta(b)) {
    if (!validMergeRequestJobOrder(a) || !validMergeRequestJobOrder(b)) {
      throw new Error('Merge request job order is unavailable.');
    }

    return earlierJob(a, b);
  }

  return a.pipelineId < b.pipelineId || (a.pipelineId === b.pipelineId && a.jobId < b.jobId);
}

function checkDeployOrder(slot: DeploymentSlot, request: DeploymentRequest) {
  if (isMergeRequestBeta(request)) {
    const last = slot.lastMergeRequestJob;

    if (last && (!validMergeRequestJobOrder(last) || earlierJob(request, last))) {
      throw new Error('Stale deployment cannot replace or revive a newer Beta generation.');
    }

    return;
  }

  if (
    (slot.lastPipelineId || 0) > request.pipelineId ||
    (slot.stoppedThroughPipelineId || 0) >= request.pipelineId
  ) {
    throw new Error('Stale deployment cannot replace or revive a newer generation.');
  }
}

function rememberMergeRequestJob(slot: DeploymentSlot, request: DeploymentRequest) {
  const last = slot.lastMergeRequestJob;

  if (last !== undefined && !validMergeRequestJobOrder(last)) {
    throw new Error('Invalid retained merge request job order.');
  }

  if (isMergeRequestBeta(request) && (!last || earlierJob(last, request))) {
    return { ...slot, lastMergeRequestJob: { startedAt: request.startedAt, jobId: request.jobId } };
  }

  return slot;
}

function distinctLease(existing: DeploymentRequest, request: DeploymentRequest) {
  return (
    existing.projectId !== request.projectId ||
    existing.operation !== request.operation ||
    (existing.mrIid !== request.mrIid &&
      !(isMergeRequestBeta(existing) && isMergeRequestBeta(request)))
  );
}

export function deployPlan(
  slot: DeploymentSlot = {},
  next: DeploymentRecord,
): { noop: boolean; slot: DeploymentSlot } {
  validRequest(next);

  if ([slot.active, slot.pending].some((value) => value && value.projectId !== next.projectId)) {
    throw new Error('Environment host belongs to another project.');
  }

  if ([slot.active, slot.pending].some((value) => value && distinctLease(value, next))) {
    throw new Error('Environment host is leased by another candidate. Stop that deployment first.');
  }

  checkDeployOrder(slot, next);

  if (slot.active && before(next, slot.active)) {
    throw new Error('Stale deployment job.');
  }

  if (slot.pending && !sameGeneration(slot.pending, next)) {
    throw new Error('Pending deployment requires reconciliation.');
  }

  if (slot.active && sameCandidate(slot.active, next) && slot.active.imageRef === next.imageRef) {
    return { noop: true, slot: rememberMergeRequestJob(slot, next) };
  }

  return {
    noop: false,
    slot: {
      ...rememberMergeRequestJob(slot, next),
      pending: next,
      ...(!isMergeRequestBeta(next) && {
        lastPipelineId: Math.max(slot.lastPipelineId || 0, next.pipelineId),
      }),
    },
  };
}
type StopPlan =
  | { noop: true; slot: DeploymentSlot }
  | {
      noop: false;
      active: DeploymentRecord;
      slot: DeploymentSlot & { tombstone: DeploymentRecord };
    };
export function stopPlan(slot: DeploymentSlot = {}, request: DeploymentRequest): StopPlan {
  validRequest(request);

  if (slot.pending) {
    throw new Error('Pending deployment requires reconciliation before stop.');
  }

  if (!slot.active) {
    const stopped = slot.tombstone;

    if (stopped && !sameCandidate(stopped, request)) {
      throw new Error('Stale stop cannot clean another tombstone.');
    }

    return { noop: true, slot };
  }

  const active = slot.active;

  if (!sameCandidate(active, request) || (isMergeRequestBeta(request) && before(request, active))) {
    throw new Error('Stale stop cannot remove another generation.');
  }

  return {
    noop: false,
    active,
    slot: {
      ...rememberMergeRequestJob(slot, request),
      active: null,
      tombstone: { ...active, state: 'stopped' },
      ...(!isMergeRequestBeta(request) && {
        stoppedThroughPipelineId: Math.max(slot.stoppedThroughPipelineId || 0, active.pipelineId),
      }),
    },
  };
}
export function recoveryAllowed(slot: DeploymentSlot, request: DeploymentRequest) {
  validRequest(request);
  for (const value of [slot.active, slot.pending]) {
    if (!value) {
      continue;
    }

    if (distinctLease(value, request)) {
      throw new Error('Environment lease belongs to another job or merge request.');
    }

    if (
      before(request, value) ||
      (request.pipelineId === value.pipelineId && request.sourceCommit !== value.sourceCommit)
    ) {
      throw new Error('Stale job cannot reconcile a newer generation.');
    }

    if (value === slot.pending && isMergeRequestBeta(request) && value.mrIid !== request.mrIid) {
      throw new Error('Pending Beta deployment requires reconciliation.');
    }
  }

  checkDeployOrder(slot, request);
}
export function marker(value: DeploymentRecord) {
  return (
    '# system-wizard-environments:' +
    value.operation +
    ':' +
    value.kind +
    ':' +
    value.generation +
    (value.state === 'stopped' ? ':stopped' : '')
  );
}
export function route(value: DeploymentRecord, setting: EnvironmentSetting, address?: string) {
  if (value.state === 'stopped') {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(setting.host || '') || value.host !== setting.host) {
      throw new Error('Invalid stopped candidate route.');
    }

    return `${marker(value)}
server {
    listen 80;
    server_name ${setting.host};
    location ^~ /.well-known/acme-challenge/ { root /ssl/acme-http01; default_type text/plain; }
    location / { return 410; }
}
server {
    listen 443 ssl;
    server_name ${setting.host};
    ssl_reject_handshake on;
}
`;
  }

  if (
    !address ||
    !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address) ||
    address.split('.').some((n) => +n > 255) ||
    !/^[a-z0-9][a-z0-9.-]*$/.test(setting.host || '') ||
    value.host !== setting.host ||
    ![setting.ssl, setting.sslKey].every(
      (p) => /^\/ssl\/[A-Za-z0-9_./-]+$/.test(p || '') && !p.includes('..'),
    )
  ) {
    throw new Error('Invalid candidate route.');
  }

  return `${marker(value)}
server {
    listen 80;
    server_name ${setting.host};
    location ^~ /.well-known/acme-challenge/ { root /ssl/acme-http01; default_type text/plain; }
    location / { return 301 https://$host$request_uri; }
}
server {
    listen 443 ssl;
    server_name ${setting.host};
    ssl_certificate ${setting.ssl};
    ssl_certificate_key ${setting.sslKey};
    server_tokens off;
    location / {
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_pass http://${address}:80;
    }
}
`;
}
export function labels(value: DeploymentRecord) {
  return {
    'system.wizard.environments.operation': value.operation,
    'system.wizard.environments.project': String(value.projectId),
    'system.wizard.environments.kind': value.kind,
    'system.wizard.environments.mr': String(value.mrIid),
    'system.wizard.environments.generation': value.generation,
  };
}
