'use strict';
const assert = require('assert');
const {betaBindingForRequest, environmentHash, validate, sha} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const {plan} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaPlan');
const {request} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaSession');
const {parse} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/environmentRuntime');
const {verifySystemBetaBackupBinding} = require('../../apps/bootstrapper/dist/modules/storage/systemBetaBackupBinding');
const logo = require('../../apps/bootstrapper/dist/common/configurationSignature').default.textLogo;
const state = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const copy = value => JSON.parse(JSON.stringify(value));
const operation = 'a'.repeat(48), sourceCommit = 'b'.repeat(40), wizardSourceTree = 'c'.repeat(40);
const environment = {version: 1, phase: 'ready', managementMode: 'source-primary', operation,
  helperImage: 'sha256:' + 'd'.repeat(64), controller: 'system_bootstrapper_1', settings: {beta: {enabled: true}},
  deployments: {beta: {lastPipelineId: 3}}, historicalDeployments: [{operation: 'old'}]};
const context = {receipt: {repository: {id: 5, namespaceId: 6, path: 'example/wizard', defaultBranch: 'master'},
  wizardWorkflow: {environments: environment}}, contentHash: 'configuration-hash', systemBetaBindingHash: sha('')};
const input = {operation, projectId: 4, projectPath: 'example/system', namespaceId: 6, defaultBranch: 'master', mrIid: 0,
  pipelineId: 140, sourceCommit, candidateJobId: 806, helperImage: 'sha256:' + 'e'.repeat(64),
  wizardImageId: 'sha256:' + 'f'.repeat(64), wizardImageRef: 'registry.example.test/example/system/successor-wizard@sha256:' + '1'.repeat(64), wizardSourceTree};
const binding = {version: 2, sourceLayout: 'system-monorepo-v1', ...input, wizardProjectId: 5, wizardProjectPath: 'example/wizard', wizardDefaultBranch: 'master',
  environmentHash: environmentHash(environment)};
const env = {CI_PROJECT_ID: '4', CI_PIPELINE_ID: '140', CI_JOB_ID: '808', CI_COMMIT_SHA: sourceCommit,
  SYSTEM_BETA_OPERATION: operation};
(async () => {
  const selected = request('deploy', env);
  assert.equal(selected.delivery, 'system'); assert.equal(validate(binding, context, selected), binding);
  for (const [key, value] of Object.entries({projectId: 5, mrIid: 20, pipelineId: 141, sourceCommit: '0'.repeat(40), delivery: undefined, kind: 'review'}))
    assert.throws(() => validate(binding, context, {...selected, [key]: value}));
  for (const [key, value] of Object.entries({helperImage: 'latest', wizardSourceTree: '../master', projectPath: '../system', namespaceId: 7, wizardProjectId: 4}))
    assert.throws(() => validate({...binding, [key]: value}, context));
  const changed = copy(environment); changed.deployments.beta.active = {generation: 'new'}; changed.historicalDeployments.push({old: true});
  assert.equal(environmentHash(changed), binding.environmentHash, 'Mutable lease data cannot invalidate the retained Stop binding.');
  changed.settings.beta.enabled = false; assert.notEqual(environmentHash(changed), binding.environmentHash);
  const args = ['--action', 'deploy', '--kind', 'beta', '--project', '4', '--pipeline', '140', '--job', '808', '--sha', sourceCommit,
    '--mr', '0', '--operation', operation, '--controller', 'system_bootstrapper_1', '--delivery', 'system'];
  assert.deepEqual(parse(args), selected); assert.throws(() => parse(args.map(v => v === 'beta' ? 'review' : v)));
  assert.throws(() => parse([...args, '--extra', 'value']));
  const image = {Id: input.helperImage, Config: {Labels: {'org.opencontainers.image.revision': sourceCommit, 'org.system-bootstrapper.test-job': '806'}}};
  const fixture = {canonical: async action => {assert.equal(action, 'read'); return copy(context);},
    json: async args => {assert.deepEqual(args, ['image', 'inspect', input.helperImage]); return [copy(image)];}};
  const planned = await plan(fixture, input);
  assert.deepEqual(planned.binding, binding); assert.equal(planned.configurationHash, context.contentHash);
  assert.equal(planned.planHash, (await plan(fixture, input)).planHash);
  const prior = context.contentHash; context.contentHash = 'raced'; assert.notEqual(planned.planHash, (await plan(fixture, input)).planHash); context.contentHash = prior;
  environment.deployments.beta.active = {projectId: 5}; await assert.rejects(() => plan(fixture, input), /Stop and reconcile/);
  delete environment.deployments.beta.active;
  image.Config.Labels['org.system-bootstrapper.test-job'] = 'wrong'; await assert.rejects(() => plan(fixture, input), /selected System candidate/);
  const active = state.record(selected, 'beta.example.test', binding.wizardImageRef);
  assert.throws(() => state.deployPlan({active}, {...active, projectId: 5, pipelineId: 141}), /another project/);
  assert.throws(() => state.stopPlan({active}, {...selected, projectId: 5, action: 'stop'}), /another generation/);
  assert.equal(state.stopPlan({active}, {...selected, action: 'stop'}).slot.tombstone.delivery, 'system');
  const mrContext = copy(context);
  const mrEnvironment = mrContext.receipt.wizardWorkflow.environments;
  Object.assign(mrEnvironment, {
    managementMode: 'system-monorepo',
    sourceLayout: 'system-monorepo-v2',
    systemSource: {id: 4, path: 'example/system', namespaceId: 7, defaultBranch: 'master'},
  });
  const mrInput = {...input, mrIid: 19, namespaceId: 7};
  const mrFixture = {
    canonical: async () => copy(mrContext),
    json: async () => assert.fail('MR candidate image must not supply privileged helper code'),
  };
  const mr = {
    ...binding, ...mrInput, sourceLayout: 'system-monorepo-v2',
    environmentHash: environmentHash(mrEnvironment),
  };
  await assert.rejects(() => plan(mrFixture, mrInput), /manual GitLab deployment job/);
  assert.throws(() => validate({...binding, mrIid: 19}, context), /explicitly configured shared System project/);
  assert.equal(validate(mr, mrContext), mr);
  for (const mrIid of [-1, null, 3.5, '19', Infinity]) {
    await assert.rejects(() => plan(mrFixture, {...mrInput, mrIid}));
  }
  for (const mismatched of [{projectId: 5}, {projectPath: 'another/system'}, {namespaceId: 6}, {defaultBranch: 'main'}]) {
    assert.throws(() => validate({...mr, ...mismatched}, mrContext), /differs from.*configured/);
  }
  const mrRequest = {...selected, mrIid: 19, startedAt: 1000};
  const mrRecord = state.record(mrRequest, active.host, active.imageRef);
  assert.equal(state.labels(mrRecord)['system.wizard.environments.mr'], '19');
  assert.throws(() => state.validRequest({...mrRequest, delivery: undefined}), /Invalid environment job identity/);
  assert.throws(() => state.validRequest({...mrRequest, startedAt: undefined}), /Invalid environment job identity/);
  const activeMr = {...mrRecord, state: 'active', systemBetaBinding: mr};
  const mrSlot = {active: activeMr, lastMergeRequestJob: {startedAt: 1000, jobId: selected.jobId}};
  const competing = state.record({...mrRequest, mrIid: 20, pipelineId: 139, jobId: 805, startedAt: 1001}, active.host, active.imageRef);
  assert.doesNotThrow(() => state.recoveryAllowed(mrSlot, competing));
  assert.equal(state.deployPlan(mrSlot, competing).slot.pending, competing);
  assert.notEqual(activeMr.networkName, competing.networkName, 'Different MRs boot in separately owned networks');
  assert.throws(() => state.recoveryAllowed({...mrSlot, pending: mrRecord}, competing), /requires reconciliation/);
  const priorClick = {...competing, startedAt: 999, pipelineId: 141};
  assert.throws(() => state.deployPlan(mrSlot, priorClick), /Stale deployment/);
  assert.throws(() => state.recoveryAllowed(mrSlot, priorClick), /Stale/);
  assert.throws(() => state.deployPlan(mrSlot, {...active, pipelineId: 141}), /leased by another candidate/);
  assert.throws(() => state.deployPlan(mrSlot, {...competing, operation: '0'.repeat(48)}), /leased by another candidate/);
  assert.throws(() => state.deployPlan(mrSlot, {...competing, projectId: 21}), /another project/);
  const revalidated = state.deployPlan(mrSlot, {...activeMr, startedAt: 1100, jobId: 809});
  assert.equal(revalidated.noop, true);
  assert.deepEqual(revalidated.slot.lastMergeRequestJob, {startedAt: 1100, jobId: 809});
  assert.throws(() => state.deployPlan(revalidated.slot, competing), /Stale deployment/);
  const tieWinner = {...competing, startedAt: 1000, jobId: 808 + 1};
  assert.doesNotThrow(() => state.deployPlan(mrSlot, tieWinner));
  assert.throws(() => state.deployPlan(mrSlot, {...tieWinner, jobId: 808 - 1}), /Stale/);
  const stop = {...mrRequest, action: 'stop', startedAt: 1200, jobId: 811};
  assert.throws(() => state.stopPlan(mrSlot, {...stop, mrIid: 20}), /another generation/);
  assert.throws(() => state.stopPlan(mrSlot, {...stop, pipelineId: 141}), /another generation/);
  assert.throws(() => state.stopPlan(mrSlot, {...stop, startedAt: 999}), /another generation/);
  assert.throws(() => betaBindingForRequest({...mrContext, systemBetaBinding: mr}, stop), /owned merge request Beta deployment/);
  mrEnvironment.deployments.beta = mrSlot;
  assert.equal(betaBindingForRequest(mrContext, stop), mr, 'The active binding can authorize Stop without a sidecar');
  assert.throws(() => betaBindingForRequest(mrContext, {...stop, mrIid: 20}), /owned merge request Beta deployment/);
  const stopped = state.stopPlan(mrSlot, stop);
  assert.equal(stopped.active, activeMr);
  assert.equal(state.stopPlan(stopped.slot, stop).noop, true);
  assert.throws(() => state.deployPlan(stopped.slot, competing), /Stale deployment/);
  assert.doesNotThrow(() => state.deployPlan(stopped.slot, {...competing, startedAt: 1201}));
  mrEnvironment.deployments.beta = stopped.slot;
  assert.equal(betaBindingForRequest(mrContext, stop), mr, 'Exact stopped binding survives a retry');
  const mrReceipt = {
    ...mrContext.receipt, defaultProject: true, template: 'wizard', state: 'complete',
    repository: {...mrContext.receipt.repository, systemProject: true, ciPath: '.system-bootstrapper/ci.yml'},
  };
  const wizardBytes = Buffer.from(logo + '\n# BOOTSTRAPPER_PROJECT=' + Buffer.from(JSON.stringify(mrReceipt)).toString('base64') + '\n');
  const fallback = {...mr, mrIid: 0};
  const content = JSON.stringify(fallback, null, 2) + '\n';
  const retained = verifySystemBetaBackupBinding({content, sha256: sha(content)}, wizardBytes);
  assert.equal(retained.binding.content, content);
  assert.deepEqual(betaBindingForRequest({...mrContext, receipt: retained.receipt}, stop), mr);
  const mrSidecar = JSON.stringify(mr);
  assert.throws(() => verifySystemBetaBackupBinding({content: mrSidecar, sha256: sha(mrSidecar)}, wizardBytes), /invalid-system-beta-backup-binding/);
  const wrongNamespace = JSON.stringify({...fallback, namespaceId: 6});
  assert.throws(() => verifySystemBetaBackupBinding({content: wrongNamespace, sha256: sha(wrongNamespace)}, wizardBytes), /invalid-system-beta-backup-binding/);
  console.log('System Beta binding: exact candidate/job ownership, stable Stop identity, reservation races and native/System lease separation passed.');
})().catch(error => {console.error(error); process.exitCode = 1;});
