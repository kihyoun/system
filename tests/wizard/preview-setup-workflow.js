'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-beta-setup-'));
process.env.SYSTEM_CONFIG_DIR = root;
process.env.SYSTEM_WIZARD_ENVIRONMENT_IMAGE = 'sha256:' + 'f'.repeat(64);
const bootstrap = require('../../apps/bootstrapper/dist/modules/project-workflow/projectWorkflow');
const controller = require('../../apps/bootstrapper/dist/common/runtime/controllerVersion');
const logo = require('../../apps/bootstrapper/dist/common/configurationSignature').default.textLogo;
const config = path.join(root, '.projects.env/.wizard.env'), main = path.join(root, '.docker.env');
fs.mkdirSync(path.dirname(config));
const receipt = {defaultProject: true, template: 'wizard', state: 'complete', operation: '1'.repeat(48), namespaceId: 1,
  repository: {id: 1, namespaceId: 1, path: 'operators/wizard', defaultBranch: 'master', ciPath: '.system-bootstrapper/ci.yml', systemProject: true},
  wizardWorkflow: {sourceRevision: 'c'.repeat(40), importCommit: 'd'.repeat(40)}};
bootstrap.writeReceipt(config, logo, receipt);
fs.writeFileSync(main, logo + "GITLAB_HOST='gitlab.example.test'\nGITLAB_REGISTRY_URL='https://registry.example.test'\n");
const originalMain = fs.readFileSync(main, 'utf8');
const desired = {version: 2, namespace: 'team', wizard: {mode: 'existing', project: 'system', origin: ''},
  review: {enabled: false, host: '', ssl: '', sslKey: ''}, beta: {enabled: true, host: 'beta.example.test', ssl: '/ssl/beta/cert', sslKey: '/ssl/beta/key'}};
let checks = 0, failTls = false, sourceId = 7, sourceNamespace = 2, missingSource = false;
let controllerReads = 0, running = null;
controller.runningControllerIdentity = () => { controllerReads++; return running; };
const preflightEnvironment = async value => {
  assert.equal(value.review.enabled, false); checks++;
  if (failTls) throw Error('TLS fixture refusal');
  return value;
};
bootstrap.rails = async input => {
  assert.equal(input.action, 'preview-setup-preflight', 'setup must not mutate projects or start a build');
  assert.equal(input.systemSource, true);
  assert.equal(input.namespace, 'team');
  return {namespaceId: 2, projects: missingSource ? [] : [{id: sourceId, path: 'team/system', namespaceId: sourceNamespace,
    defaultBranch: 'main', sourceRevision: 'a'.repeat(40), sourceLayout: 'system-monorepo-v2', wizardSourceTree: 'b'.repeat(40)}]};
};
const nativeSetup = require('../../apps/bootstrapper/dist/modules/project-workflow/previewSetup');
const setup = {...nativeSetup, preflightPreviewSetup: input => nativeSetup.preflightPreviewSetup(input, preflightEnvironment), applyPreviewSetup: input => nativeSetup.applyPreviewSetup(input, preflightEnvironment)};
const wait = async job => {while (job.state === 'running') await new Promise(resolve => setTimeout(resolve, 5)); return job;};
(async () => {
  try {
    await assert.rejects(() => setup.preflightPreviewSetup({settings: {...desired, version: 1}}), /Explicitly migrate/);
    for (const input of [null, [], {settings: 7}]) {
      await assert.rejects(() => setup.preflightPreviewSetup(input), /Explicitly migrate/);
    }
    assert.throws(() => setup.applyPreviewSetup({settings: desired, previewHash: 7}), /Refresh Beta preflight/);
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired, extra: true}), /Provide desired Beta settings/);
    const legacy = path.join(root, 'preview-setup.json');
    fs.writeFileSync(legacy, JSON.stringify({operation: 7}));
    assert.throws(() => setup.previewSetupStatus(), /setup status is unavailable/);
    fs.writeFileSync(legacy, JSON.stringify({operation: 'retained-old-operation', uncertain: true}));
    assert.equal(setup.previewSetupStatus().operation, 'retained-old-operation');
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /unfinished legacy setup/);
    fs.unlinkSync(legacy);
    const before = fs.readFileSync(config, 'utf8');
    missingSource = true;
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /Shared source identity/);
    assert.equal(fs.readFileSync(config, 'utf8'), before); missingSource = false;
    sourceNamespace = 1;
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /selected namespace changed/);
    sourceNamespace = 2;
    const plan = await setup.preflightPreviewSetup({settings: desired});
    assert.equal(fs.readFileSync(config, 'utf8'), before);
    failTls = true; await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /TLS/); failTls = false;
    sourceId = 8;
    const stale = await wait(setup.applyPreviewSetup({settings: desired, previewHash: plan.previewHash}));
    assert.equal(stale.state, 'failed'); assert.equal(fs.readFileSync(config, 'utf8'), before); sourceId = 7;
    assert.equal(controllerReads, 0, 'An explicit immutable selector preserves the operator-selected helper');
    process.env.SYSTEM_WIZARD_ENVIRONMENT_IMAGE = 'system-bootstrapper:latest';
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /immutable System helper/);
    assert.equal(controllerReads, 0, 'An invalid explicit selector cannot fall back');
    process.env.SYSTEM_WIZARD_ENVIRONMENT_IMAGE = '';
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /immutable System helper/);
    const installed = {containerId: '4'.repeat(64), imageId: 'sha256:' + '5'.repeat(64), version: '2.1.1'};
    running = installed;
    process.env.SYSTEM_WIZARD_CANONICAL_CONTROLLER = 'different-controller';
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /canonical controller/);
    delete process.env.SYSTEM_WIZARD_CANONICAL_CONTROLLER;
    const installedPlan = await setup.preflightPreviewSetup({settings: desired});
    running = {...installed, containerId: '6'.repeat(64)};
    const replaced = await wait(setup.applyPreviewSetup({settings: desired, previewHash: installedPlan.previewHash}));
    assert.equal(replaced.state, 'failed');
    assert.equal(fs.readFileSync(config, 'utf8'), before);
    running = installed;
    const result = await wait(setup.applyPreviewSetup({settings: desired, previewHash: installedPlan.previewHash}));
    assert.equal(result.state, 'complete', result.message);
    const current = bootstrap.readReceipt(fs.readFileSync(config, 'utf8'));
    assert.deepEqual(current.repository, receipt.repository);
    assert.equal(current.wizardWorkflow.importCommit, receipt.wizardWorkflow.importCommit);
    assert.equal(current.wizardWorkflow.environments.systemSource.id, 7);
    assert.equal(current.wizardWorkflow.environments.helperImage, installed.imageId);
    assert.equal(current.wizardWorkflow.environments.systemSource.namespaceId, 2);
    assert.equal(current.wizardWorkflow.environments.sourceLayout, 'system-monorepo-v2');
    assert.equal(current.wizardWorkflow.environments.systemSource.wizardSourceTree, 'b'.repeat(40));
    assert.equal(current.wizardWorkflow.environments.settings.review.enabled, false);
    assert.equal(current.wizardWorkflow.environments.activationCommit, 'a'.repeat(40));
    assert.equal(setup.previewSetupStatus().previewUrl, 'https://beta.example.test');
    assert.equal(fs.readFileSync(main, 'utf8'), originalMain);
    current.wizardWorkflow.environments.deployments.review = {tombstone: {projectId: 1}};
    bootstrap.writeReceipt(config, logo, current);
    await assert.rejects(() => setup.preflightPreviewSetup({settings: desired}), /clean exactly owned/);
    delete current.wizardWorkflow.environments.settings;
    bootstrap.writeReceipt(config, logo, current);
    assert.throws(() => setup.previewSetupStatus(), /Invalid stored environment state/);
    assert(checks >= 4);
    console.log('System Beta setup: no Review host/build, TLS rejection, fresh source binding, inert legacy intent, owned cleanup boundary and preserved repository/history/Production passed.');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
})().catch(error => {console.error(error);process.exitCode=1;});
