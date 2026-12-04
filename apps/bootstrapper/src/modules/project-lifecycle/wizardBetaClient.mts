import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const responseLimit = 4096;

function httpsOrigin(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 255 || !/^https:\/\/[a-z\d.-]+\/?$/.test(value)) {
    throw new Error('Configure an exact HTTPS origin for Wizard Beta.');
  }

  const url = new URL(value);

  if (!url.hostname.includes('.') || url.hostname.includes('..') || url.hostname.endsWith('.')) {
    throw new Error('Configure an exact HTTPS origin for Wizard Beta.');
  }

  return url;
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();

  if (!reader) {
    throw new Error('Wizard Beta returned no result.');
  }

  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }

      length += value.byteLength;

      if (length > responseLimit) {
        throw new Error('Wizard Beta returned an oversized result.');
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function requestWizardBeta(action: string, env: NodeJS.ProcessEnv, request = fetch) {
  const token = env.CI_JOB_TOKEN;
  const mrIid = Number(env.CI_MERGE_REQUEST_IID);
  const sourceCommit = env.CI_COMMIT_SHA;

  if (
    !['deploy', 'stop'].includes(action) ||
    env.CI_PIPELINE_SOURCE !== 'merge_request_event' ||
    env.CI_MERGE_REQUEST_EVENT_TYPE !== 'detached' ||
    !Number.isSafeInteger(mrIid) ||
    mrIid <= 0 ||
    !/^[a-f0-9]{40}$/.test(sourceCommit || '') ||
    !token ||
    !/^[A-Za-z0-9._-]{8,4096}$/.test(token)
  ) {
    throw new Error('Wizard Beta requires the current detached MR job identity.');
  }

  const base = httpsOrigin(env.SYSTEM_BETA_SYNC_URL);
  const endpoint = new URL('/projects/wizard/beta-jobs/' + action, base);
  const signal = AbortSignal.timeout(660000);
  const settings: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'JOB-TOKEN': token,
    },
    body: '{}',
    redirect: 'error',
    signal,
  };
  let response = await request(endpoint, settings);
  let result: unknown;
  for (;;) {
    if (response.status !== 200 && response.status !== 202) {
      await response.body?.cancel();
      throw new Error(`Wizard Beta rejected the request (HTTP ${response.status}).`);
    }

    result = await responseJson(response);

    if (response.status === 200) {
      break;
    }

    if (
      !result ||
      typeof result !== 'object' ||
      !('state' in result) ||
      result.state !== 'running'
    ) {
      throw new Error('Wizard Beta returned an invalid operation status.');
    }

    await delay(3000, undefined, { signal });
    response = await request(endpoint, {
      redirect: 'error',
      headers: { 'JOB-TOKEN': token },
      signal,
    });
  }

  if (
    !result ||
    typeof result !== 'object' ||
    !('url' in result) ||
    !('mrIid' in result) ||
    !('sourceCommit' in result) ||
    result.mrIid !== mrIid ||
    result.sourceCommit !== sourceCommit
  ) {
    throw new Error('Wizard Beta result differs from the current MR candidate.');
  }

  return { url: httpsOrigin(result.url).origin, mrIid, sourceCommit };
}

async function main() {
  const action = process.argv[2] || '';
  const result = await requestWizardBeta(action, process.env);
  const directory = path.resolve('test-results/system-beta');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, 'environment.env'),
    'SYSTEM_BETA_URL=' + result.url + '\n',
  );
  console.log(
    `Wizard Beta ${action} for MR !${result.mrIid} at ${result.sourceCommit}: ${result.url}`,
  );
}

if (import.meta.main) {
  main().catch(() => {
    process.stderr.write(
      'Wizard Beta request failed. Check the configured Sync origin and the controller job result.\n',
    );
    process.exitCode = 1;
  });
}
