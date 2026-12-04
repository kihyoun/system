'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {Runtime, parse, canonicalLegacyRecipe} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/environmentRuntime');
const state = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const op = 'a'.repeat(48), sha = 'b'.repeat(40), digest = 'registry.example.test/root/wizard@sha256:' + 'c'.repeat(64);
const request = (pipelineId = 10, jobId = 20, mrIid = 1, action = 'deploy', kind = 'review') =>
  ({action, kind, projectId: 1, pipelineId, jobId, mrIid, sourceCommit: sha, operation: op});
const setting = {enabled: true, host: 'review.example.test', domainMode: 2,
  ssl: '/ssl/live/reviews/fullchain.pem', sslKey: '/ssl/live/reviews/privkey.pem'};
class Fixture extends Runtime {
  constructor(initial = request()) {
    super(initial, {root: fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-environment-fixture-'))});
    this.context = {contentHash: 'fixture'};
    this.environment = {deployments: {}}; this.setting = setting;
    this.containers = new Map(); this.networks = new Map(); this.events = []; this.reloads = 0; this.saves = 0;
    this.unhealthy = false;
    this.served = {};
  }
  async save(deployments) {
    this.saves++;
    if (this.saves === this.failSave) throw new Error('simulated CAS conflict');
    const slot = deployments[this.request.kind];
    this.events.push('save:' + (slot?.active?.generation || '-') + ':' + !!slot?.pending);
    this.environment.deployments = JSON.parse(JSON.stringify(deployments));
  }
  async inspected(name, type = 'container') { return (type === 'network' ? this.networks : this.containers).get(name) || null; }
  async command(args) {
    this.events.push(args[0] + ':' + args.join(' '));
    if (args[0] === 'image') return 'local-image';
    if (args[0] === 'run') {
      const value = this.slot().pending;
      assert.equal(args[args.indexOf('--name') + 1], value.containerName);
      assert.equal(args[args.indexOf('--network') + 1], value.networkName);
      assert.equal(args.at(-1), value.imageRef);
      this.containers.set(value.containerName, {labels: this.commandLabels(args), running: true,
        networks: {[value.networkName]: {IPAddress: this.nextAddress || '172.28.0.2'}}});
      this.networks.get(value.networkName).containers[value.containerName] = {};
      return 'owned-id';
    }
    if (args[0] === 'rm') {
      if (this.failRemove === args[2]) throw new Error('simulated owned cleanup failure');
      this.containers.delete(args[2]);
      for (const network of this.networks.values()) delete network.containers[args[2]];
      return '';
    }
    if (args[0] === 'network' && args[1] === 'create') {
      const value = this.slot().pending;
      assert.equal(args.at(-1), value.networkName);
      this.networks.set(value.networkName, {labels: this.commandLabels(args), containers: {}}); return '';
    }
    if (args[0] === 'network' && args[1] === 'rm') { this.networks.delete(args[2]); return ''; }
    throw new Error('Unexpected simulated command');
  }
  commandLabels(args) {
    return Object.fromEntries(args.flatMap((arg, index) => arg === '--label' ? [args[index + 1].split('=')] : []));
  }
  async health(value) {
    assert(await this.owned(value), 'Readiness must inspect the owned candidate');
    this.events.push('health:' + value.generation);
    return !this.unhealthy;
  }
  async reload() {
    this.events.push('reload'); this.reloads++;
    if (this.reloads === this.failReload) throw new Error('simulated nginx error');
    this.served[this.request.kind] = this.readFragment(this.request.kind);
  }
  slot() { return this.environment.deployments[this.request.kind] || {}; }
  destroy() { fs.rmSync(this.root, {recursive: true, force: true}); }
}
async function rejects(fn, pattern) { await assert.rejects(fn, pattern); }

async function checkMergeRequestBetaLifecycle() {
  const betaRequest = (pipelineId, jobId, mrIid, startedAt, commit, action = 'deploy') => ({
    ...request(pipelineId, jobId, mrIid, action, 'beta'),
    delivery: 'system',
    startedAt,
    sourceCommit: commit.repeat(40),
  });
  const betaImage = digit => 'registry.example.test/team/system/successor-wizard@sha256:' + digit.repeat(64);
  const first = betaRequest(33, 38, 9, 1000, 'd');
  const second = betaRequest(24, 28, 8, 2000, 'e');
  const failed = betaRequest(43, 48, 10, 3000, 'f');
  const superseded = betaRequest(53, 58, 11, 3500, 'c');
  const fixture = new Fixture(first);
  fixture.setting = {...setting, host: 'beta.example.test'};
  fixture.verify = async () => {
    fixture.events.push('verify:' + fixture.request.jobId);
    if (fixture.request === superseded) {
      throw new Error('Merge request head advanced during candidate startup.');
    }
  };
  const deploy = (selected, imageRef, address) => {
    fixture.request = selected;
    fixture.systemBetaBinding = {wizardImageRef: imageRef, mrIid: selected.mrIid, pipelineId: selected.pipelineId};
    fixture.nextAddress = address;
    return fixture.deploy(fixture.slot(), imageRef);
  };

  try {
    await deploy(first, betaImage('1'), '172.28.0.2');
    const firstOwner = fixture.slot().active;
    assert(fixture.served.beta.includes('http://172.28.0.2:80'));
    assert.equal(firstOwner.systemBetaBinding.wizardImageRef, betaImage('1'));
    fixture.events.length = 0;

    await deploy(second, betaImage('2'), '172.28.1.2');
    const secondOwner = fixture.slot().active;
    const ordered = [
      'health:' + secondOwner.generation,
      'verify:' + second.jobId,
      'reload',
      'save:' + secondOwner.generation + ':false',
      'rm:rm -f ' + firstOwner.containerName,
      'network:network rm ' + firstOwner.networkName,
    ];
    for (const [step, event] of ordered.entries()) {
      const currentIndex = fixture.events.indexOf(event);
      assert(currentIndex >= 0, `Expected ${event}`);
      if (step > 0) {
        assert(currentIndex > fixture.events.indexOf(ordered[step - 1]), `Expected ${event} after ${ordered[step - 1]}`);
      }
    }
    assert.equal(secondOwner.pipelineId, 24, 'A later Play uses the approved candidate even from an older pipeline');
    assert.equal(secondOwner.mrIid, 8);
    assert.deepEqual([...fixture.containers.keys()], [secondOwner.containerName]);
    assert.deepEqual([...fixture.networks.keys()], [secondOwner.networkName]);
    const secondRoute = fixture.served.beta;
    assert(secondRoute.includes('http://172.28.1.2:80'));

    fixture.request = {...first, action: 'stop', startedAt: 2500};
    fixture.events.length = 0;
    await rejects(() => fixture.stop(fixture.slot()), /Stale stop/);
    assert.deepEqual(fixture.events, []);
    assert.equal(fixture.served.beta, secondRoute);

    fixture.unhealthy = true;
    await rejects(() => deploy(failed, betaImage('3'), '172.28.2.2'), /Candidate did not become healthy/);
    assert(!fixture.events.includes('reload'), 'Failed readiness must not switch the live route');
    assert.equal(fixture.served.beta, secondRoute);
    assert.deepEqual(fixture.slot().active, secondOwner);
    assert.equal(fixture.slot().pending, null);
    assert.deepEqual([...fixture.containers.keys()], [secondOwner.containerName]);
    assert.deepEqual([...fixture.networks.keys()], [secondOwner.networkName]);

    fixture.unhealthy = false;
    fixture.events.length = 0;
    await rejects(() => deploy(superseded, betaImage('4'), '172.28.3.2'), /head advanced/);
    assert(fixture.events.includes('health:p53-j58'));
    assert(fixture.events.includes('verify:' + superseded.jobId));
    assert(!fixture.events.includes('reload'), 'A changed MR head must not switch the live route');
    assert.equal(fixture.served.beta, secondRoute);
    assert.deepEqual([...fixture.containers.keys()], [secondOwner.containerName]);
    assert.deepEqual([...fixture.networks.keys()], [secondOwner.networkName]);

    fixture.request = {...second, action: 'stop', startedAt: 4000};
    await fixture.stop(fixture.slot());
    assert.equal(fixture.slot().active, null);
    assert.equal(fixture.slot().tombstone.mrIid, second.mrIid);
    assert(fixture.served.beta.includes('return 410;'));
    assert.equal(fixture.containers.size, 0);
    assert.equal(fixture.networks.size, 0);
    console.log('MR Beta lifecycle: readiness, cross-MR replacement, ordered cleanup, stale Stop and failed candidate rollback passed.');
  } finally {
    fixture.destroy();
  }
}

(async () => {
  await checkMergeRequestBetaLifecycle();
  const {EnvironmentProcess} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/environmentProcess');
  const calls=[];
  const transport=new EnvironmentProcess({run:async(binary,args,options)=>{
    calls.push({binary,args,options});
    if(args[0]==='wait')return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
    return ' clean \n';
  }});
  const pending=transport.command(['wait']);transport.cancel();await assert.rejects(pending,/cancelled/);
  await assert.rejects(transport.command(['start']),/cancelled/);
  assert.equal(await transport.command(['cleanup'],'private-input',{cleanup:true}),'clean');
  assert.equal(calls.length,2);assert.equal(calls[1].options.signal.aborted,false);
  assert(calls[1].options.timeout<=90000);assert.equal(calls[1].options.input,'private-input');
  transport.cleanupDeadline=Date.now()-1;
  await assert.rejects(transport.command(['cleanup'],'',{cleanup:true}),/recovery budget/);
  assert.equal(await transport.command(['unlock'],'',{cleanup:true,release:true}),'clean');
  const args = ['--action', 'deploy', '--kind', 'review', '--project', '1', '--pipeline', '10', '--job', '20', '--sha', sha,
    '--mr', '1', '--operation', op, '--controller', 'system_bootstrapper_1'];
  assert.deepStrictEqual(parse(args), request());
  for (const invalid of [null, [], {}, {...request(), action: ['deploy']}, {...request(), sourceCommit: [sha]}]) {
    assert.throws(() => state.validRequest(invalid), /Invalid environment job identity/);
  }
  assert.throws(() => parse([...args, '--image', digest]));
  assert.throws(() => parse(args.map(value => value === 'system_bootstrapper_1' ? 'test-controller' : value)));
  assert.throws(() => state.validRequest({...request(), mrIid: 0}));
  assert.throws(() => state.route(state.record(request(), setting.host, digest), {...setting, ssl: '/ssl/../private'}, '172.28.0.2'));
  assert.throws(() => state.route(state.record(request(), setting.host, digest), setting, '999.0.0.1'));
  let fixture = new Fixture();
  try {
    await fixture.deploy(fixture.slot(), digest);
    const first = fixture.slot().active;
    const create = fixture.events.find(event => event.startsWith('run:'));
    assert(create.includes('--log-driver json-file --log-opt max-size=10m --log-opt max-file=3'));
    const firstRoute = fixture.readFragment('review');
    assert(firstRoute.includes('server_name review.example.test;'));
    assert(firstRoute.includes('location ^~ /.well-known/acme-challenge/'));
    assert.deepStrictEqual(firstRoute.split('\n').map(line => line.trim()).filter(line => line.startsWith('server_name ')), ['server_name review.example.test;', 'server_name review.example.test;']);
    assert.strictEqual(state.hash(firstRoute), first.routeHash);
    assert(fixture.containers.has(first.containerName));
    fixture.request = request(11, 21);
    await fixture.deploy(fixture.slot(), digest);
    const second = fixture.slot().active;
    assert(!fixture.containers.has(first.containerName));
    assert(fixture.containers.has(second.containerName));
    assert(fixture.events.indexOf('save:' + second.generation + ':false') < fixture.events.findIndex(x => x.startsWith('rm:') && x.includes(first.containerName)));
    fixture.request = request(12, 22, 2);
    await rejects(() => fixture.deploy(fixture.slot(), digest), /leased by another/);
    fixture.request = request(10, 23);
    await rejects(() => fixture.deploy(fixture.slot(), digest), /Stale/);
    fixture.request = request(10, 24, 1, 'stop');
    await rejects(() => fixture.stop(fixture.slot()), /Stale stop/);
    fixture.request = request(11, 25, 1, 'stop');
    await fixture.stop(fixture.slot());
    assert(fixture.readFragment('review').includes('return 410;'));
    assert(fixture.readFragment('review').includes('ssl_reject_handshake on;'));
    assert(!fixture.readFragment('review').includes('ssl_certificate'));
    assert.strictEqual(fixture.slot().active, null);
    assert.strictEqual(fixture.slot().stoppedThroughPipelineId, 11);
    assert.strictEqual(fixture.containers.size, 0);
    assert.strictEqual(fixture.networks.size, 0);
    fixture.request = request(11, 26);
    await rejects(() => fixture.deploy(fixture.slot(), digest), /revive/);
    fixture.request = request(12, 27, 2);
    await fixture.deploy(fixture.slot(), digest);
    assert.strictEqual(fixture.slot().active.mrIid, 2);
  } finally { fixture.destroy(); }
  for (const failure of ['unhealthy', 'reload', 'cas']) {
    fixture = new Fixture();
    try {
      await fixture.deploy(fixture.slot(), digest);
      const active = fixture.slot().active, oldRoute = fixture.readFragment('review');
      fixture.request = request(11, 21);
      if (failure === 'unhealthy') fixture.unhealthy = true;
      if (failure === 'reload') fixture.failReload = fixture.reloads + 1;
      if (failure === 'cas') fixture.failSave = fixture.saves + 3;
      await rejects(() => fixture.deploy(fixture.slot(), digest), /healthy|nginx|CAS/);
      assert.strictEqual(fixture.readFragment('review'), oldRoute, failure);
      assert.strictEqual(fixture.slot().active.containerName, active.containerName, failure);
      assert.strictEqual(fixture.slot().pending, null, failure);
      assert(fixture.containers.has(active.containerName), failure);
      assert.strictEqual(fixture.containers.size, 1, failure);
    } finally { fixture.destroy(); }
  }
  fixture = new Fixture();
  try {
    await fixture.deploy(fixture.slot(), digest);
    const active = fixture.slot().active;
    fixture.request = request(11, 21); fixture.failRemove = active.containerName;
    await rejects(() => fixture.deploy(fixture.slot(), digest), /Candidate is active/);
    assert.strictEqual(fixture.slot().active.pipelineId, 11);
    assert(fixture.readFragment('review').includes(':p11-j21'));
    assert.strictEqual(fixture.slot().retired[0].containerName, active.containerName);
    fixture.failRemove = null;
    await fixture.cleanupRetired(fixture.slot());
    assert.strictEqual(fixture.containers.size, 1);
    fixture.writeFragment('review', fixture.readFragment('review') + '# human edit\n');
    fixture.request = request(12, 22);
    await rejects(() => fixture.deploy(fixture.slot(), digest), /not owned/);
  } finally { fixture.destroy(); }
  fixture = new Fixture();
  try {
    const pending = state.record(request(), setting.host, digest);
    const rendered = state.route(pending, setting, '172.28.0.2'); pending.routeHash = state.hash(rendered);
    fixture.containers.set(pending.containerName, {labels: state.labels(pending), running: true});
    fixture.environment.deployments.review = {pending, lastPipelineId: 10};
    fixture.writeFragment('review', rendered);
    await fixture.reconcile(fixture.slot());
    assert.strictEqual(fixture.slot().active.pipelineId, 10);
    assert.strictEqual(fixture.slot().pending, null);
    fixture.request = request(10, 30, 1, 'stop'); fixture.failSave = fixture.saves + 1;
    await rejects(() => fixture.stop(fixture.slot()), /previous route restored/);
    assert.strictEqual(fixture.readFragment('review'), rendered);
    assert(fixture.containers.has(pending.containerName));
  } finally { fixture.destroy(); }
  fixture = new Fixture();
  try {
    await fixture.deploy(fixture.slot(), digest);
    const active = fixture.slot().active;
    fixture.containers.get(active.containerName).networks[active.networkName].IPAddress = '172.28.0.9';
    fixture.request = request(10, 21);
    const result = await fixture.deploy(fixture.slot(), digest);
    assert.strictEqual(result.reconciled, true);
    assert(fixture.readFragment('review').includes('http://172.28.0.9:80'));
    assert.strictEqual(fixture.slot().active.routeHash, state.hash(fixture.readFragment('review')));
    assert.strictEqual(fixture.containers.size, 1);
    const pending = {...fixture.slot().active, pipelineId: 12, jobId: 30};
    const before = JSON.stringify(fixture.slot());
    assert.throws(() => state.recoveryAllowed({...fixture.slot(), pending}, request(10, 31)), /Stale/);
    assert.throws(() => state.recoveryAllowed({...fixture.slot(), pending: {...pending, mrIid: 2}}, request(13, 32)), /another/);
    assert.strictEqual(JSON.stringify(fixture.slot()), before);
  } finally { fixture.destroy(); }
  const cancelled = new Runtime(request());
  cancelled.owned = async () => ({running: true});
  cancelled.command = async () => { cancelled.cancel(); throw new Error('cancelled CLI'); };
  const began = Date.now();
  await rejects(() => cancelled.health(state.record(request(), setting.host, digest)), /cancelled/);
  assert(Date.now() - began < 500, 'health swallowed cancellation and slept');
  const uncertain = new Runtime(request(10, 20, 1, 'stop')); let acquired = false, released = false;
  uncertain.canonical = async action => {
    if (action === 'lock') { acquired = true; throw new Error('lost lock response'); }
    if (action === 'unlock') { acquired = false; released = true; return {ok: true}; }
    throw new Error('unexpected canonical action');
  };
  await rejects(() => uncertain.run(), /lost lock response/);
  assert(!acquired && released, 'uncertain acquisition skipped token-owned release');
  fixture = new Fixture();
  try {
    await fixture.deploy(fixture.slot(), digest);
    const old = fixture.slot().active;
    fixture.failRemove = old.containerName;
    fixture.request = request(10, 21, 1, 'stop');
    await rejects(() => fixture.stop(fixture.slot()), /cleanup failure/);
    assert(fixture.containers.has(old.containerName));
    assert.strictEqual(fixture.slot().active, null);
    fixture.failRemove = null;
    fixture.request = {...request(11, 22), operation: 'd'.repeat(48)};
    await fixture.deploy(fixture.slot(), digest);
    assert(!fixture.containers.has(old.containerName));
    assert.strictEqual(fixture.slot().active.operation, 'd'.repeat(48));
    assert.strictEqual(fixture.slot().tombstone, null);
    assert.strictEqual(fixture.networks.get(fixture.slot().active.networkName).labels['system.wizard.environments.operation'], 'd'.repeat(48));
  } finally { fixture.destroy(); }
  fixture = new Fixture();
  try {
    const pending = state.record(request(12, 30, 2), setting.host, digest);
    fixture.environment = {operation: op, phase: 'ready', activationCommit: sha, helperImage: 'sha256:' + 'f'.repeat(64),
      settings: {review: setting, beta: {...setting, enabled: false}}, deployments: {review: {pending, lastPipelineId: 12}}};
    const inspection = fixture.inspected.bind(fixture);
    fixture.inspected = async (name, ...args) => name === fixture.helperName ? {image: fixture.environment.helperImage,
      labels: {'system.wizard.environments.helper': op}} : inspection(name, ...args);
    fixture.canonical = async action => action === 'read' ? {receipt: {repository: {id: 1}, wizardWorkflow: {environments: fixture.environment}}, publicSettings: {}} : {ok: true};
    fixture.verify = async () => ({ok: true, imageRef: digest});
    fixture.readiness = async () => { throw new Error('Stop must skip DNS/TLS readiness'); };
    fixture.request = request(10, 20, 1, 'stop');
    await rejects(() => fixture.run(), /Pending deployment/);
    assert.strictEqual(fixture.events.length, 0, 'stale Stop mutated newer pending resources');
    fixture.request = request(13, 31, 1, 'deploy');
    fixture.readiness = async () => undefined;
    assert.throws(() => state.recoveryAllowed(fixture.environment.deployments.review, fixture.request), /another job/);
    await rejects(() => fixture.run(), /retired/);
    assert.strictEqual(fixture.events.length, 0, 'other-MR deploy mutated pending resources');
  } finally { fixture.destroy(); }
  const proof = new Runtime(request());
  let legacy = canonicalLegacyRecipe();
  const logo = require('../../apps/bootstrapper/dist/common/configurationSignature').default.textLogo;
  const options = {settings: {review: setting, beta: {...setting, enabled: false}}, settingsHash: '1'.repeat(64),
    helperImage: 'sha256:' + '2'.repeat(64), operation: op, controller: 'system_bootstrapper_1'};
  proof.environment = {...options, recipeHash: require('../../apps/bootstrapper/dist/modules/project-lifecycle/environmentRecipe.service').generate(logo, options).recipeHash};
  proof.context = {publicSettings: {GITLAB_REGISTRY_URL: 'https://registry.example.test', GITLAB_REGISTRY_DOMAIN_MODE: '2'},
    receipt: {operation: 'registration', repository: {id: 1, path: 'root/wizard', defaultBranch: 'main'},
      wizardWorkflow: {sourceRevision: '3'.repeat(40), importCommit: '4'.repeat(40),
        build: {version: 1, operation: '5'.repeat(48), recipeHash: legacy.recipeHash, activationCommit: '6'.repeat(40)}}}};
  let proofRequests = 0;
  proof.json = async (_args, script) => {
    proofRequests++;
    assert(_args.includes('/system/dist/modules/project-lifecycle/deploymentEvidenceEntry.js'));
    const {input} = JSON.parse(script);
    assert.deepStrictEqual(input.legacyFiles, legacy.files, 'runtime omitted or altered an immutable managed build file');
    assert.strictEqual(input.buildActivationCommit, '6'.repeat(40));
    assert.deepStrictEqual(JSON.parse(input.legacyMarker.content), {version: 1, operation: '5'.repeat(48),
      recipeHash: legacy.recipeHash, sourceRevision: '3'.repeat(40), importCommit: '4'.repeat(40)});
    assert(input.legacyFiles.some(file => file.path.endsWith('/build.sh')));
    assert(input.legacyFiles.some(file => file.path.endsWith('/Dockerfile')));
    assert(input.legacyFiles.some(file => file.path.endsWith('/verify.sh')));
    return {ok: true, imageRef: digest};
  };
  await proof.verify();
  assert.strictEqual(proofRequests, 1);
  proof.context.receipt.wizardWorkflow.build.recipeHash = 'changed';
  await rejects(() => proof.verify(), /managed build recipe identity changed/);
  assert.strictEqual(proofRequests, 1, 'changed canonical recipe reached external verification');
  legacy = require('../../apps/bootstrapper/dist/modules/project-lifecycle/buildRecipe.service').generate(logo, 'node24-vite8');
  const modernOptions = {...options, buildRecipeHash: legacy.recipeHash};
  proof.environment = {...modernOptions,
    recipeHash: require('../../apps/bootstrapper/dist/modules/project-lifecycle/environmentRecipe.service').generate(logo, modernOptions).recipeHash};
  proof.context.receipt.wizardWorkflow.build.recipeHash = legacy.recipeHash;
  await proof.verify();
  assert.strictEqual(proofRequests, 2, 'modern canonical build did not reach complete proof verification');
  proof.environment.buildRecipeHash = canonicalLegacyRecipe().recipeHash;
  await rejects(() => proof.verify(), /managed build recipe identity changed/);
  assert.strictEqual(proofRequests, 2, 'mismatched environment/build profile reached external verification');

  const native = require('../../apps/bootstrapper/dist/modules/project-lifecycle/sourcePrimaryEnvironment');
  const ciFiles = ['.gitlab/primary.yml', '.gitlab/delivery/environment.sh'].map(path => ({path, sha256: '7'.repeat(64)}));
  const nativeEnvironment = native.sourcePrimaryEnvironment({phase: 'ready', operation: '8'.repeat(48),
    settings: options.settings, settingsHash: state.hash(JSON.stringify(options.settings)), deployments: {}},
    {operation: op, helperImage: options.helperImage, activationCommit: '9'.repeat(40), ciFiles});
  proof.environment = nativeEnvironment;
  proof.context.receipt.repository = {...proof.context.receipt.repository, id: 5, namespaceId: 3,
    path: 'group/wizard', managementMode: 'source-primary', ciPath: '.gitlab/primary.yml'};
  proof.context.receipt.sourcePrimary = {version: 1, adoptionCommit: '9'.repeat(40), ciFiles};
  proof.context.receipt.wizardWorkflow.build = {version: 1, mode: 'source-primary', phase: 'candidate-verified'};
  proof.json = async (_args, script) => {
    const {input} = JSON.parse(script);
    assert.deepStrictEqual(input.sourcePrimary.ciFiles, ciFiles);
    assert.strictEqual(input.repository.id, 5);
    assert.strictEqual(input.legacyFiles, undefined, 'Native proof must not depend on old instance markers');
    return {ok: true, imageRef: digest};
  };
  await proof.verify();
  proof.context.receipt.wizardWorkflow.build.phase = 'checks-failed';
  proof.request = {...proof.request, action: 'stop'};
  await proof.verify(); // Historical owned candidates remain stoppable while main is red.
  proof.context.receipt.wizardWorkflow.build.phase = 'pipeline-running';
  proof.request = {...proof.request, action: 'deploy', kind: 'review'};
  await proof.verify(); // The exact MR pipeline is verified independently of pending main.
  proof.context.receipt.sourcePrimary.ciFiles = [];
  await rejects(() => proof.verify(), /source-primary CI reservation/);
  console.log('Environment helper: singleton MR lease, stale jobs/stops, owned resources, health gates, CAS/reload rollback, tombstones and interrupted cutover recovery passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
