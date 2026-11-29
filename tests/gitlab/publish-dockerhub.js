'use strict';
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const {createPublicationRuntime,readPublicationProfile}=require('../../apps/bootstrapper/dist/modules/release');
const {context,readEvidence,manifest,publish}=createPublicationRuntime(readPublicationProfile(path.resolve(__dirname,'../..'))).images;
const security = require('../../infrastructure/gitlab/security-release.json');
const guided = require('../shared/guided-preview-fixture');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sha = 'a'.repeat(40), tree = 'b'.repeat(40), wizard = 'c'.repeat(40);
const id = n => 'sha256:' + n.repeat(64);
const env = {CI_COMMIT_SHA: sha, CI_PROJECT_ID: '4', CI_PIPELINE_ID: '10', CI_JOB_ID: '30',
  CI_DEFAULT_BRANCH: 'master', CI_COMMIT_BRANCH: 'master', CI_PIPELINE_SOURCE: 'push', CI_COMMIT_REF_PROTECTED: 'true',
  CI_REGISTRY: 'registry.example.test', CI_PROJECT_PATH: 'example/system',
  CI_REGISTRY_IMAGE: 'registry.example.test/example/system', CI_REGISTRY_USER: 'job', CI_REGISTRY_PASSWORD: 'scoped-fixture',
  DOCKERHUB_PUBLISH_ENABLED: 'true', DOCKERHUB_REPOSITORY: 'fixture/system', DOCKERHUB_WIZARD_REPOSITORY: 'fixture/wizard',
  DOCKERHUB_USER: 'fixture', DOCKERHUB_TOKEN: 'fixture-not-a-real-secret'};
const proof = {runId: 'f'.repeat(24), sourceRevision: sha, fullAcceptance: true,
  images: {candidate: id('1'), runner: id('2'), wizard: id('3')},
  results: ['gitlab-upgrade-migrated-data', 'gitlab-upgrade-registry-ci', 'gitlab-upgrade-restored-checkpoint',
    'gitlab-upgrade-security-trust', 'storage-global-live-lease', 'storage-refuse-nonempty-and-corrupt-restore',
    'storage-detached-backup-normal-operation', 'cleanup',...guided.stages].map(name => ({name, status: 'passed'})),
  evidence: {guidedPreview:guided.proof(id('3')),gitlabUpgrade: {fromImage: security.fromImage, toImage: security.toImage,
    migrationVerified: true, rollbackVerified: true, registryVerified: true, checkpointVerified: true,
    runnerImage: security.runner.toImage, runnerImageId: id('2'), fromRunnerImageId: id('4'),
    helperImageId: id('5'), fromHelperImageId: id('6'), runnerUpgradeVerified: true, runnerManagerIdentityPreserved: true,
    runnerVersion: security.runner.toVersion, helperImage: security.runner.helperImage,
    jobCaBundleSha256: security.jobCaBundleSha256, securityTrustVerified: true},
  storage: {localLiveVerified: true, externalSeedRestored: true, backupDetached: true,
    missingBackupGuardVerified: true, globalLeaseVerified: true, invalidRestoreGuardVerified: true}}};
const released = {format: 'system-successor-release-v1', sourceRevision: sha, sourceTree: tree, wizardRevision: wizard,
  projectId: 4, pipelineId: 10, candidateJobId: 20, imageId: id('1'), wizardImageId: id('3'),
  registryReference: env.CI_REGISTRY_IMAGE + '/successor@' + id('7'),
  wizardRegistryReference: env.CI_REGISTRY_IMAGE + '/successor-wizard@' + id('8'),
  candidateEvidencePath: 'test-results/successor/candidate-results.json', candidateEvidenceSha256: hash(JSON.stringify(proof))};

async function main() {
  for (const patch of [{CI_PIPELINE_SOURCE: 'merge_request_event'}, {CI_COMMIT_REF_PROTECTED: 'false'},
    {CI_COMMIT_BRANCH: 'feature'}, {DOCKERHUB_PUBLISH_ENABLED: 'false'}, {CI_COMMIT_TAG: 'latest'},
    {DOCKERHUB_REPOSITORY: 'https://attacker.invalid/repo'}, {DOCKERHUB_WIZARD_REPOSITORY: env.DOCKERHUB_REPOSITORY}])
    assert.throws(() => context({...env, ...patch}));
  assert.equal(context(env).versionTag, null);
  assert.equal(context({...env, CI_COMMIT_TAG: 'v1.2.3', CI_COMMIT_BRANCH: undefined}).versionTag, 'v1.2.3');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dockerhub-publication-test-'));
  const artifacts = path.join(root, 'test-results/successor');
  fs.mkdirSync(artifacts, {recursive: true});
  const versionFile = path.join(root, 'VERSION');
  fs.writeFileSync(versionFile, '1.2.3\n');
  const writeRelease = value => fs.writeFileSync(path.join(artifacts, 'release.json'), JSON.stringify(value));
  fs.writeFileSync(path.join(artifacts, 'candidate-results.json'), JSON.stringify(proof));
  writeRelease(released);
  for (const patch of [{pipelineId: 11}, {projectId: 5}, {sourceRevision: tree},
    {candidateEvidenceSha256: '0'.repeat(64)}, {wizardImageId: id('9')},
    {registryReference: 'other.invalid/foreign/successor@' + id('7')}]) {
    writeRelease({...released, ...patch});
    assert.throws(() => readEvidence(root, context(env), env));
  }
  writeRelease(released);
  const published = new Map(), localAliases = new Map(), calls = [];
  let activeRelease = released;
  let privateAuth, pushFails = false, wrongWizard = false, wrongPlatform = false, conflictOnRecheck = false;
  let failWizardPushOnce = false, wrongAnonymousDigest = false, disconnectAfterCommit = false;
  let afterTag, beforePush, removeAlias;
  const inspectManifest = async (repo, selector) => {
    if (conflictOnRecheck && selector.startsWith('sha-') && calls.some(call => call[1] === 'login'))
      return {digest: id('9'), configDigest: id('9')};
    if (wrongAnonymousDigest && selector.startsWith('sha256:'))
      return {digest: id('f'), configDigest: id('1')};
    return published.get(repo + ':' + selector) || null;
  };
  const execute = (binary, args, options = {}) => {
    calls.push([binary, ...args]);
    if (binary === 'git') {
      if (args.join(' ') === 'rev-parse HEAD') return sha;
      if (args.join(' ') === 'rev-parse HEAD^{tree}') return tree;
      if (args[0] === 'ls-tree') return '160000 commit ' + wizard + '\twizard';
      if (args.join(' ') === 'cat-file blob ' + sha + ':VERSION') return '1.2.3';
      return '';
    }
    if (args[0] === 'login') {
      privateAuth = options.env.DOCKER_CONFIG;
      assert(path.relative(path.join(root, 'test-results'), privateAuth).startsWith('..'));
      assert(options.input === env.CI_REGISTRY_PASSWORD || options.input === env.DOCKERHUB_TOKEN);
      fs.writeFileSync(path.join(privateAuth, 'config.json'), 'private fixture auth');
    }
    if (args[0] === 'tag') {
      const [source, target] = args.slice(1);
      const image = source === activeRelease.wizardRegistryReference ? activeRelease.wizardImageId : activeRelease.imageId;
      localAliases.set(target, image);
      afterTag?.(target);
    }
    if (args[0] === 'image' && args[1] === 'ls') {
      const reference = args[args.indexOf('--filter') + 1].slice('reference='.length);
      return localAliases.get(reference) || '';
    }
    if (args[0] === 'image' && args[1] === 'rm') {
      const target = args[2];
      assert.equal(args.length, 3);
      assert(localAliases.has(target), 'Docker must remove an exact existing alias');
      const apply = () => localAliases.delete(target);
      if (removeAlias) removeAlias(target, apply);
      else apply();
    }
    if (args[0] === 'push') {
      assert(localAliases.has(args[1]), 'Docker can only push a local alias');
      beforePush?.(args[1]);
      if (pushFails) throw Error('fixture-push-failure');
      const isWizard = args[1].split(':')[0].endsWith('/wizard');
      if (isWizard && failWizardPushOnce) {
        failWizardPushOnce = false;
        throw Error('fixture-wizard-push-failure');
      }
      const value = {digest: (isWizard ? activeRelease.wizardRegistryReference : activeRelease.registryReference).split('@')[1],
        configDigest: isWizard ? id('3') : id('1')};
      published.set(args[1], value);
      published.set(args[1].split(':')[0] + ':' + value.digest, value);
      if (disconnectAfterCommit && args[1].endsWith(':v1.2.3')) {
        disconnectAfterCommit = false;
        throw Error('response-lost-after-commit');
      }
    }
    if (args[0] === 'image' && args[1] === 'inspect') {
      const isWizard = args[2].includes('wizard');
      const image = args[2].includes('@')
        ? (isWizard ? (wrongWizard ? id('f') : activeRelease.wizardImageId) : activeRelease.imageId)
        : localAliases.get(args[2]);
      assert(image, 'Docker inspect can only find existing references');
      return JSON.stringify([{Id: image,
        Os: 'linux', Architecture: wrongPlatform ? 'arm64' : 'amd64', Config: {Labels: {
          'org.system-bootstrapper.test-job': String(activeRelease.candidateJobId), 'org.opencontainers.image.revision': isWizard ? wizard : sha,
          'org.system-bootstrapper.source-revision': sha}}}]);
    }
    return '';
  };
  try {
    for (const [text, error] of [['01.2.3\n', /canonical/], ['1.2.4\n', /accepted release source/]]) {
      fs.writeFileSync(versionFile, text);
      await assert.rejects(publish(env, root, execute, inspectManifest), error);
    }
    fs.writeFileSync(versionFile, '1.2.3\n');
    await assert.rejects(publish({...env, CI_COMMIT_TAG: 'v1.3.0'}, root, execute, inspectManifest), /differs/);
    assert(!calls.some(call => call[0] === 'docker'));
    wrongWizard = true;
    await assert.rejects(publish(env, root, execute, inspectManifest), /identity/);
    assert(!calls.some(call => call.some(argument => argument === 'docker.io')), 'Hub login waits until both runtime identities pass');
    assert(!fs.existsSync(privateAuth));
    wrongWizard = false; wrongPlatform = true;
    await assert.rejects(publish(env, root, execute, inspectManifest), /platform/);
    wrongPlatform = false;
    calls.length = 0;
    disconnectAfterCommit = true;
    const receipt = await publish(env, root, execute, inspectManifest);
    assert.equal(receipt.controller.reference, env.DOCKERHUB_REPOSITORY + '@' + id('7'));
    assert.equal(receipt.wizard.reference, env.DOCKERHUB_WIZARD_REPOSITORY + '@' + id('8'));
    assert.equal(receipt.wizard.sourceRevision, wizard);
    assert.equal(receipt.controller.imageId, id('1'), 'classic Docker IDs may identify image config');
    assert.equal(receipt.controller.configDigest, id('1'));
    assert.notEqual(receipt.controller.reference.split('@')[1], receipt.controller.imageId);
    assert.deepEqual(receipt.tags, ['sha-' + sha + '-job-20', 'v1.2.3']);
    assert.equal(receipt.versionTag, null, 'default branch remains distinguishable from a protected tag pipeline');
    for (const role of ['controller', 'wizard']) {
      const reference = receipt[role].reference.split('@');
      assert.equal(published.get(reference[0] + ':v1.2.3').digest, reference[1]);
    }
    assert(!fs.existsSync(privateAuth), 'private authentication is removed after success');
    assert(!calls.some(call => call.includes('build')), 'neither accepted image is rebuilt');
    assert(!calls.flat().includes(env.DOCKERHUB_TOKEN), 'token never occurs in process arguments');
    const bytes = fs.readFileSync(path.join(root, 'test-results/dockerhub/release.json'));
    assert.equal(fs.readFileSync(path.join(root, 'test-results/dockerhub/release.json.sha256'), 'utf8'), hash(bytes) + '  release.json\n');
    calls.length = 0;
    await publish(env, root, execute, inspectManifest);
    assert(!calls.some(call => call[1] === 'push'), 'identical immutable aliases are reused');
    // A later tag pipeline rebuilds the same source with another job label.
    // Distinct tested attempts necessarily have different image IDs/digests.
    const tagProof = {...proof,evidence:{...proof.evidence,guidedPreview:guided.proof(id('a'))}, images: {...proof.images, candidate: id('9'), wizard: id('a')}};
    activeRelease = {...released, pipelineId: 11, candidateJobId: 21,
      imageId: id('9'), wizardImageId: id('a'),
      registryReference: env.CI_REGISTRY_IMAGE + '/successor@' + id('b'),
      wizardRegistryReference: env.CI_REGISTRY_IMAGE + '/successor-wizard@' + id('c'),
      candidateEvidenceSha256: hash(JSON.stringify(tagProof))};
    fs.writeFileSync(path.join(artifacts, 'candidate-results.json'), JSON.stringify(tagProof));
    writeRelease(activeRelease);
    const tagEnv = {...env, CI_PIPELINE_ID: '11', CI_COMMIT_TAG: 'v1.2.3', CI_COMMIT_BRANCH: undefined};
    await assert.rejects(publish(tagEnv, root, execute, inspectManifest), /existing Docker Hub/);
    // A fresh repository pair still supports the original protected tag workflow.
    const tagReceipt = await publish({...tagEnv, DOCKERHUB_REPOSITORY: 'other/system', DOCKERHUB_WIZARD_REPOSITORY: 'other/wizard'}, root, execute, inspectManifest);
    assert(calls.some(call => call.join(' ') === 'git merge-base --is-ancestor HEAD FETCH_HEAD'));
    assert.deepEqual(tagReceipt.tags, ['sha-' + sha + '-job-21', 'v1.2.3']);
    assert.equal(published.get('other/system:v1.2.3').digest, id('b'));
    assert.equal(published.get(env.DOCKERHUB_REPOSITORY + ':v1.2.3').digest, id('7'));
    assert.equal(published.get(env.DOCKERHUB_REPOSITORY + ':sha-' + sha + '-job-20').digest, id('7'),
      'the original default-branch attempt remains unchanged');
    activeRelease = released;
    writeRelease(released);
    fs.writeFileSync(path.join(artifacts, 'candidate-results.json'), JSON.stringify(proof));
    await assert.rejects(publish({...env, DOCKERHUB_REPOSITORY: 'other/system', DOCKERHUB_WIZARD_REPOSITORY: 'other/wizard', CI_COMMIT_TAG: 'v1.2.3', CI_COMMIT_BRANCH: undefined}, root, execute, inspectManifest),
      /existing Docker Hub/, 'a released version cannot be retargeted to another accepted attempt');

    // Docker's containerd store can identify images by their manifest digest.
    // The config digest remains different; both local IDs still match the CI
    // evidence, and anonymous acceptance must compare the accepted manifest.
    const modernProof = {...proof,evidence:{...proof.evidence,guidedPreview:guided.proof(id('8'))}, images: {...proof.images, candidate: id('7'), wizard: id('8')}};
    activeRelease = {...released, imageId: id('7'), wizardImageId: id('8'),
      candidateEvidenceSha256: hash(JSON.stringify(modernProof))};
    fs.writeFileSync(path.join(artifacts, 'candidate-results.json'), JSON.stringify(modernProof));
    writeRelease(activeRelease);
    published.clear();
    fs.rmSync(path.join(root, 'test-results/dockerhub'), {recursive: true, force: true});
    calls.length = 0; failWizardPushOnce = true;
    await assert.rejects(publish(env, root, execute, inspectManifest), /wizard-push-failure/);
    assert.equal(published.get(env.DOCKERHUB_REPOSITORY + ':sha-' + sha + '-job-20').digest, id('7'));
    assert(!published.has(env.DOCKERHUB_WIZARD_REPOSITORY + ':sha-' + sha + '-job-20'));
    assert(!fs.existsSync(path.join(root, 'test-results/dockerhub/release.json')),
      'partial publication must not produce a complete release receipt');
    assert(!fs.existsSync(privateAuth), 'partial publication removes private authentication');
    calls.length = 0;
    const modernReceipt = await publish(env, root, execute, inspectManifest);
    assert.equal(modernReceipt.controller.imageId, id('7'));
    assert.equal(modernReceipt.controller.configDigest, id('1'));
    assert.equal(modernReceipt.wizard.imageId, id('8'));
    assert.equal(modernReceipt.wizard.configDigest, id('3'));
    assert.notEqual(modernReceipt.controller.imageId, modernReceipt.controller.configDigest);
    assert.deepEqual(calls.filter(call => call[1] === 'push').map(call => call[2]),
      [env.DOCKERHUB_WIZARD_REPOSITORY + ':sha-' + sha + '-job-20', env.DOCKERHUB_WIZARD_REPOSITORY + ':v1.2.3'],
      'retry reuses the already published controller and finishes the missing Wizard');
    calls.length = 0;
    await publish(env, root, execute, inspectManifest);
    assert(!calls.some(call => call[1] === 'push'), 'completed containerd publication is also idempotent');

    published.clear(); wrongAnonymousDigest = true;
    await assert.rejects(publish(env, root, execute, inspectManifest), /Anonymous Docker Hub acceptance/,
      'a wrong public manifest is rejected even when its config digest matches');
    wrongAnonymousDigest = false;
    published.set(env.DOCKERHUB_REPOSITORY + ':sha-' + sha + '-job-20', {digest: id('9'), configDigest: id('1')});
    calls.length = 0;
    await assert.rejects(publish(env, root, execute, inspectManifest), /existing Docker Hub/);
    assert.equal(calls.filter(call => call[0] === 'docker').length, 0, 'conflicting tags fail before registry login');
    published.clear(); pushFails = true;
    await assert.rejects(publish(env, root, execute, inspectManifest), /push-failure/);
    assert(!fs.existsSync(privateAuth), 'private authentication is removed after failed pushes');
    pushFails = false; conflictOnRecheck = true;
    calls.length = 0;
    await assert.rejects(publish(env, root, execute, inspectManifest), /changed during/);
    assert(!calls.some(call => call[1] === 'push'), 'a changed tag is not deliberately replaced');
    assert(!fs.existsSync(privateAuth));
    conflictOnRecheck = false;

    const commitTag = ':sha-' + sha + '-job-20';
    const versionTag = ':v1.2.3';
    const controllerCommit = env.DOCKERHUB_REPOSITORY + commitTag;
    const controllerVersion = env.DOCKERHUB_REPOSITORY + versionTag;
    const wizardCommit = env.DOCKERHUB_WIZARD_REPOSITORY + commitTag;
    const wizardVersion = env.DOCKERHUB_WIZARD_REPOSITORY + versionTag;
    const removals = () => calls.filter(call => call.slice(0, 3).join(' ') === 'docker image rm').map(call => call[3]);
    const lostTagReply = Error('fixture-tag-reply-lost-after-creation');
    localAliases.set(controllerCommit, activeRelease.imageId);
    afterTag = reference => { if (reference === controllerVersion) throw lostTagReply; };
    calls.length = 0;
    await assert.rejects(publish(env, root, execute, inspectManifest), error => error === lostTagReply);
    assert.deepEqual(removals(), [controllerVersion], 'a tag created before lost acknowledgment is still reclaimed');
    assert.deepEqual([...localAliases], [[controllerCommit, activeRelease.imageId]], 'preexisting same-ID alias is preserved');
    assert(!published.has(controllerVersion), 'a failed tag acknowledgment stops its push');
    assert(!fs.existsSync(privateAuth));
    afterTag = undefined;
    published.clear();
    localAliases.clear();

    const primary = Error('fixture-wizard-push-connection-lost');
    beforePush = reference => {
      if (reference !== wizardVersion) return;
      localAliases.set(wizardVersion, id('f'));
      throw primary;
    };
    const removeAttempts = new Map();
    removeAlias = (reference, apply) => {
      const attempt = (removeAttempts.get(reference) || 0) + 1;
      removeAttempts.set(reference, attempt);
      if (reference === controllerVersion && attempt === 1) throw Error('fixture-remove-disconnected-before-delete');
      apply();
      if (reference === wizardCommit) throw Error('fixture-remove-reply-lost-after-delete');
    };
    calls.length = 0;
    fs.rmSync(path.join(root, 'test-results/dockerhub'), {recursive: true, force: true});
    await assert.rejects(publish(env, root, execute, inspectManifest), error => {
      assert(error instanceof AggregateError);
      assert.equal(error.cause, primary);
      assert.equal(error.errors[0], primary);
      assert.deepEqual(error.errors.slice(1).map(item => item.message), ['public-publication-alias-cleanup-ownership-changed']);
      return true;
    });
    assert.deepEqual(removals(), [wizardCommit, controllerVersion, controllerVersion, controllerCommit],
      'unchanged aliases get one retry and lost removals are recognized by readback');
    const firstRemove = calls.findIndex(call => call.join(' ') === 'docker image rm ' + controllerVersion);
    assert.deepEqual(calls.slice(firstRemove + 1, firstRemove + 4).map(call => call[2]), ['ls', 'inspect', 'rm'],
      'cleanup verifies the alias again before its bounded retry');
    assert.deepEqual([...localAliases], [[wizardVersion, id('f')]], 'a changed alias is preserved');
    assert(!fs.existsSync(privateAuth), 'credential cleanup still runs after an alias ownership failure');
    assert(!fs.existsSync(path.join(root, 'test-results/dockerhub/release.json')));
    beforePush = undefined;
    removeAlias = undefined;
    await assert.rejects(publish(env, root, execute, inspectManifest), /unrelated local image alias/);
    assert(!published.has(wizardVersion), 'a retry cannot push a preexisting unrelated alias');
    assert.deepEqual([...localAliases], [[wizardVersion, id('f')]]);

    localAliases.clear();
    calls.length = 0;
    const nativeRm = fs.rmSync;
    fs.rmSync = (target, options) => {
      if (target === privateAuth) throw Error('fixture-auth-delete-failure');
      return nativeRm(target, options);
    };
    try {
      await assert.rejects(publish(env, root, execute, inspectManifest), error => {
        assert(error instanceof AggregateError);
        assert.deepEqual(error.errors.map(item => item.message), ['public-publication-auth-cleanup-failed']);
        return true;
      });
      assert.deepEqual(removals(), [wizardVersion], 'auth deletion failure cannot skip alias cleanup');
      assert.deepEqual([...localAliases], []);
    } finally {
      fs.rmSync = nativeRm;
      nativeRm(privateAuth, {recursive: true, force: true});
    }

    published.clear();
    calls.length = 0;
    const lostManifestReply = Error('fixture-anonymous-manifest-reply-lost');
    const removeRefused = Error('fixture-remove-refused');
    removeAlias = (reference, apply) => {
      if (reference === controllerVersion) throw removeRefused;
      apply();
    };
    const failReadback = async (repository, selector) => {
      if (selector === id('7')) throw lostManifestReply;
      return inspectManifest(repository, selector);
    };
    await assert.rejects(publish(env, root, execute, failReadback), error => {
      assert(error instanceof AggregateError);
      assert.equal(error.cause, lostManifestReply);
      assert.equal(error.errors[0], lostManifestReply);
      assert.equal(error.errors[1].message, 'public-publication-alias-cleanup-incomplete');
      assert.equal(error.errors[1].cause, removeRefused);
      return true;
    });
    assert.deepEqual(removals(), [controllerVersion, controllerVersion, controllerCommit],
      'a persistent deletion failure stops at the retry bound and remaining aliases are still attempted');
    assert.deepEqual([...localAliases], [[controllerVersion, activeRelease.imageId]]);
    assert(!fs.existsSync(privateAuth));
  } finally { fs.rmSync(root, {recursive: true, force: true}); }

  const raw = Buffer.from(JSON.stringify({schemaVersion: 2,
    mediaType: 'application/vnd.docker.distribution.manifest.v2+json', config: {digest: id('1')}, layers: []}));
  const requests = [];
  const request = async (url, options) => {
    requests.push([url, options]);
    if (url.startsWith('https://auth.docker.io/')) return {ok: true, json: async () => ({token: 'anonymous'})};
    return {ok: true, status: 200, arrayBuffer: async () => raw,
      headers: {get: () => 'sha256:' + hash(raw)}};
  };
  assert.deepEqual(await manifest('fixture/system', 'sha-' + sha, request), {digest: 'sha256:' + hash(raw), configDigest: id('1')});
  assert(requests[1][1].headers.Authorization === 'Bearer anonymous');
  assert(!requests.flat().includes(env.DOCKERHUB_TOKEN));
  assert.equal(await manifest('fixture/system', 'missing', async (url, options) =>
    url.startsWith('https://auth.docker.io/') ? request(url, options) : {status: 404}), null);
  await assert.rejects(manifest('fixture/private', 'tag', async (url, options) =>
    url.startsWith('https://auth.docker.io/') ? request(url, options) : {status: 401}), /anonymous/);
  await assert.rejects(manifest('fixture/system', 'tag', async (url, options) =>
    url.startsWith('https://auth.docker.io/') ? request(url, options) :
      {ok: true, status: 200, arrayBuffer: async () => raw, headers: {get: () => id('9')}}), /verified single-platform/);
  const changedConfig = Buffer.from(JSON.stringify({...JSON.parse(raw), config: {digest: id('2')}}));
  await assert.rejects(manifest('fixture/system', 'tag', async (url, options) =>
    url.startsWith('https://auth.docker.io/') ? request(url, options) :
      {ok: true, status: 200, arrayBuffer: async () => changedConfig,
        headers: {get: () => 'sha256:' + hash(raw)}}), /verified single-platform/,
  'changing config changes the manifest hash even when the registry repeats the original header');
  console.log('Docker Hub publication: protected source, exact accepted images, classic/containerd identities, partial retries, immutable tags, no rebuild, public manifest verification and credential cleanup passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
