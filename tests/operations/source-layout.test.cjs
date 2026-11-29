const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const compiled = '../../apps/bootstrapper/dist/';
const {
  checkoutIdentity,
  readSourceIdentity,
  verifyCheckout,
  wizardImageRevision,
  wizardTreeEntry,
  readGitlabWizardSource,
} = require(compiled + 'modules/release/sourceIdentity');
const { HostSourceService } = require(compiled + 'modules/host/source');
const { sourceIdentity } = require(compiled + 'modules/host/install');
const { pack, verifyCommitted } = require(
  compiled + 'modules/source-preparation/wizardSource.service',
);
const { sourceKind } = require(compiled + 'modules/mirror/wizardSourcePublication.service');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const execute = (binary, args, options = {}) =>
    execFileSync(binary, args, {
      cwd: options.cwd || root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    }).trim();
  const git = (...args) => execute('git', args);
  git('init', '--quiet');
  function wizard(relative) {
    const directory = path.join(root, relative);
    fs.mkdirSync(path.join(directory, 'src/api'), { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), '{"name":"wizard","version":"1.0.0"}\n');
    fs.writeFileSync(
      path.join(directory, 'src/api/Helper.tsx'),
      'export const proof = "committed";\n',
    );
    fs.writeFileSync(path.join(directory, '.gitlab-ci.yml'), 'check:\n  script: echo verified\n');
  }
  function commit() {
    git('add', '--all');
    git('commit', '--quiet', '-m', 'Provenance fixture');
    return git('rev-parse', 'HEAD');
  }
  return { root, execute, git, wizard, commit };
}

test('verifies v1 and v2 exactly even when they have the same Wizard subtree ID', (t) => {
  const { root, execute, git, wizard, commit } = fixture(t);
  const verifyHost = new HostSourceService({ run: execute });
  wizard('wizard');
  const oldRevision = commit();
  const old = checkoutIdentity(root, oldRevision, execute);
  assert.deepEqual(old, {
    sourceLayout: 'system-monorepo-v1',
    sourceRevision: oldRevision,
    sourceTree: git('rev-parse', 'HEAD^{tree}'),
    wizardSourceTree: git('rev-parse', 'HEAD:wizard'),
  });
  const oldSnapshot = pack(root);
  assert.equal(oldSnapshot.sourceLayout, old.sourceLayout);
  assert.equal(oldSnapshot.wizardSourceTree, old.wizardSourceTree);
  const f = path.join(root, 'apps');
  fs.mkdirSync(f);
  fs.renameSync(path.join(root, 'wizard'), path.join(f, 'wizard'));
  const newRevision = commit();
  const current = checkoutIdentity(root, newRevision, execute);
  assert.deepEqual(current, {
    sourceLayout: 'system-monorepo-v2',
    sourceRevision: newRevision,
    sourceTree: git('rev-parse', 'HEAD^{tree}'),
    wizardSourceTree: old.wizardSourceTree,
  });
  assert.equal(wizardTreeEntry(current), '040000 tree ' + old.wizardSourceTree + '\tapps/wizard');
  assert.equal(wizardImageRevision(current), newRevision);
  assert.deepEqual(readSourceIdentity(current), current);
  assert.deepEqual(sourceIdentity(newRevision, current.sourceTree, wizardTreeEntry(current)), {
    sourceCommit: newRevision,
    sourceTree: current.sourceTree,
    sourceLayout: current.sourceLayout,
    wizardSourceTree: current.wizardSourceTree,
  });
  assert.equal(
    sourceKind({ CI_COMMIT_SHA: newRevision }, (args) => git(...args)),
    'tree',
  );
  verifyHost.verifyObjects(old, root);
  verifyHost.verifyCheckout(current, root);
  verifyCheckout(current, root, execute);
  assert.throws(() => verifyHost.verifyCheckout(old, root), /revision-mismatch/);
  for (const [identity, wrong] of [
    [old, 'system-monorepo-v2'],
    [current, 'system-monorepo-v1'],
  ]) {
    assert.throws(
      () => verifyHost.verifyObjects({ ...identity, sourceLayout: wrong }, root),
      /gitlink-mismatch/,
    );
  }
  assert.throws(
    () => verifyHost.verifyObjects({ ...current, sourceTree: old.sourceTree }, root),
    /tree-mismatch/,
  );
  git('tag', '-a', 'fixture-release', '-m', 'A tag object is not a source commit');
  assert.throws(
    () =>
      verifyHost.verifyObjects(
        { ...current, sourceRevision: git('rev-parse', 'fixture-release') },
        root,
      ),
    /tree-mismatch/,
  );
  assert.throws(
    () => verifyCheckout({ ...current, sourceLayout: old.sourceLayout }, root, execute),
    /source and Wizard identity/,
  );
  assert.throws(
    () => readSourceIdentity({ ...current, wizardRevision: old.wizardSourceTree }),
    /monorepo Wizard tree identity/,
  );
  const snapshot = pack(root);
  assert.equal(snapshot.sourceLayout, current.sourceLayout);
  assert.equal(snapshot.wizardSourceTree, current.wizardSourceTree);
  assert.deepEqual(snapshot.files, oldSnapshot.files);
  assert.ok(snapshot.files.some(({ path }) => path === 'src/api/Helper.tsx'));
  assert.ok(snapshot.files.every(({ path }) => !path.startsWith('apps/wizard/')));
  fs.writeFileSync(path.join(root, 'apps/wizard/src/api/Helper.tsx'), 'uncommitted\n');
  assert.deepEqual(verifyCommitted(root, snapshot), snapshot);
});

test('rejects checkout symlinks and conflicting tracked roots and retains the historical Gitlink', (t) => {
  const { root, execute, git, wizard, commit } = fixture(t);
  wizard('apps/wizard');
  const treeCommit = commit();
  wizard('wizard');
  const ambiguous = commit();
  assert.throws(() => checkoutIdentity(root, ambiguous, execute), /single tracked Wizard/);
  git('reset', '--hard', treeCommit);
  fs.rmSync(path.join(root, 'apps/wizard'), { recursive: true });
  fs.symlinkSync('../elsewhere', path.join(root, 'apps/wizard'));
  const symlink = commit();
  assert.throws(() => checkoutIdentity(root, symlink, execute), /single tracked Wizard/);
  fs.rmSync(path.join(root, 'apps/wizard'));
  git('add', '--all');
  git('update-index', '--add', '--cacheinfo', '160000,' + treeCommit + ',wizard');
  git('commit', '--quiet', '-m', 'Historical Gitlink fixture');
  const gitlink = checkoutIdentity(root, git('rev-parse', 'HEAD'), execute);
  assert.equal(gitlink.sourceLayout, undefined);
  assert.equal(gitlink.wizardRevision, treeCommit);
  assert.equal(wizardImageRevision(gitlink), treeCommit);
});

test('requires a regular, independently identified GitLab Wizard tree at exactly one tracked path', () => {
  const id = 'a'.repeat(40);
  const root = { id, path: 'wizard', type: 'tree', mode: '040000' };
  const nested = { ...root, path: 'apps/wizard' };
  assert.deepEqual(readGitlabWizardSource([root]), {
    sourceLayout: 'system-monorepo-v1',
    wizardSourceTree: id,
  });
  assert.deepEqual(readGitlabWizardSource([nested]), {
    sourceLayout: 'system-monorepo-v2',
    wizardSourceTree: id,
  });
  for (const rows of [
    [root, nested],
    [{ ...nested, type: 'blob', mode: '120000' }],
    [{ ...nested, path: 'elsewhere/wizard' }],
  ]) {
    assert.throws(() => readGitlabWizardSource(rows), /single regular GitLab Wizard tree/);
  }
});

test('native Beta requires the nested GitLab tree and exact frozen v2 proof from the same attempt', async () => {
  const { createHash } = require('node:crypto');
  const { verifyDeploymentEvidence } = require(
    compiled + 'modules/project-lifecycle/deploymentEvidence.service',
  );
  const fixture = () =>
    structuredClone(require('../shared/deployment-evidence-fixtures.json').beta);
  const { input, baseline } = fixture();
  const { sourceCommit } = input.binding;
  const root = 'projects/4/repository/tree?ref=' + sourceCommit + '&per_page=100';
  const nested = 'projects/4/repository/tree?ref=' + sourceCommit + '&path=apps&per_page=100';
  const artifact = 'projects/4/jobs/24/artifacts/test-results/successor/';
  const releases = baseline[artifact + 'release.json'];
  const proof = JSON.parse(baseline[artifact + 'candidate-results.json']);
  const layout = 'system-monorepo-v2';
  input.binding.sourceLayout = layout;
  releases.sourceLayout = layout;
  Object.assign(proof, {
    sourceLayout: layout,
    sourceTree: releases.sourceTree,
    wizardSourceTree: releases.wizardSourceTree,
    ciIdentity: {
      projectId: releases.projectId,
      pipelineId: releases.pipelineId,
      candidateJobId: releases.candidateJobId,
    },
  });
  const freeze = () => {
    const bytes = JSON.stringify(proof);
    baseline[artifact + 'candidate-results.json'] = bytes;
    releases.candidateEvidenceSha256 = createHash('sha256').update(bytes).digest('hex');
  };
  const reader = {
    async get(route) {
      assert.ok(Object.hasOwn(baseline, route), 'Unexpected GitLab route ' + route);
      return structuredClone(baseline[route]);
    },
    async raw(route) {
      return Buffer.from(await this.get(route));
    },
  };
  const tree = baseline[root][0];
  baseline[root] = [{ path: 'apps', type: 'tree', mode: '040000', id: 'a'.repeat(40) }];
  baseline[nested] = [{ ...tree, path: 'apps/wizard' }];
  freeze();
  assert.equal((await verifyDeploymentEvidence(reader, 'beta', input)).ok, true);
  baseline[root].push(tree);
  await assert.rejects(
    verifyDeploymentEvidence(reader, 'beta', input),
    /canonical-deployment-evidence-invalid/,
  );
  baseline[root].pop();
  proof.sourceLayout = 'system-monorepo-v1';
  freeze();
  await assert.rejects(
    verifyDeploymentEvidence(reader, 'beta', input),
    /canonical-deployment-evidence-invalid/,
  );
});
