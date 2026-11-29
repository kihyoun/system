const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { GitlabCleanupBackend } = require('../../apps/bootstrapper/dist/modules/cleanup/gitlabCleanupBackend.js');
const { ReleaseRetentionAuthority } = require('../../apps/bootstrapper/dist/modules/cleanup/releaseRetention.js');
const { cleanupOptions } = require('../../apps/bootstrapper/dist/modules/cleanup/options.js');
const { retentionInputs } = require('../../apps/bootstrapper/dist/modules/cleanup/retentionInputs.js');

const gitlab = 'https://git.example.invalid';
const prefix = '/api/v4/projects/17';
const base = 'registry.example.invalid/demo/system';
const publisher = 'demo/release';
const project = {
  id: 17, path_with_namespace: 'demo/system', default_branch: 'main',
  container_registry_image_prefix: base,
};
const sha = (digit) => digit.repeat(40);
const digest = (digit) => 'sha256:' + digit.repeat(64);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const now = Date.parse('2026-01-15T00:00:00Z');
const old = '2026-01-01T00:00:00Z';
const recent = '2026-01-14T23:00:00Z';
const json = (value, headers) => new Response(JSON.stringify(value), { headers });
const absent = () => new Response(null, { status: 404 });

function context(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-gitlab-cleanup-'));
  const token = path.join(root, 'token');
  fs.writeFileSync(token, 'private-project-token\n', { mode: 0o600 });
  const pins = path.join(root, 'pins.json');
  fs.writeFileSync(pins, JSON.stringify({
    format: 'system-ci-retention-v1', projectId: 17,
    revisions: [sha('f')], pipelineIds: [99], jobIds: [101], digests: [digest('f')],
  }), { mode: 0o600 });
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return {
    root, projectId: '17', phase: 'manual', retentionHours: 24, now,
    env: {
      SYSTEM_CLEANUP_GITLAB_API: gitlab + '/api/v4',
      SYSTEM_CLEANUP_GITLAB_PROJECT_PATH: project.path_with_namespace,
      SYSTEM_CLEANUP_GITLAB_TOKEN_FILE: token,
      SYSTEM_CLEANUP_RETAIN_FILE: pins,
      GITHUB_RELEASE_REPOSITORY: publisher,
      ...env,
    },
  };
}

const strictDryRun = ['--scope', 'artifacts,registry', '--dry-run', '--require-complete-remote'];
const cleanupToken = 'private-ci-secret-fixture';
const cleanupPins = {
  format: 'system-ci-retention-v1', projectId: 17,
  revisions: [sha('f')], pipelineIds: [99], jobIds: [101], digests: [digest('f')],
};

function protectedEnv(root) {
  return {
    GITLAB_CI: 'true', CI_API_V4_URL: gitlab + '/api/v4', CI_PROJECT_PATH: project.path_with_namespace,
    CI_PROJECT_ID: '17', CI_PIPELINE_ID: '8', CI_JOB_ID: '44', CI_COMMIT_SHA: sha('a'),
    CI_PIPELINE_SOURCE: 'push', CI_JOB_TOKEN: 'job-only-key', CI_DEFAULT_BRANCH: 'main',
    CI_COMMIT_BRANCH: 'main', CI_COMMIT_REF_PROTECTED: 'true', CI_PROJECT_DIR: root,
    CI_JOB_NAME: 'cleanup:retention', CI_JOB_STAGE: 'maintenance',
    CI_ENVIRONMENT_NAME: 'operational-retention', CI_ENVIRONMENT_ACTION: 'verify',
    SYSTEM_CLEANUP_GITLAB_API: gitlab + '/api/v4',
    SYSTEM_CLEANUP_GITLAB_PROJECT_PATH: project.path_with_namespace,
    SYSTEM_CLEANUP_GITLAB_TOKEN: cleanupToken,
    SYSTEM_CLEANUP_RETAIN_JSON: JSON.stringify(cleanupPins),
    GITHUB_RELEASE_REPOSITORY: publisher,
  };
}

function job(id, options = {}) {
  const { status = 'success', ref = 'refs/merge-requests/8/head', source = sha('a'),
    pipelineId = 7, projectId = 17, finished = old, pipelineStatus = 'success',
    name = 'test:codeql', tagged = false } = options;
  return {
    id, status, name, ref, tag: tagged, commit: { id: source },
    pipeline: { id: pipelineId, project_id: projectId, sha: source, ref, status: pipelineStatus },
    artifacts: [
      { file_type: 'archive', filename: 'system-operational-' + id + '.zip', size: 32 },
      { file_type: 'trace', filename: 'job.log', size: 128 },
    ],
    artifacts_file: { filename: 'system-operational-' + id + '.zip', size: 32 },
    finished_at: finished, artifacts_expire_at: null,
  };
}

function policy() {
  return {
    versions: new Set(['3.1.2', '3.2.0']),
    revisions: new Set([sha('b'), sha('c')]),
    pipelineIds: new Set([17]),
    jobIds: new Set([21]),
    digests: new Set([digest('b')]),
    externalDependenciesReviewed: true,
    nextMatchesDefault: true,
  };
}

function backend(t, settings = {}) {
  const selected = context(t, settings.env);
  const backend = new GitlabCleanupBackend();
  const jobRows = settings.jobs ?? [job(19)];
  const status = { requests: [], removals: [], retained: policy() };
  backend.authority = { resolve: async () => status.retained };
  backend.request = async (url, init) => {
    const target = new URL(url);
    status.requests.push([target.pathname, init.method, init.headers]);
    assert.equal(target.origin, gitlab);
    assert.equal(init.redirect, 'manual');
    if (settings.request) {
      const response = await settings.request(target, init, status);
      if (response) return response;
    }
    if (init.method === 'DELETE') {
      status.removals.push(target.pathname);
      const artifact = /^\/jobs\/(\d+)\/artifacts$/.exec(target.pathname.slice(prefix.length));
      if (artifact) {
        const found = jobRows.find((row) => row.id === Number(artifact[1]));
        found.artifacts = found.artifacts.filter((row) => row.file_type === 'trace');
        delete found.artifacts_file;
      }
      return new Response(null, { status: artifact ? 204 : 200 });
    }
    if (target.pathname === prefix) return json(project);
    if (target.pathname === prefix + '/jobs') return json(jobRows);
    const selectedJob = /^\/jobs\/(\d+)$/.exec(target.pathname.slice(prefix.length));
    if (selectedJob) {
      const found = jobRows.find((row) => row.id === Number(selectedJob[1]));
      return found ? json(found) : absent();
    }
    const pipeline = /^\/pipelines\/(\d+)(\/jobs)?$/.exec(target.pathname.slice(prefix.length));
    if (pipeline) {
      const jobs = jobRows.filter((row) => row.pipeline.id === Number(pipeline[1]));
      if (pipeline[2]) return json(jobs);
      const found = jobs[0]?.pipeline;
      return found ? json({ ...found, source: settings.source || 'merge_request_event', tag: false }) : absent();
    }
    if (target.pathname.startsWith(prefix + '/repository/branches/')) return absent();
    if (target.pathname === prefix + '/registry/repositories') return json([]);
    assert.fail('Unexpected request ' + target.pathname);
  };
  return { backend, selected, ...status };
}

test('reads fine-grained prior job state, verifies the native current job and ignores a privileged file in MR jobs', async (t) => {
  const own = job(44, { status: 'running', pipelineId: 8 });
  const finished = job(19);
  const neverRead = '/file/that/does/not/exist';
  const f = backend(t, {
    env: {
      GITLAB_CI: 'true', CI_API_V4_URL: gitlab + '/api/v4', CI_PROJECT_PATH: 'demo/system',
      CI_PROJECT_ID: '17', CI_PIPELINE_ID: '8', CI_JOB_ID: '44', CI_COMMIT_SHA: sha('a'),
      CI_PIPELINE_SOURCE: 'merge_request_event', CI_JOB_TOKEN: 'job-only-key',
      SYSTEM_CLEANUP_GITLAB_TOKEN_FILE: neverRead,
    },
    jobs: [finished],
    request: (target, init) => {
      assert.deepEqual(init.headers, { 'JOB-TOKEN': 'job-only-key', Accept: 'application/json' });
      if (target.pathname === '/api/v4/job') return json(own);
      if (target.pathname === prefix + '/jobs/19') return new Response(null, { status: 403 });
    },
  });
  f.selected.jobId = '44';
  assert.equal(await f.backend.currentJob(f.selected), true);
  assert.equal(await f.backend.currentJob({ ...f.selected, jobId: '45' }), false);
  assert.equal(await f.backend.jobState(f.selected, '19'), 'terminal');
  assert.equal(await f.backend.jobState(f.selected, '0'), 'unknown');
  assert.equal(await f.backend.jobState(f.selected, '88'), 'unknown');
  const inventory = await f.backend.inventory(f.selected, ['artifacts']);
  assert.equal(inventory[0].protectedReason, 'gitlab-read-only');
  assert.equal(f.backend.scopeStatus(f.selected)[0].state, 'read-only');
  await assert.rejects(f.backend.remove({ ...inventory[0], protectedReason: undefined }, f.selected), /write-authorization-unverified/);
  assert.deepEqual(f.removals, []);
});

test('deletes only old exact job artifacts and rechecks job health immediately before deletion', async (t) => {
  const jobs = [
    job(19), job(20, { name: 'unknown-job' }), job(21, { source: sha('b') }),
    job(22, { status: 'failed', finished: recent, pipelineId: 8 }),
    job(23, { pipelineStatus: 'running', pipelineId: 9 }), job(24, { tagged: true }),
    { ...job(25), artifacts_file: { filename: 'manually-preserved.zip' } },
  ];
  const f = backend(t, { jobs });
  const resources = await f.backend.inventory(f.selected, ['artifacts']);
  const found = (id) => resources.find((item) => item.jobId === String(id));
  assert.equal(found(20), undefined);
  assert.equal(found(21).protectedReason, 'retained-release-or-protected-ref');
  assert.equal(found(22).protectedReason, 'gitlab-diagnostic-retention');
  assert.equal(found(23).protectedReason, 'gitlab-job-or-pipeline-active-or-unknown');
  assert.equal(found(24).protectedReason, 'retained-release-or-protected-ref');
  assert.equal(found(25).protectedReason, 'gitlab-artifacts-kept');
  assert.equal(found(19).estimatedBytes, 32);
  assert.equal(found(19).protectedReason, undefined);
  const original = jobs[0];
  jobs[0] = job(19, { status: 'running' });
  await assert.rejects(f.backend.remove(found(19), f.selected), /changed-or-retained/);
  jobs[0] = original;
  f.retained.jobIds.add(19);
  await assert.rejects(f.backend.remove(found(19), f.selected), /changed-or-retained/);
  f.retained.jobIds.delete(19);
  await f.backend.remove(found(19), f.selected);
  assert.deepEqual(f.removals, [prefix + '/jobs/19/artifacts']);
});

test('preserves unpublished protected default-branch retries, regardless of age', async (t) => {
  const f = backend(t, { jobs: [job(19, { ref: 'main' })], source: 'push' });
  const resources = await f.backend.inventory(f.selected, ['artifacts']);
  assert.equal(resources[0].protectedReason, 'publication-dependencies-required');
  assert.deepEqual(f.removals, []);
});

test('preserves an owning candidate receipt until its exact internal tag is retired and rejects changed digests', async (t) => {
  const jobs = [job(19, { name: 'test:platform-candidate' })];
  const tag = 'pipeline-7-job-19';
  const imagePath = 'demo/system/successor';
  const imageLocation = base + '/successor';
  const targetTag = prefix + '/registry/repositories/2/tags/' + tag;
  const proof = JSON.stringify({
    runId: 'a'.repeat(24), sourceRevision: sha('a'), sourceLayout: 'system-monorepo-v1',
    sourceTree: sha('e'), wizardSourceTree: sha('f'), fullAcceptance: true,
    results: [{ name: 'cleanup', status: 'passed' }], evidence: { gitlabUpgrade: {} },
    images: { candidate: digest('c'), wizard: digest('d') },
    ciIdentity: { projectId: 17, pipelineId: 7, candidateJobId: 19 },
  });
  let present = true;
  let image = digest('a');
  let deleteOutcome = 'acknowledged';
  let repositoryVisible = true;
  let deleteRequests = 0;
  const f = backend(t, { jobs, request: (target, { method }) => {
    if (target.pathname === prefix + '/registry/repositories') {
      return json([
        { id: 1, project_id: 17, name: '', path: 'demo/system', location: base },
        ...(repositoryVisible ? [{ id: 2, project_id: 17, name: 'successor', path: imagePath, location: imageLocation }] : []),
      ]);
    }
    if (target.pathname === prefix + '/registry/repositories/2/tags') {
      return json([{ name: 'latest' }, { name: 'pipeline-111-job-888' }, { name: tag }]);
    }
    if (target.pathname === targetTag && method === 'GET') {
      return present ? json({
        name: tag, path: imagePath + ':' + tag, location: imageLocation + ':' + tag,
        digest: image, created_at: old, total_size: 4096,
      }) : absent();
    }
    if (target.pathname === targetTag && method === 'DELETE') {
      deleteRequests++;
      if (deleteOutcome === 'still-visible') {
        return new Response(null, { status: 200 });
      }
      present = false;
      if (deleteOutcome === 'repository-disappeared') {
        repositoryVisible = false;
      }
      if (deleteOutcome === 'lost') {
        throw Error('response lost');
      }
    }
    if (target.pathname === targetTag.replace(tag, 'pipeline-111-job-888')) {
      return json({
        name: 'pipeline-111-job-888', path: imagePath + ':pipeline-111-job-888',
        location: imageLocation + ':pipeline-111-job-888', digest: digest('e'), created_at: old,
      });
    }
    if (target.pathname.endsWith('/artifacts/test-results/successor/candidate-results.json')) {
      return new Response(proof);
    }
    if (target.pathname.endsWith('/artifacts/test-results/successor/release.json')) {
      return json({
        format: 'system-successor-release-v1', sourceRevision: sha('a'), sourceTree: sha('e'),
        sourceLayout: 'system-monorepo-v1', wizardSourceTree: sha('f'), projectId: 17,
        pipelineId: 7, candidateJobId: 19, registryReference: imageLocation + '@' + digest('a'),
        imageId: digest('c'), wizardImageId: digest('d'),
        candidateEvidencePath: 'test-results/successor/candidate-results.json',
        candidateEvidenceSha256: hash(proof),
      });
    }
  } });
  const resources = await f.backend.inventory(f.selected);
  const artifact = resources.find((r) => r.scope === 'artifacts');
  const registry = resources.filter((r) => r.scope === 'registry');
  const tagResource = registry.find((r) => r.jobId === '19');
  assert.equal(artifact.protectedReason, 'registry-evidence-required');
  assert.equal(registry.find((r) => r.jobId === '888').protectedReason, 'candidate-registry-dependencies-unverified');
  assert.equal(tagResource.estimatedBytes, undefined);
  assert.equal(tagResource.protectedReason, undefined);
  image = digest('d');
  await assert.rejects(f.backend.remove(tagResource, f.selected), /changed-or-retained/);
  image = digest('a');
  deleteOutcome = 'still-visible';
  await assert.rejects(f.backend.remove(tagResource, f.selected), /delete-outcome-unverified/);
  assert.equal(deleteRequests, 1);
  deleteOutcome = 'repository-disappeared';
  await assert.rejects(f.backend.remove(tagResource, f.selected), /delete-outcome-unverified/);
  assert.equal(deleteRequests, 2);
  repositoryVisible = true;
  present = true;
  deleteOutcome = 'lost';
  await f.backend.remove(tagResource, f.selected);
  assert.equal(deleteRequests, 3);
  const updated = (await f.backend.inventory(f.selected, ['artifacts']))[0];
  assert.equal(updated.protectedReason, undefined);
  await f.backend.remove(updated, f.selected);
  assert.deepEqual(f.removals, [targetTag, prefix + '/jobs/19/artifacts']);
});

test('fails closed on unavailable authorization, foreign pagination or contradictory project identity', async (t) => {
  const disabled = new GitlabCleanupBackend();
  const ctx = context(t);
  const noToken = { ...ctx, env: {} };
  assert.deepEqual(await disabled.inventory(noToken), []);
  assert.ok(disabled.scopeStatus(noToken).every((row) => row.state === 'disabled'));
  const f = backend(t, { request: (target) => {
    if (target.pathname === prefix + '/jobs') {
      return json([job(19)], { link: '<https://other.example.invalid/jobs?page=2>; rel="next"' });
    }
  } });
  assert.deepEqual(await f.backend.inventory(f.selected, ['artifacts']), []);
  assert.equal(f.backend.scopeStatus(f.selected)[0].state, 'unknown');
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.removals, []);
});

test('verifies the live release and predecessor tags before each deletion without repeating REST proofs', async (t) => {
  const next = sha('d');
  const f = backend(t, {
    env: { GIT_ASKPASS: 'unexpected-helper', HTTPS_PROXY: 'unexpected-proxy' },
    jobs: [120, 121, 122].map((id) => job(id, { pipelineId: 12, source: sha('9') })),
    request: (target) => {
      if (target.pathname === prefix + '/repository/branches/main') {
        return json({ name: 'main', commit: { id: next } });
      }
      if (target.pathname === prefix + '/merge_requests') {
        return json([{ state: 'opened', target_project_id: 17, sha: sha('e') }]);
      }
    },
  });
  const ctx = f.selected;
  const graph = {
    format: 'system-upgrade-paths-v1', versions: ['3.0.0', '3.1.0', '4.0.0'],
    transitions: [{
      from: '3.0.0', to: '4.0.0', kind: 'controller-wizard', databaseMigration: false,
      serviceImagesPreserved: true, services: ['controller', 'Wizard'], minimumFreeGiB: 8,
      requiredStage: 'public-release-upgrade-3-0-0-to-4-0-0',
      steps: ['prerequisites', 'backup', 'preflight', 'apply', 'verify', 'recovery'],
    }],
  };
  let published = 'v3.1.0';
  let latestReads = 0;
  let restPredecessorReads = 0;
  let refReads = 0;
  let predecessorObject = sha('1');
  let predecessorCommit = sha('a');
  let currentOverride;
  const releases = new Map([
    ['v3.1.0', { revision: sha('b'), id: 19, pipelineId: 7, digests: [digest('b'), digest('c')] }],
    ['v4.0.0', { revision: sha('d'), id: 33, pipelineId: 9, digests: [digest('d'), digest('e')] }],
  ]);
  const publicPort = async (address, init) => {
    const url = new URL(address);
    assert.equal(init.redirect, 'manual');
    assert.ok(!init.headers?.['PRIVATE-TOKEN'] && !init.headers?.['JOB-TOKEN']);
    if (url.pathname === '/' + publisher + '/releases/latest') {
      assert.equal(url.origin, 'https://github.com');
      latestReads++;
      return new Response(null, {
        status: 302, headers: { location: 'https://github.com/' + publisher + '/releases/tag/' + published },
      });
    }
    if (url.pathname.endsWith('git/ref/tags/v3.0.0')) {
      restPredecessorReads++;
      return json({ object: { type: 'tag', sha: sha('1') } });
    }
    if (url.pathname.endsWith('git/tags/' + sha('1'))) {
      restPredecessorReads++;
      return json({ sha: sha('1'), object: { type: 'commit', sha: sha('a') } });
    }
    const tag = published;
    const version = tag.slice(1);
    const chosen = releases.get(tag);
    const filename = 'system-release-' + tag + '.json';
    const proofName = 'system-upgrade-' + tag + '.json';
    const asset = (name) => 'https://github.com/' + publisher + '/releases/download/' + tag + '/' + name;
    const tree = sha('e');
    const evidenceSha256 = 'f'.repeat(64);
    const source = {
      repository: 'https://github.com/' + publisher + '.git', revision: chosen.revision,
      tree, sourceLayout: 'system-monorepo-v1', wizardSourceTree: sha('f'),
    };
    const images = Object.fromEntries(['controller', 'wizard'].map((role, idx) => [
      role,
      { reference: 'example/' + role + '@' + chosen.digests[idx], imageId: digest('9'), configDigest: digest('8') },
    ]));
    const proof = JSON.stringify({
      format: 'system-public-upgrade-provenance-v1', version, source, images,
      graph, originalEvidenceSha256: evidenceSha256,
      release: {
        format: 'system-successor-release-v1', sourceRevision: chosen.revision, sourceTree: tree,
        sourceLayout: source.sourceLayout, wizardSourceTree: source.wizardSourceTree,
        projectId: 17, pipelineId: chosen.pipelineId, candidateJobId: chosen.id,
        registryReference: images.controller.reference, wizardRegistryReference: images.wizard.reference,
      },
      publication: {
        protectedDefaultBranch: true, requiredMergeGate: true, nativePush: true,
        jobs: ['test:platform-candidate', 'deploy:dockerhub', 'deploy:github'].map((name, idx) => ({
          name, id: chosen.id + idx, pipelineId: chosen.pipelineId, sourceRevision: chosen.revision,
          status: 'success', allow_failure: false,
        })),
      },
    });
    const metadata = JSON.stringify({
      format: 'system-accepted-release-v1', version, tag, platform: 'linux/amd64',
      source, images, acceptance: {
        candidateJobId: chosen.id, evidenceSha256, requiredChecksPassed: true, controllerWizardSameAttempt: true,
      },
      publicUpgrade: { file: proofName, format: 'system-public-upgrade-provenance-v1', sha256: hash(proof) },
    });
    if (url.pathname.endsWith('releases/tags/' + tag)) {
      return json({
        tag_name: tag, draft: false, prerelease: false, published_at: old,
        assets: [filename, filename + '.sha256', proofName].map((name) => ({ name, browser_download_url: asset(name) })),
      });
    }
    if (url.pathname.endsWith('git/ref/tags/' + tag)) return json({ object: { type: 'commit', sha: chosen.revision } });
    if (url.href === asset(filename)) return new Response(metadata);
    if (url.href === asset(filename + '.sha256')) return new Response(hash(metadata) + '  ' + filename + '\n');
    if (url.href === asset(proofName)) return new Response(proof);
    assert.fail('Unexpected publication request ' + url.pathname);
  };
  const authority = new ReleaseRetentionAuthority(publicPort, {
    run(binary, args, options) {
      assert.equal(binary, 'git');
      const remote = args.indexOf('ls-remote');
      if (remote >= 0) {
        refReads++;
        assert.deepEqual(args.slice(remote + 1, remote + 6), [
          '--quiet', '--exit-code', '--tags', '--', 'https://github.com/' + publisher + '.git',
        ]);
        assert.deepEqual(args.slice(remote + 6).sort(), [
          'refs/tags/' + published, 'refs/tags/' + published + '^{}',
          'refs/tags/v3.0.0', 'refs/tags/v3.0.0^{}',
        ].sort());
        for (const control of [
          'http.followRedirects=false', 'http.proxy=', 'http.sslVerify=true',
          'protocol.allow=never', 'protocol.https.allow=always',
        ]) assert.ok(args.includes(control), control);
        assert.equal(options.cwd, '/');
        assert.equal(options.env.GIT_DIR, '/dev/null');
        assert.equal(options.env.GIT_CONFIG_GLOBAL, '/dev/null');
        assert.equal(options.env.GIT_CONFIG_NOSYSTEM, '1');
        assert.equal(options.env.GIT_TERMINAL_PROMPT, '0');
        assert.equal(options.env.GIT_ASKPASS, undefined);
        assert.equal(options.env.HTTPS_PROXY, undefined);
        const currentRef = currentOverride ?? releases.get(published).revision;
        return { status: 0, stderr: '', stdout: [
          currentRef + '\trefs/tags/' + published,
          predecessorObject + '\trefs/tags/v3.0.0',
          ...(predecessorCommit === undefined ? [] : [predecessorCommit + '\trefs/tags/v3.0.0^{}']),
        ].join('\n') + '\n' };
      }
      const [command, selector] = args;
      return { status: 0, stderr: '', stdout: command === 'rev-parse' ? next : selector.endsWith(':VERSION') ? '4.0.0' : JSON.stringify(graph) };
    },
  });
  const client = {
    get: async () => ({ name: 'main', commit: { id: next } }),
    pages: async () => [{ state: 'opened', target_project_id: 17, sha: sha('e') }],
  };
  const previous = await authority.resolve(ctx, client, project);
  assert.deepEqual([...previous.versions].sort(), ['3.0.0', '3.1.0', '4.0.0']);
  assert.deepEqual([...previous.revisions].sort(), ['a', 'b', 'd', 'e', 'f'].map(sha));
  assert.equal(previous.jobIds.has(19), true);
  assert.equal(previous.digests.has(digest('b')), true);
  f.backend.authority = authority;
  const inventory = await f.backend.inventory(ctx, ['artifacts']);
  assert.equal(f.backend.scopeStatus(ctx)[0].state, 'available');
  assert.ok(inventory.every((row) => row.protectedReason === undefined));
  await f.backend.remove(inventory[0], ctx);
  await f.backend.remove(inventory[1], ctx);
  assert.equal(latestReads, 4);
  assert.equal(refReads, 4);
  assert.equal(restPredecessorReads, 2);
  assert.deepEqual(f.removals, [prefix + '/jobs/120/artifacts', prefix + '/jobs/121/artifacts']);

  predecessorObject = sha('2');
  await assert.rejects(f.backend.remove(inventory[2], ctx), /cleanup-published-release-tag-changed/);
  predecessorObject = sha('1');
  predecessorCommit = undefined;
  await assert.rejects(f.backend.remove(inventory[2], ctx), /cleanup-published-release-tag-changed/);
  predecessorCommit = sha('a');
  currentOverride = sha('3');
  await assert.rejects(f.backend.remove(inventory[2], ctx), /cleanup-published-release-tag-changed/);
  currentOverride = undefined;
  assert.equal(restPredecessorReads, 2);
  assert.equal(latestReads, 7);
  assert.equal(refReads, 7);
  assert.equal(f.removals.length, 2);

  published = 'v4.0.0';
  const current = await authority.resolve(ctx, client, project);
  assert.equal(current.jobIds.has(19), false);
  assert.equal(current.jobIds.has(33), true);
  assert.equal(current.digests.has(digest('b')), false);
  assert.equal(current.digests.has(digest('d')), true);
  assert.equal(current.revisions.has(sha('a')), true);
  assert.equal(current.revisions.has(sha('f')), true);
  const rawEnv = { ...protectedEnv(ctx.root), CI_COMMIT_SHA: next };
  const rawContext = cleanupOptions(strictDryRun, rawEnv, ctx.root, now).context;
  const rawSelection = await authority.resolve(rawContext, client, project);
  assert.equal(rawSelection.externalDependenciesReviewed, true);
  assert.equal(rawSelection.pipelineIds.has(99), true);
  assert.equal(rawSelection.jobIds.has(101), true);
  assert.equal(rawSelection.digests.has(digest('f')), true);
  assert.equal(rawSelection.revisions.has(sha('f')), true);
  const malformed = '{private-config-fragment}';
  const malformedContext = cleanupOptions(
    strictDryRun, { ...protectedEnv(ctx.root), SYSTEM_CLEANUP_RETAIN_JSON: malformed },
    ctx.root, now,
  ).context;
  await assert.rejects(authority.resolve(malformedContext, client, project), error =>
    error.message === 'cleanup-retention-dependencies-invalid' && !String(error).includes(malformed));
});

test('accepts the mutation credential in protected maintenance and checks the real gate at deletion', async (t) => {
  const maintenance = job(44, { status: 'running', pipelineId: 8, ref: 'main', name: 'cleanup:retention' });
  const f = backend(t, {
    env: {
      GITLAB_CI: 'true', CI_API_V4_URL: gitlab + '/api/v4', CI_PROJECT_PATH: 'demo/system',
      CI_PROJECT_ID: '17', CI_PIPELINE_ID: '8', CI_JOB_ID: '44', CI_COMMIT_SHA: sha('a'),
      CI_PIPELINE_SOURCE: 'push', CI_JOB_TOKEN: 'job-only-key', CI_DEFAULT_BRANCH: 'main',
      CI_COMMIT_BRANCH: 'main', CI_COMMIT_REF_PROTECTED: 'true',
      CI_JOB_NAME: 'cleanup:retention', CI_ENVIRONMENT_NAME: 'operational-retention',
    },
    request: (target, init) => {
      assert.equal(init.headers['PRIVATE-TOKEN'], 'private-project-token');
      if (target.pathname === prefix + '/jobs/44') return json(maintenance);
      if (target.pathname === prefix + '/pipelines/8') {
        return json({ ...maintenance.pipeline, source: 'push', tag: false });
      }
      if (target.pathname === prefix + '/repository/branches/main') {
        return json({ name: 'main', protected: true, commit: { id: sha('a') } });
      }
    },
  });
  f.selected.jobId = '44';
  const [artifact] = await f.backend.inventory(f.selected, ['artifacts']);
  assert.equal(f.backend.scopeStatus(f.selected)[0].state, 'available');
  maintenance.name = 'unexpected-protected-job';
  await assert.rejects(f.backend.remove(artifact, f.selected), /protected-maintenance-mismatch/);
  assert.deepEqual(f.removals, []);
  maintenance.name = 'cleanup:retention';
  await f.backend.remove(artifact, f.selected);
  assert.deepEqual(f.removals, [prefix + '/jobs/19/artifacts']);
});

test('restricts protected retention values to the exact CI job and refuses ambiguous transports', t => {
  const { root } = context(t);
  const options = cleanupOptions(strictDryRun, protectedEnv(root), root, now);
  assert.equal(options.context.requireCompleteRemote, true);
  assert.equal(options.context.env.SYSTEM_CLEANUP_GITLAB_TOKEN, undefined);
  assert.equal(options.context.env.SYSTEM_CLEANUP_RETAIN_JSON, undefined);
  assert.ok(!JSON.stringify(options).includes(cleanupToken));
  assert.equal(retentionInputs(options.context).token, cleanupToken);
  assert.equal(retentionInputs(options.context).manifest, JSON.stringify(cleanupPins));
  for (const overrides of [
    { GITLAB_CI: undefined }, { CI_JOB_NAME: 'build' }, { CI_JOB_STAGE: 'test' },
    { CI_ENVIRONMENT_NAME: 'production' }, { CI_ENVIRONMENT_ACTION: 'start' },
    { CI_COMMIT_REF_PROTECTED: 'false' }, { CI_COMMIT_BRANCH: 'feature' },
    { CI_PIPELINE_SOURCE: 'merge_request_event' }, { CI_COMMIT_TAG: 'v2.1.0' },
    { CI_MERGE_REQUEST_IID: '10' }, { CI_DEBUG_TRACE: 'true' }, { CI_DEBUG_SERVICES: 'true' },
    { CI_JOB_ID: '0' }, { CI_PIPELINE_ID: 'broken' }, { CI_COMMIT_SHA: '1234' },
  ]) {
    const env = { ...protectedEnv(root), ...overrides };
    assert.throws(() => cleanupOptions(strictDryRun, env, root, now), /cleanup-protected-retention-job-required/);
    assert.equal(env.SYSTEM_CLEANUP_GITLAB_TOKEN, undefined);
    assert.equal(env.SYSTEM_CLEANUP_RETAIN_JSON, undefined);
  }
  for (const key of ['SYSTEM_CLEANUP_GITLAB_TOKEN_FILE', 'SYSTEM_CLEANUP_RETAIN_FILE']) {
    assert.throws(() => cleanupOptions(strictDryRun, { ...protectedEnv(root), [key]: '/unverified' }, root, now),
      /cleanup-retention-input-transport-conflict/);
  }
  assert.throws(() => cleanupOptions(strictDryRun, { ...protectedEnv(root), SYSTEM_CLEANUP_RETAIN_JSON: undefined }, root, now),
    /cleanup-protected-retention-inputs-invalid/);
  assert.throws(() => cleanupOptions(strictDryRun, { ...protectedEnv(root), SYSTEM_CLEANUP_GITLAB_TOKEN: '' }, root, now),
    /cleanup-protected-retention-inputs-invalid/);
  assert.throws(() => cleanupOptions([...strictDryRun, '--scope', 'files'], protectedEnv(root), root, now),
    /cleanup-strict-remote-dry-run-required/);
  assert.throws(() => cleanupOptions(['--dry-run', '--require-complete-remote'], protectedEnv(root), root, now),
    /cleanup-strict-remote-dry-run-required/);
  assert.throws(() => cleanupOptions(['--scope', 'registry', '--dry-run'], protectedEnv(root), root, now),
    /cleanup-protected-retention-job-required/);
  const { context: protectedApply } = cleanupOptions(['--scope', 'registry,artifacts', '--apply'], protectedEnv(root), root, now);
  assert.equal(protectedApply.requireCompleteRemote, true);
  assert.equal(retentionInputs(protectedApply).token, cleanupToken);
  const { env: fileEnv } = context(t);
  fs.chmodSync(fileEnv.SYSTEM_CLEANUP_GITLAB_TOKEN_FILE, 0o644);
  const { context: fileContext } = cleanupOptions(strictDryRun, { ...fileEnv, SYSTEM_CLEANUP_PROJECT_ID: '17' }, root, now);
  const backend = new GitlabCleanupBackend();
  backend.request = async () => { throw Error('insecure file reached network'); };
  return backend.inventory(fileContext).then(resources => {
    assert.deepEqual(resources, []);
    assert.ok(backend.scopeStatus(fileContext).every(({ state }) => state === 'unknown'));
    assert.equal(fs.statSync(fileEnv.SYSTEM_CLEANUP_GITLAB_TOKEN_FILE).mode & 0o777, 0o644);
  });
});

test('strict native dry run authenticates both scopes without mutation or credential inheritance', t => {
  const { root } = context(t);
  const runtime = path.resolve(__dirname, '../../apps/bootstrapper');
  const script = `
    const assert = require('node:assert/strict');
    const { spawnSync } = require('node:child_process');
    const { NestFactory } = require(${JSON.stringify(path.join(runtime, 'node_modules/@nestjs/core'))});
    const { GitlabCleanupBackend } = require(${JSON.stringify(path.join(runtime, 'dist/modules/cleanup/gitlabCleanupBackend.js'))});
    const { CleanupService } = require(${JSON.stringify(path.join(runtime, 'dist/modules/cleanup/cleanup.service.js'))});
    const { retentionInputs } = require(${JSON.stringify(path.join(runtime, 'dist/modules/cleanup/retentionInputs.js'))});
    const { cleanupMain } = require(${JSON.stringify(path.join(runtime, 'dist/modules/cleanup/entry.js'))});
    const token = process.env.SYSTEM_CLEANUP_GITLAB_TOKEN;
    const manifest = process.env.SYSTEM_CLEANUP_RETAIN_JSON;
    const expectedSource = process.env.CI_COMMIT_SHA;
    const mode = process.env.CLEANUP_TEST_MODE;
    const backend = new GitlabCleanupBackend();
    let authorityCalls = 0;
    backend.authority = { resolve: async context => {
      assert.deepEqual(retentionInputs(context), {token, manifest});
      assert.equal(process.env.SYSTEM_CLEANUP_GITLAB_TOKEN, undefined);
      assert.equal(process.env.SYSTEM_CLEANUP_RETAIN_JSON, undefined);
      assert(!JSON.stringify(context).includes(token));
      const probe = "const e = process.env; if (e.SYSTEM_CLEANUP_GITLAB_TOKEN || e.SYSTEM_CLEANUP_RETAIN_JSON) process.exit(91)";
      for (const env of [undefined, context.env]) assert.equal(spawnSync(process.execPath, ['-e', probe], {env}).status, 0);
      return {
        versions: new Set(), revisions: new Set(), pipelineIds: new Set(), jobIds: new Set(), digests: new Set(),
        nextMatchesDefault: true, externalDependenciesReviewed: true,
      };
    } };
    const id = 55, user_id = 91;
    const tokenInfo = {id,user_id,active:true,revoked:false,scopes:[mode === 'scope' ? 'read_api' : 'api']};
    const pipeline = {id:8,project_id:17,source:'push',tag:false,ref:'main',sha:expectedSource};
    const protectedProject = {id:17,path_with_namespace:'demo/system',default_branch:'main',container_registry_image_prefix:'registry.example.invalid/demo/system'};
    const wanted = (o) => new Response(JSON.stringify(o));
    backend.request = async (address, init) => {
      const url = new URL(address);
      assert.equal(init.method, 'GET');
      assert.equal(url.origin, 'https://git.example.invalid');
      assert.equal(init.headers['PRIVATE-TOKEN'], token);
      if (mode === 'permission') return new Response(null, {status:403});
      if (url.pathname === '/api/v4/personal_access_tokens/self') {
        authorityCalls++;
        return wanted(tokenInfo);
      }
      const route = url.pathname.slice('/api/v4/projects/17'.length);
      switch (route) {
        case '': return wanted(protectedProject);
        case '/pipelines/8': return wanted(pipeline);
        case '/repository/branches/main': return wanted({name:'main',protected:true,commit:{id:expectedSource}});
        case '/jobs/44': return wanted({id:44,status:'running',name:'cleanup:retention',pipeline,commit:{id:expectedSource}});
        case '/access_tokens/55': return wanted({...tokenInfo,access_level:mode === 'role' ? 30 : 40});
        case '/jobs': return mode === 'artifacts' ? new Response(null, {status:500}) : wanted(mode === 'registry' ? [{
          id:19, status:'success', name:'test:codeql', tag:false, ref:'feature',
          commit:{id:expectedSource}, pipeline:{...pipeline,id:7,ref:'feature',status:'success'},
          artifacts:[{file_type:'archive',filename:'system-operational-19.zip',size:128}],
          artifacts_file:{filename:'system-operational-19.zip',size:128}, finished_at:'2020-01-01T00:00:00.000Z',
        }] : []);
        case '/pipelines/7': return wanted({...pipeline,id:7,ref:'feature',status:'success',source:'push'});
        case '/pipelines/7/jobs': return wanted([]);
        case '/repository/branches/feature': return new Response(null, {status:404});
        case '/registry/repositories': return mode === 'registry' ? new Response(null, {status:404}) : wanted([]);
        default: throw Error('unexpected fixture route');
      }
    };
    const noMutation = () => { throw Error('strict dry run unexpectedly attempted mutation'); };
    const service = new CleanupService({
      backends: {artifacts:backend,registry:backend}, acquire:noMutation, currentJob:noMutation,
      jobState:noMutation, usage:noMutation,
    });
    NestFactory.createApplicationContext = async () => ({
      get: klass => klass === CleanupService ? service : backend,
      close: async () => assert.equal(authorityCalls, mode === 'permission' ? 0 : 1),
    });
    cleanupMain(process.argv.slice(1)).catch(error => { process.stderr.write(error.message); process.exitCode=1; });
  `;
  for (const mode of ['available', 'scope', 'role', 'permission', 'artifacts', 'registry']) {
    const run = spawnSync(process.execPath, ['-e', script, '--', ...strictDryRun, '--json', '--report'], {
      cwd: root, env: { ...protectedEnv(root), CLEANUP_TEST_MODE: mode }, encoding: 'utf8',
    });
    assert.equal(run.status, mode === 'available' ? 0 : 1, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.complete, mode === 'available');
    assert.equal(report.dryRun, true);
    assert.deepEqual(report.remoteScopes.map(({scope}) => scope), ['artifacts', 'registry']);
    assert.equal(report.remoteScopes.every(({state}) => state === 'available'), mode === 'available');
    const filenames = fs.readdirSync(path.join(root, 'test-results/cleanup'));
    assert.deepEqual(filenames, ['manual-dry-run-44.json']);
    const saved = fs.readFileSync(path.join(root, 'test-results/cleanup', filenames[0]), 'utf8');
    assert.deepEqual(JSON.parse(saved), report);
    for (const output of [run.stdout, run.stderr, saved]) {
      assert.ok(!output.includes(cleanupToken));
      assert.ok(!output.includes(JSON.stringify(cleanupPins)));
    }
  }
  for (const mode of ['available', 'registry']) {
    const run = spawnSync(process.execPath, ['-e', script, '--', '--scope', 'artifacts,registry', '--apply', '--json', '--report'], {
      cwd: root, env: { ...protectedEnv(root), CLEANUP_TEST_MODE: mode }, encoding: 'utf8',
    });
    assert.equal(run.status, mode === 'available' ? 0 : 1, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.complete, mode === 'available');
    assert.equal(report.dryRun, false);
    if (mode === 'registry') {
      assert.equal(report.items.length, 1);
      assert.equal(report.items[0].action, 'retained');
      assert.equal(report.items[0].reason, 'cleanup-remote-scope-unverified');
    }
    assert.deepEqual(fs.readdirSync(path.join(root, 'test-results/cleanup')).sort(),
      ['manual-44.json', 'manual-dry-run-44.json']);
  }
});

test('deletes the same non-trace artifact descriptors even when GitLab lists them in a different order', async (t) => {
  const original = job(19);
  const [archive, trace] = original.artifacts;
  const metadata = { file_type: 'metadata', filename: 'metadata.gz', size: 41 };
  original.artifacts = [metadata, trace, archive];
  const f = backend(t, {
    jobs: [original],
    request: (target, init, status) => {
      if (target.pathname === prefix + '/jobs/19' && status.removals.length === 0) {
        return json({
          ...original, artifacts: [archive, metadata, { ...trace, size: trace.size + 1 }],
        });
      }
    },
  });

  const [listed] = await f.backend.inventory(f.selected, ['artifacts']);
  assert.equal(listed.protectedReason, undefined);
  assert.equal(listed.estimatedBytes, 73);
  const canonicalId = original.id + ':' + hash(JSON.stringify([
    original.id, original.name, original.pipeline.id, original.pipeline.sha,
    archive.filename, archive.size, original.finished_at, original.artifacts_expire_at,
    [[archive.file_type, archive.filename, archive.size], [metadata.file_type, metadata.filename, metadata.size]],
  ]));
  const listOrder = original.artifacts;
  original.artifacts = [archive, metadata, trace];
  const [canonical] = await f.backend.inventory(f.selected, ['artifacts']);
  original.artifacts = listOrder;
  assert.equal(canonical.id, canonicalId);
  await f.backend.remove(listed, f.selected);
  assert.equal(listed.id, canonical.id);
  assert.deepEqual(f.removals, [prefix + '/jobs/19/artifacts']);
});

test('protects ambiguous descriptors and changes before deleting a GitLab archive', async (t) => {
  const archive = { file_type: 'archive', filename: 'system-operational-19.zip', size: 32 };
  const metadata = { file_type: 'metadata', filename: 'metadata.gz', size: 41 };
  const cases = [
    ['changed filename', [{ ...metadata, filename: 'other.gz' }, archive]],
    ['changed size', [{ ...metadata, size: 42 }, archive]],
    ['new duplicate', [metadata, archive, { ...metadata }]],
    ['ambiguous duplicate with another size', [metadata, archive, { ...metadata, size: 42 }]],
    ['changed descriptor on final read', [{ ...metadata, size: 42 }, archive], true],
  ];

  for (const [name, changed, finalRead] of cases) {
    await t.test(name, async (subtest) => {
      const original = job(19);
      original.artifacts = [archive, metadata];
      let reads = 0;
      const f = backend(subtest, {
        jobs: [original],
        request: (target, init) => {
          if (target.pathname === prefix + '/jobs/19') {
            reads++;
            const descriptors = finalRead && reads === 1 ? original.artifacts : changed;
            return json({ ...original, artifacts: descriptors });
          }
        },
      });
      const [listed] = await f.backend.inventory(f.selected, ['artifacts']);
      await assert.rejects(f.backend.remove(listed, f.selected), /cleanup-gitlab-resource-changed-or-retained/);
      assert.deepEqual(f.removals, []);
    });
  }

  const original = job(19);
  original.artifacts = [archive, metadata, { ...metadata }];
  const f = backend(t, { jobs: [original] });
  const [listed] = await f.backend.inventory(f.selected, ['artifacts']);
  assert.equal(listed.protectedReason, 'gitlab-artifact-descriptors-duplicate');
  await assert.rejects(f.backend.remove(listed, f.selected), /cleanup-gitlab-resource-not-owned/);
  assert.deepEqual(f.removals, []);
});

test('confirms removal of an exact archive after lost responses and rejects an acknowledged deletion with reports remaining', async (t) => {
  const original = job(19);
  let attempts = 0;
  const abort = new AbortController();
  const archivedTrace = { file_type: 'trace', filename: 'job.log', size: 128 };
  const f = backend(t, {
    jobs: [original],
    request: (target, init) => {
      if (target.pathname === prefix + '/jobs/19/artifacts' && init.method === 'DELETE') {
        attempts++;
        if (attempts === 1) {
          original.artifacts = [archivedTrace, { file_type: 'junit', filename: 'reports.xml.gz', size: 28 }];
          delete original.artifacts_file;
          return new Response(null, { status: 204 });
        }
        original.artifacts = [archivedTrace];
        delete original.artifacts_file;
        abort.abort();
        throw Error('connection interrupted after deletion');
      }
      if (target.pathname === prefix + '/jobs/19' && attempts === 2) {
        assert.equal(init.signal.aborted, false, 'verify against the API after in-flight cancellation');
      }
    },
  });
  const [artifact] = await f.backend.inventory(f.selected, ['artifacts']);
  await assert.rejects(f.backend.remove(artifact, f.selected), /delete-outcome-unverified/);
  assert.equal(attempts, 1);
  const archiveAgain = job(19);
  Object.assign(original, archiveAgain);
  const [fresh] = await f.backend.inventory(f.selected, ['artifacts']);
  await f.backend.remove(fresh, { ...f.selected, signal: abort.signal });
  assert.equal(attempts, 2);
});

test('reports unavailable remote scopes in an ordinary protected release job without using the maintenance token', async (t) => {
  const f = backend(t, {
    env: {
      GITLAB_CI: 'true', CI_API_V4_URL: gitlab + '/api/v4', CI_PROJECT_PATH: 'demo/system',
      CI_PROJECT_ID: '17', CI_PIPELINE_SOURCE: 'push', CI_DEFAULT_BRANCH: 'main',
      CI_COMMIT_BRANCH: 'main', CI_COMMIT_REF_PROTECTED: 'true',
      CI_JOB_NAME: 'deploy:github-release', CI_ENVIRONMENT_NAME: 'operational-retention',
      CI_JOB_TOKEN: 'job-only-key', SYSTEM_CLEANUP_GITLAB_TOKEN_FILE: '/missing-token-file',
    },
    request: (target, init) => {
      assert.deepEqual(init.headers, { 'JOB-TOKEN': 'job-only-key', Accept: 'application/json' });
      assert.equal(init.method, 'GET');
      return new Response(null, { status: 403 });
    },
  });
  assert.deepEqual(await f.backend.inventory(f.selected), []);
  assert.ok(f.backend.scopeStatus(f.selected).every((row) => row.state === 'unknown'));
  assert.equal(f.requests.length, 1);
});
