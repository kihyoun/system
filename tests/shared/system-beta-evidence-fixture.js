'use strict';
const evidence=require('../../apps/bootstrapper/dist/modules/release/guidedPreviewEvidence');
const {isMonorepoSourceLayout}=require('../../apps/bootstrapper/dist/common/runtime/sourceLayout');
const {hash}=require('../../apps/bootstrapper/dist/modules/project-lifecycle/evidenceCommon');
const deployments=require('./deployment-evidence-fixtures.json');
const fs=require('node:fs');
const path=require('node:path');
function proof(sourceLayout='system-monorepo-v1'){
  if(!isMonorepoSourceLayout(sourceLayout))throw Error('Unexpected System Beta fixture source layout.');
  const image='sha256:'+'a'.repeat(64),source='b'.repeat(40),operation='c'.repeat(48);
  const deployment={projectId:7,pipelineId:100,jobId:201,mrIid:0,sourceCommit:source,operation,generation:'p100-j201',state:'active',imageDigest:image};
  return {version:2,sourceLayout,fixtureNamespace:'system-beta-contract-fixture-v1',acceptanceScope:'native-lifecycle-with-contract-verifier',
    productionMainSha256:'d'.repeat(64),productionImageId:image,productionRetained:{mainSha256:'d'.repeat(64),runningImage:image},temporaryCredentialRevoked:true,
    candidate:{projectId:7,namespaceId:3,fixturePipelineId:100,fixtureCandidateJobId:200,sourceCommit:source,sourceTree:'e'.repeat(40),wizardSourceTree:'f'.repeat(40),
      helperImage:image,wizardImageId:image,helperRegistryDigest:image,wizardRegistryDigest:image,pipelineEvidence:'contract-fixture'},
    setup:{projectId:7,namespaceId:3,sourceCommit:source,operation,native:true,productionChanged:false,reviewEnabled:false,betaEnabled:true,noBuildStarted:true},
    verifier:{mode:'contract-fixture',passed:true,negativeGatesPassed:true},
    beta:{bindingVerified:true,imageOwnershipVerified:true,tlsVerified:true,containerRemoved:true,networkRemoved:true,helperRemoved:true,leaseReleased:true,
      fixtureDeployJobId:201,fixtureStopJobId:202,stoppedThroughPipelineId:100,deployment,stopped:{...deployment,state:'stopped'}}};
}
const results=evidence.stagesV2.map(name=>({name,status:'passed'}));
const routes = {
  project: 'projects/4',
  pipeline: 'projects/4/pipelines/10',
  job: 'projects/4/jobs/90',
  mergeRequest: 'projects/4/merge_requests/2',
  member: 'projects/4/members/all/16',
  config: 'projects/4/repository/files/.gitlab-ci.yml?ref=' + 'a'.repeat(40),
  jobs: 'projects/4/pipelines/10/jobs?per_page=100&include_retried=false',
  release: 'projects/4/jobs/24/artifacts/test-results/successor/release.json',
  candidate: 'projects/4/jobs/24/artifacts/test-results/successor/candidate-results.json',
};
function mergeRequestEvidence() {
  const { input, baseline } = structuredClone(deployments.beta);
  const { binding, request, environments, repository } = input;
  binding.mrIid = request.mrIid = 2;
  repository.namespaceId = 11;
  repository.path = binding.wizardProjectPath = 'other-team/wizard';
  environments.managementMode = 'system-monorepo';
  environments.systemSource = {
    id: binding.projectId,
    path: binding.projectPath,
    namespaceId: binding.namespaceId,
    defaultBranch: binding.defaultBranch,
  };
  const { deployments: slots, ...reservation } = environments;
  binding.sourceLayout =
    environments.sourceLayout =
    reservation.sourceLayout =
      'system-monorepo-v2';
  binding.environmentHash = hash(JSON.stringify(reservation));
  const pipeline = baseline[routes.pipeline];
  Object.assign(pipeline, { source: 'merge_request_event', ref: 'refs/merge-requests/2/head' });
  baseline[routes.mergeRequest].head_pipeline = { ...pipeline };
  const user = { id: 16, state: 'active' };
  baseline[routes.job].user = user;
  baseline[routes.job].tag_list = ['wizard-beta-client'];
  baseline[routes.job].source = 'merge_request_event';
  baseline[routes.job].started_at = '2026-04-04T15:00:00.000Z';
  request.startedAt = Date.parse(baseline[routes.job].started_at);
  baseline[routes.member] = { ...user, access_level: 40 };
  const config = fs.readFileSync(path.resolve(__dirname, '../../.gitlab-ci.yml'));
  baseline[routes.config] = {
    file_path: '.gitlab-ci.yml',
    commit_id: binding.sourceCommit,
    encoding: 'base64',
    content: config.toString('base64'),
    content_sha256: hash(config),
  };
  for (const [index, name] of ['test:codeql', 'test:npm-package'].entries()) {
    baseline[routes.jobs].push({ ...baseline[routes.jobs][0], id: 501 + index, name });
  }
  const release = baseline[routes.release],
    candidate = JSON.parse(baseline[routes.candidate]);
  release.sourceLayout = binding.sourceLayout;
  Object.assign(candidate, {
    sourceLayout: binding.sourceLayout,
    sourceTree: release.sourceTree,
    wizardSourceTree: release.wizardSourceTree,
    ciIdentity: {
      projectId: binding.projectId,
      pipelineId: binding.pipelineId,
      candidateJobId: binding.candidateJobId,
    },
  });
  baseline[routes.candidate] = JSON.stringify(candidate);
  release.candidateEvidenceSha256 = hash(baseline[routes.candidate]);
  const tree = 'projects/4/repository/tree?ref=' + binding.sourceCommit;
  baseline[tree + '&per_page=100'] = [
    { path: 'apps', type: 'tree', mode: '040000', id: 'e'.repeat(40) },
  ];
  baseline[tree + '&path=apps&per_page=100'] = [
    { path: 'apps/wizard', type: 'tree', mode: '040000', id: binding.wizardSourceTree },
  ];
  const read = [];
  const reader = {
    async get(route) {
      read.push(route);
      return structuredClone(baseline[route]);
    },
    async raw(route) {
      return Buffer.from(await this.get(route));
    },
  };
  return { input, baseline, reader, read };
}
module.exports = { proof, results, mergeRequestEvidence, routes };
