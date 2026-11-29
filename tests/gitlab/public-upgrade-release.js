'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const release=require('../../apps/bootstrapper/dist/modules/release');
const root = path.resolve(__dirname, '../..');
const runtime=release.createPublicationRuntime(release.readPublicationProfile(root));
const publicUpgrade=(...args)=>release.publicUpgradeAssets(...args,{evidence:runtime.evidence,lifecycle:release.lifecyclePolicy()});
function fixture() {
  const {PublicUpgradePublicationService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service');
  const generated=new PublicUpgradePublicationService({verify(){throw Error('unexpected checkpoint');}}).prepare(root,require('../shared/public-upgrade-fixture').publicationFixture());
  const metadata=generated.metadata,proof=JSON.parse(generated.proof),security=require('../../infrastructure/gitlab/security-release.json');
  const jobs = proof.publication.jobs.map(row => ({...row, pipeline: {id: row.pipelineId}, commit: {id: row.sourceRevision}}));
  return {metadata, proof, security, jobs};
}
test('sanitized public proof round-trips through shared native authority without private artifact access', () => {
  const {metadata, proof, security, jobs} = fixture();
  proof.evidence.privateAddress = 'must-never-publish.internal';
  proof.evidence.evidence.privateConfiguration = 'private-fixture-password';
  proof.evidence.results[0].rawLog = 'private-fixture-password';
  const assets = publicUpgrade(metadata, proof.release, proof.evidence, proof.graph, jobs);
  const payload = Object.values(assets)[0];
  assert(!payload.toString().includes('must-never-publish'));
  assert(!payload.toString().includes('private-fixture-password'));
  assert(!payload.toString().includes('registry.example.invalid'));
  const {HostReleaseAuthorityService}=require('../../apps/bootstrapper/dist/modules/host/releaseAuthority.service');
  const accepted=new HostReleaseAuthorityService({}).publicInputs(metadata,payload,security);
  assert.equal(accepted.release.imageId,proof.release.imageId);
});
test('publisher refuses an untested transition, failed runtime check or false preservation claim', () => {
  for (const change of [proof => { proof.results=proof.results.filter(row=>row.name!=='public-release-upgrade-1-1-3-to-1-2-0'); }, proof => { proof.results.find(row=>row.name==='public-release-upgrade-1-1-3-to-1-2-0').status = 'failed'; },
    proof => { proof.evidence.publicUpgrade.rollbackVerified = false; },
    proof => { proof.evidence.publicUpgrade.fromVersion = 'unknown'; }]) {
    const {metadata, proof, jobs} = fixture(); change(proof.evidence);
    assert.throws(() => publicUpgrade(metadata, proof.release, proof.evidence, proof.graph, jobs), /matching candidate proof/);
  }
});

for (const [from, to] of [['2.0.1', '2.1.0'], ['2.1.0', '2.1.1']])
test(to + ' guided transition gates the frozen receipt, publisher and host independently', t => {
  const {guidedPublicUpgradeProofs, hasGuidedPublicUpgradeRoute, requireGuidedPublicUpgradeReceipt} =
    require('../../apps/bootstrapper/dist/modules/release/publicUpgradeEvidence');
  const {PublicUpgradePublicationService} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service');
  const {HostReleaseAuthorityService} = require('../../apps/bootstrapper/dist/modules/host/releaseAuthority.service');
  const {recover} = require('../shared/disposable-candidate');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-public-proof-'));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const input = require('../shared/public-upgrade-fixture').publicationFixture();
  const security = require('../../infrastructure/gitlab/security-release.json');
  const graph = structuredClone(require('../../infrastructure/releases/upgrade-paths.json'));
  const edge = {...graph.transitions[0], from, to,
    requiredStage: 'public-release-upgrade-' + from.replaceAll('.', '-') + '-to-' + to.replaceAll('.', '-')};
  if (!graph.versions.includes(edge.to)) graph.versions.push(edge.to);
  if (!graph.transitions.some(row => row.from === edge.from && row.to === edge.to)) graph.transitions.push(edge);
  const write = (filename, data) => {
    const target = path.join(temporary, filename);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, JSON.stringify(data));
  };
  write('config/releases/upgrade-paths.json', graph);
  write('config/gitlab/security-release.json', security);
  input.edge = edge;
  input.previous.version = edge.from;
  input.previous.tag = 'v' + edge.from;
  const isolated = new PublicUpgradePublicationService({verify() { throw Error('unexpected GitLab migration'); }}).prepare(temporary, input);
  const proof = JSON.parse(isolated.proof);
  const facts = proof.evidence.evidence.publicUpgrade;
  const host = new HostReleaseAuthorityService({});
  const jobs = proof.publication.jobs.map(row => ({...row, pipeline: {id: row.pipelineId}, commit: {id: row.sourceRevision}}));
  assert.equal(input.publicUpgrade, undefined, 'private publication fixture must leave candidate evidence untouched');
  host.publicInputs(isolated.metadata, isolated.proof, security);
  requireGuidedPublicUpgradeReceipt(edge.to, proof.evidence);
  assert.throws(() => requireGuidedPublicUpgradeReceipt(to === '2.1.1' ? '2.1.0' : '2.1.1', proof.evidence),
    /guided public upgrade candidate proof/);

  const contaminated = {...proof.evidence, resources: [],
    evidence: {...proof.evidence.evidence, publicUpgrade: {...facts, secretReceipt: 'private-fixture-receipt'}}};
  const report = path.join(temporary, 'report');
  const candidate = recover(contaminated);
  assert.equal(candidate.cleanup(), true);
  candidate.report(report);
  const roundTrip = JSON.parse(fs.readFileSync(path.join(report, 'results.json')));
  assert.deepEqual(roundTrip.evidence.publicUpgrade, facts);
  assert(!JSON.stringify(roundTrip).includes('private-fixture-receipt'));

  const bytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const assets = publicUpgrade(isolated.metadata, proof.release, contaminated, proof.graph, jobs);
  const published = Object.values(assets)[0];
  assert(!published.includes('private-fixture-receipt'));
  host.publicInputs(isolated.metadata, published, security);
  for (const key of guidedPublicUpgradeProofs) {
    assert.equal(facts[key], true);
    const changed = JSON.parse(published);
    changed.evidence.evidence.publicUpgrade[key] = 'true';
    assert.throws(() => requireGuidedPublicUpgradeReceipt(edge.to, changed.evidence), /guided public upgrade candidate proof/);
    assert.throws(() => publicUpgrade(isolated.metadata, changed.release, changed.evidence, changed.graph, jobs),
      /guided public upgrade candidate proof/);
    changed.release.candidateEvidenceSha256 = hash(bytes(changed.evidence));
    const rebased = bytes(changed);
    const rebound = {...isolated.metadata,
      publicUpgrade: {...isolated.metadata.publicUpgrade, sha256: hash(rebased)}};
    assert.throws(() => host.publicInputs(rebound, rebased, security), /guided-transition-not-tested/);
  }
  assert.throws(() => requireGuidedPublicUpgradeReceipt(edge.to,
    {...proof.evidence, results: proof.evidence.results.filter(row => row.name !== edge.requiredStage)}),
  /guided public upgrade candidate proof/);
  const reusedStage = JSON.parse(published);
  const otherStage = to === '2.1.1' ? 'public-release-upgrade-2-0-1-to-2-1-0' : 'unreviewed-guided-stage';
  reusedStage.graph.transitions.find(row => row.from === from && row.to === to).requiredStage = otherStage;
  reusedStage.evidence.results.find(row => row.name === edge.requiredStage).name = otherStage;
  assert.equal(hasGuidedPublicUpgradeRoute(to, reusedStage.graph.transitions), false);
  assert.throws(() => publicUpgrade(isolated.metadata, reusedStage.release, reusedStage.evidence, reusedStage.graph, jobs),
    /invalid-or-unimplemented-upgrade-transition/);
  const missingTransition = JSON.parse(published);
  missingTransition.graph.transitions = missingTransition.graph.transitions.filter(row => row.to !== edge.to);
  assert.throws(() => publicUpgrade(isolated.metadata, missingTransition.release, missingTransition.evidence,
    missingTransition.graph, jobs), /guided public upgrade transition/);
  const missingBytes = bytes(missingTransition);
  assert.throws(() => host.publicInputs({...isolated.metadata,
    publicUpgrade: {...isolated.metadata.publicUpgrade, sha256: hash(missingBytes)}}, missingBytes, security),
  /guided-transition-missing/);
  requireGuidedPublicUpgradeReceipt('2.0.1', {results: [], evidence: {}});
});

test('successor publication uses the committed version and blocks export before Docker on missing guided proof', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-successor-gate-'));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: temporary, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  git('init');
  fs.mkdirSync(path.join(temporary, 'apps/wizard'), {recursive: true});
  fs.writeFileSync(path.join(temporary, 'apps/wizard/fixture'), 'tracked wizard');
  fs.writeFileSync(path.join(temporary, 'VERSION'), '2.1.0\n');
  git('add', 'VERSION', 'apps/wizard/fixture');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Fixture');
  const sourceRevision = git('rev-parse', 'HEAD');

  // An uncommitted change cannot make the selected edge optional.
  fs.writeFileSync(path.join(temporary, 'VERSION'), '2.0.1\n');
  const execute = (command, args, options) => {
    assert.equal(command, 'git');
    assert.equal(options.cwd, temporary);
    assert.equal(options.env.GIT_NO_REPLACE_OBJECTS, '1');
    return git(...args);
  };
  const proof = {results: [], evidence: {}};
  assert.throws(() => release.publishSuccessor({
    context: () => ({sourceRevision, registryRepository: 'registry.example.test/group/system'}),
    candidates: () => [{proof, bytes: Buffer.from('{}')}],
    validateEvidence: () => 'sha256:' + '1'.repeat(64),
  }, execute, {}, temporary), /guided public upgrade candidate proof/);
});

test('public monorepo authority retains only validated v2 fixture boundary and refuses substituted source or attempt',()=>{
  const {metadata,proof,jobs}=fixture(),released=proof.release,value=proof.evidence;
  const lifecycle=require('../../apps/bootstrapper/dist/modules/release/guidedPreviewEvidence'),beta=require('../shared/system-beta-evidence-fixture').proof();
  released.sourceLayout='system-monorepo-v1';released.wizardSourceTree='f'.repeat(40);delete released.wizardRevision;
  Object.assign(value,{sourceLayout:released.sourceLayout,sourceTree:released.sourceTree,wizardSourceTree:released.wizardSourceTree,
    ciIdentity:{projectId:released.projectId,pipelineId:released.pipelineId,candidateJobId:released.candidateJobId}});
  Object.assign(beta.candidate,{sourceCommit:released.sourceRevision,sourceTree:released.sourceTree,wizardSourceTree:released.wizardSourceTree,
    helperImage:value.images.candidate,wizardImageId:value.images.wizard,fixturePipelineId:released.pipelineId,fixtureCandidateJobId:released.candidateJobId});
  beta.productionImageId=value.images.wizard;beta.productionRetained.runningImage=value.images.wizard;
  beta.setup.sourceCommit=released.sourceRevision;beta.beta.stoppedThroughPipelineId=released.pipelineId;
  for(const row of [beta.beta.deployment,beta.beta.stopped])Object.assign(row,{sourceCommit:released.sourceRevision,pipelineId:released.pipelineId,generation:'p'+released.pipelineId+'-j201'});
  value.images.runner='sha256:'+'4'.repeat(64);
  const security=require('../../infrastructure/gitlab/security-release.json'),upgrade=value.evidence.gitlabUpgrade;
  Object.assign(upgrade,{fromImage:security.fromImage,toImage:security.toImage,runnerImage:security.runner.toImage,
    runnerImageId:value.images.runner,fromRunnerImageId:'sha256:'+'1'.repeat(64),runnerVersion:security.runner.toVersion,
    helperImage:security.runner.helperImage,helperImageId:'sha256:'+'2'.repeat(64),fromHelperImageId:'sha256:'+'3'.repeat(64),
    jobCaBundleSha256:security.jobCaBundleSha256,securityTrustVerified:true,runnerUpgradeVerified:true,runnerManagerIdentityPreserved:true});
  value.results.push({name:'gitlab-upgrade-security-trust',status:'passed'});
  value.evidence.guidedPreview=beta;value.results.push(...lifecycle.stagesV2.map(name=>({name,status:'passed'})));
  beta.secret='never-publish';beta.candidate.jobs=[{id:999,status:'success'}];
  const bytes=Object.values(publicUpgrade(metadata,released,value,proof.graph,jobs))[0],published=JSON.parse(bytes);
  assert.equal(published.evidence.evidence.guidedPreview.verifier.mode,'contract-fixture');
  assert(!bytes.toString().includes('never-publish'));assert(!published.evidence.evidence.guidedPreview.candidate.jobs);
  assert.equal(published.evidence.ciIdentity.candidateJobId,released.candidateJobId);
  for(const mutate of [p=>p.ciIdentity.candidateJobId++,p=>delete p.evidence.guidedPreview,p=>p.sourceTree='0'.repeat(40),
    p=>p.evidence.guidedPreview.verifier.mode='native']){
    const changed=structuredClone(value);mutate(changed);assert.throws(()=>publicUpgrade(metadata,released,changed,proof.graph,jobs));
  }
});

for (const sourceLayout of ['system-monorepo-v1','system-monorepo-v2']) test('future public-upgrade fixture retains original Beta observations for '+sourceLayout,()=>{
  const value=require('../shared/public-upgrade-fixture').publicationFixture(),spec=value.spec,beta=require('../shared/system-beta-evidence-fixture').proof();
  spec.sourceLayout=sourceLayout;spec.wizardSourceTree='f'.repeat(40);delete spec.wizardSourceRevision;
  beta.sourceLayout=sourceLayout;
  beta.productionImageId=spec.images.wizard.id;beta.productionRetained.runningImage=spec.images.wizard.id;
  Object.assign(beta.candidate,{sourceCommit:spec.sourceRevision,sourceTree:spec.sourceTree,wizardSourceTree:spec.wizardSourceTree,
    helperImage:spec.images.candidate.id,wizardImageId:spec.images.wizard.id,fixturePipelineId:spec.ciIdentity.pipelineId,fixtureCandidateJobId:spec.ciIdentity.candidateJobId});
  beta.setup.sourceCommit=spec.sourceRevision;beta.beta.stoppedThroughPipelineId=spec.ciIdentity.pipelineId;
  for(const row of [beta.beta.deployment,beta.beta.stopped])Object.assign(row,{sourceCommit:spec.sourceRevision,pipelineId:spec.ciIdentity.pipelineId,generation:'p'+spec.ciIdentity.pipelineId+'-j201'});
  value.guidedOrigin={runId:'e'.repeat(24),guidedPreview:beta,results:[...require('../../apps/bootstrapper/dist/modules/release/guidedPreviewEvidence').stagesV2,'recovery-original-host-removed','cleanup'].map(name=>({name,status:'passed'}))};
  const {PublicUpgradePublicationService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service');
  const service=new PublicUpgradePublicationService({verify(){throw Error('unexpected checkpoint');}});
  if(sourceLayout==='system-monorepo-v2'){
    const native=require('../shared/migration-evidence-fixture').storageMigrationFixture(value.gitlabUpgrade.fromImageId);
    value.selectedRestore=native.selectedRestore;
    value.workloadBeforeRollback={...native.representative,rollbackVerified:false};
  }
  const published=JSON.parse(service.prepare(root,value).proof);
  assert.equal(runtime.evidence.validateEvidence(published.evidence,published.release),spec.images.candidate.id);
  assert.equal(published.evidence.guidedPreviewReceipt.runId,value.guidedOrigin.runId);
  assert.equal(published.source.sourceLayout,sourceLayout);
  assert.equal(published.evidence.guidedPreviewReceipt.sourceLayout,sourceLayout);
  assert.equal(published.evidence.evidence.guidedPreview,undefined);
  assert.equal(published.evidence.guidedPreviewReceipt.evidence.guidedPreview.verifier.mode,'contract-fixture');
  assert(!published.evidence.results.some(row=>row.name==='system-beta-native-deploy'));
});
