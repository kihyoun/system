import { createHash } from 'node:crypto';

/** Bind daemon-visible ownership to the GitLab installation as well as its numeric IDs. */
export function cleanupAuthority(env: NodeJS.ProcessEnv): string {
  const server = env.CI_SERVER_URL || env.SYSTEM_CLEANUP_GITLAB_URL;
  const api = env.CI_API_V4_URL || env.SYSTEM_CLEANUP_GITLAB_API;
  const base = api?.replace(/\/api\/v4\/?$/, '');
  const input = server || base;

  if (!input) {
    throw Error('cleanup-gitlab-url-required');
  }

  const url = new URL(input);
  const normalized = url.href.replace(/\/+$/, '');

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (api && (base === api || new URL(base!).href.replace(/\/+$/, '') !== normalized))
  ) {
    throw Error('cleanup-invalid-gitlab-url');
  }

  return createHash('sha256').update(normalized).digest('hex');
}
