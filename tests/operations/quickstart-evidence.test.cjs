'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { hash, integrity } = require('../../apps/bootstrapper/dist/modules/release/npmIdentity');
const { freshQuickstartStage, requireQuickstartEvidence } = require('../../apps/bootstrapper/dist/modules/release/quickstartEvidence');

for (const [version, layoutCheck, otherLayoutCheck] of [
  ['2.1.0', 'releasedLayoutRefused', 'releasedLayoutCompatible'],
  ['2.1.1', 'releasedLayoutCompatible', 'releasedLayoutRefused'],
  ['2.2.0', 'releasedLayoutCompatible', 'releasedLayoutRefused'],
]) test(version + ' fresh first access and the recovered host handoff use the same source, package, images and CI attempt', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quickstart-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = { sourceRevision: 'a'.repeat(40), sourceTree: 'b'.repeat(40),
    sourceLayout: 'system-monorepo-v2', wizardSourceTree: 'c'.repeat(40) };
  const identity = { projectId: 3, pipelineId: 21, candidateJobId: 26 };
  const image = (value) => 'sha256:' + value.repeat(64);
  const images = { candidate: image('d'), wizard: image('e') };
  const bytes = Buffer.from('archive produced by the separate package job');
  const archive = { format: 'system-cli-source-v1', name: '@systembootstrapper/cli', version,
    sourceRevision: source.sourceRevision, sourceTree: source.sourceTree, pipelineId: identity.pipelineId,
    packageJobId: 23, filename: 'systembootstrapper-cli-' + version + '.tgz', sha256: hash(bytes), integrity: integrity(bytes) };
  const packageDirectory = path.join(root, 'test-results/npm-package');
  fs.mkdirSync(packageDirectory, { recursive: true });
  fs.writeFileSync(path.join(packageDirectory, 'receipt.json'), JSON.stringify(archive));
  fs.writeFileSync(path.join(packageDirectory, archive.filename), bytes);
  const originalId = 'a'.repeat(24), restoredId = 'b'.repeat(24);
  const install = { format: 'system-quickstart-native-v1', runId: originalId, version, ...source,
    pipelineId: identity.pipelineId, candidateJobId: identity.candidateJobId, packageSha256: archive.sha256,
    packageJobId: archive.packageJobId, controllerImageId: images.candidate, wizardImageId: images.wizard,
    controllerManifestDigest: image('1'), wizardManifestDigest: image('2'),
    firstAccess: true, noBuild: true, isolatedRegistry: true, storageSelected: true, cleanupVerified: true };
  const handoff = { sourceRevision: source.sourceRevision, packageSha256: archive.sha256,
    pipelineId: archive.pipelineId, packageJobId: archive.packageJobId, [layoutCheck]: true,
    checkoutHydrated: true, freshSelectionVerified: true };
  const original = { runId: originalId, ...source, ciIdentity: identity, images, fullAcceptance: true,
    results: [{ name: freshQuickstartStage, status: 'passed' }],
    evidence: { gitlabUpgrade: {}, freshQuickstart: install, recovery: { runId: restoredId } } };
  const restored = { ...original, runId: restoredId, guidedPreviewReceipt: original, results: [],
    evidence: { gitlabUpgrade: {}, prebuiltLayout: handoff } };
  const resultDirectory = path.join(root, 'test-results/e2e', originalId);
  fs.mkdirSync(resultDirectory, { recursive: true });
  const verify = (host = original, final = restored) => {
    fs.writeFileSync(path.join(resultDirectory, 'results.json'), JSON.stringify(host));
    requireQuickstartEvidence(root, source, identity, final, version);
  };
  verify();
  for (const patch of [{ results: [] }, { results: [...original.results, ...original.results] },
    { results: [{ name: freshQuickstartStage, status: 'failed' }] },
    { evidence: { ...original.evidence, freshQuickstart: undefined } },
    { evidence: { ...original.evidence, recovery: { runId: 'c'.repeat(24) } } },
    { ciIdentity: { ...identity, candidateJobId: 27 } }]) {
    assert.throws(() => verify({ ...original, ...patch }));
  }
  for (const [key, value] of Object.entries({ firstAccess: false, storageSelected: false, noBuild: false,
    isolatedRegistry: false, cleanupVerified: false, sourceRevision: 'd'.repeat(40), sourceTree: 'd'.repeat(40),
    sourceLayout: 'system-monorepo-v1', wizardSourceTree: 'd'.repeat(40), pipelineId: 22, packageJobId: 24,
    candidateJobId: 25, packageSha256: '0'.repeat(64), version: '2.0.1', runId: restoredId,
    controllerManifestDigest: undefined, wizardManifestDigest: image('1'), controllerImageId: image('3'), wizardImageId: image('4') })) {
    const freshQuickstart = { ...install, [key]: value };
    assert.throws(() => verify({ ...original, evidence: { ...original.evidence, freshQuickstart } }), key);
  }
  for (const [key, value] of Object.entries({ packageSha256: '0'.repeat(64), packageJobId: 24, pipelineId: 22,
    sourceRevision: '0'.repeat(40), [layoutCheck]: false, [otherLayoutCheck]: true, checkoutHydrated: false, freshSelectionVerified: false })) {
    assert.throws(() => verify(original, { ...restored, evidence: { ...restored.evidence,
      prebuiltLayout: { ...handoff, [key]: value } } }), key);
  }
  assert.throws(() => verify(original, { ...restored, images: { ...images, wizard: image('0') } }));
  assert.throws(() => verify(original, { ...restored, guidedPreviewReceipt: undefined }));
  assert.throws(() => verify({ ...original, results: [] }, { ...restored, results: original.results,
    evidence: { ...restored.evidence, freshQuickstart: install } }));
  fs.writeFileSync(path.join(packageDirectory, archive.filename), 'substituted');
  assert.throws(() => verify(), /CLI artifact differs/);
  fs.rmSync(packageDirectory, { recursive: true });
  assert.throws(() => verify());
  requireQuickstartEvidence(root, source, identity, restored, '2.0.1');
});
