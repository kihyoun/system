'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const evidence=require('../../apps/bootstrapper/dist/modules/release/guidedPreviewEvidence');
const legacy=require('./guided-preview-fixture');
const {proof,results,mergeRequestEvidence,routes}=require('./system-beta-evidence-fixture');
const {verifyDeploymentEvidence}=require('../../apps/bootstrapper/dist/modules/project-lifecycle/deploymentEvidence.service');
const {hash}=require('../../apps/bootstrapper/dist/modules/project-lifecycle/evidenceCommon');
test('v2 retains explicit fixture authorization boundary and native lifecycle facts',()=>{
  assert.deepEqual(evidence.validate(proof(),results),proof());
});
test('v1 historical evidence remains readable and unknown versions fail closed',()=>{
  assert.deepEqual(evidence.validate(legacy.proof(),legacy.stages.map(name=>({name,status:'passed'}))),legacy.proof());
  assert.throws(()=>evidence.validate({...proof(),version:3},results));assert.equal(evidence.sanitize({version:3}),undefined);
});
test('missing or forged v2 facts never become completed native pipeline evidence',()=>{
  const mutations=[p=>delete p.fixtureNamespace,p=>p.candidate.pipelineEvidence='native',p=>p.verifier.mode='native',p=>p.verifier.negativeGatesPassed=false,
    p=>p.setup.noBuildStarted=false,p=>p.setup.reviewEnabled=true,p=>p.setup.sourceCommit='0'.repeat(40),p=>p.beta.tlsVerified=false,
    p=>p.beta.imageOwnershipVerified=false,p=>p.beta.helperRemoved=false,p=>p.beta.leaseReleased=false,p=>p.beta.networkRemoved=false,
    p=>p.beta.stoppedThroughPipelineId=99,p=>p.beta.stopped.jobId=999,p=>p.beta.fixtureStopJobId=p.beta.fixtureDeployJobId,
    p=>p.beta.deployment.imageDigest='sha256:'+'0'.repeat(64),p=>p.temporaryCredentialRevoked=false,p=>p.credentialCleanupUncertain=true,
    p=>p.productionRetained.runningImage='sha256:'+'0'.repeat(64)];
  for(const mutate of mutations){const p=proof();mutate(p);assert.throws(()=>evidence.validate(p,results));}
  for(const stage of results)assert.throws(()=>evidence.validate(proof(),results.filter(row=>row!==stage)));
});
test('publisher sanitizer drops private paths, tokens, traces and native job claims',()=>{
  const p=proof();p.token='secret';p.candidate.registryUrl='private';p.candidate.jobs=[{id:1,status:'success'}];p.beta.trace='private';
  assert.deepEqual(evidence.sanitize(p),proof());
});
test('a same-project detached MR head can deploy its checked Wizard from the reserved System namespace', async () => {
  const { input, reader } = mergeRequestEvidence();
  assert.notEqual(input.repository.namespaceId, input.binding.namespaceId);
  assert.deepEqual(await verifyDeploymentEvidence(reader, 'beta', input), {
    ok: true,
    imageRef: input.binding.wizardImageRef,
    helperImage: input.binding.helperImage,
  });
});
test('a superseded MR, foreign source or unauthorized job cannot deploy to Beta', async () => {
  const otherSha = '0'.repeat(40);
  const mutations = [
    ({ input }) => {
      input.binding.mrIid = input.request.mrIid = 0;
    },
    ({ baseline }) => {
      baseline[routes.pipeline].ref = 'refs/merge-requests/2/merge';
    },
    ({ baseline }) => {
      baseline[routes.pipeline].source = 'push';
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].state = 'closed';
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].sha = otherSha;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].head_pipeline.id = 11;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].head_pipeline.sha = otherSha;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].head_pipeline.project_id = 8;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].source_project_id = 8;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].target_project_id = 8;
    },
    ({ baseline }) => {
      baseline[routes.mergeRequest].target_branch = 'other-branch';
    },
    ({ baseline }) => {
      baseline[routes.member].access_level = 30;
    },
    ({ baseline }) => {
      baseline[routes.member].id = 17;
    },
    ({ baseline }) => {
      baseline[routes.member].state = 'blocked';
    },
    ({ baseline }) => {
      baseline[routes.job].user.state = 'blocked';
    },
    ({ baseline }) => {
      baseline[routes.job].name = 'other-job';
    },
    ({ baseline }) => {
      baseline[routes.job].tag_list = ['docker'];
    },
    ({ baseline }) => {
      baseline[routes.job].status = 'success';
    },
    ({ baseline }) => {
      baseline[routes.job].started_at = '2026-04-04T15:00:01.000Z';
    },
    ({ input }) => {
      delete input.request.startedAt;
    },
    ({ input }) => {
      input.environments.systemSource.id = 8;
      const { deployments, ...reservation } = input.environments;
      input.binding.environmentHash = hash(JSON.stringify(reservation));
    },
  ];
  for (const mutate of mutations) {
    const fixture = mergeRequestEvidence();
    mutate(fixture);
    await assert.rejects(
      verifyDeploymentEvidence(fixture.reader, 'beta', fixture.input),
      /canonical-deployment-evidence-invalid/,
    );
  }
});
test('missing, failed or optional candidate checks refuse MR deployment', async () => {
  for (const name of ['test:codeql', 'test:npm-package', 'test:platform-candidate']) {
    for (const result of ['missing', 'failed', 'optional']) {
      const { baseline, input, reader } = mergeRequestEvidence();
      const jobs = baseline[routes.jobs],
        index = jobs.findIndex((job) => job.name === name);
      if (result === 'missing') jobs.splice(index, 1);
      if (result === 'failed') jobs[index].status = 'failed';
      if (result === 'optional') jobs[index].allow_failure = true;
      await assert.rejects(
        verifyDeploymentEvidence(reader, 'beta', input),
        /canonical-deployment-evidence-invalid/,
      );
    }
  }
});
test('only literal manual MR Beta rules qualify for deployment', async () => {
  const mutations = [
    (yaml) =>
      yaml.replace(
        '      when: manual\n    - if:',
        '      when: delayed\n      start_in: 1 minute\n    - if:',
      ),
    (yaml) => yaml.replace('      when: manual\n    - if:', '      when: on_success\n    - if:'),
    (yaml) => yaml.replace('deploy:wizard-beta:\n', 'deploy:wizard-beta:\n  when: delayed\n'),
    (yaml) =>
      yaml.replace('deploy:wizard-beta:\n', 'deploy:wizard-beta:\n  rules: [{when: delayed}]\n'),
    (yaml) =>
      yaml.replace(
        'deploy:wizard-beta:\n  extends: .wizard-beta',
        'deploy:wizard-beta:\n  extends: [.wizard-beta, .external]',
      ),
    (yaml) => 'include: [override.yml]\n' + yaml,
    (yaml) => yaml.replace('default:\n', 'default:\n  when: delayed\n'),
    (yaml) => yaml.replace('default:\n', 'default:\n  <<: {when: delayed}\n'),
  ];
  for (const mutate of mutations) {
    const { baseline, input, reader } = mergeRequestEvidence();
    const file = baseline[routes.config];
    const current = Buffer.from(file.content, 'base64').toString('utf8');
    const changed = Buffer.from(mutate(current));
    assert.notEqual(changed.toString(), current);
    file.content = changed.toString('base64');
    file.content_sha256 = hash(changed);
    await assert.rejects(
      verifyDeploymentEvidence(reader, 'beta', input),
      /canonical-deployment-evidence-invalid/,
    );
  }
});
test('the Beta policy must come from the requested commit and job source', async () => {
  const mutations = [
    ({ baseline }) => {
      baseline[routes.config].commit_id = 'e'.repeat(40);
    },
    ({ baseline }) => {
      baseline[routes.config].content_sha256 = 'f'.repeat(64);
    },
    ({ baseline }) => {
      baseline[routes.job].source = 'pipeline_execution_policy';
    },
  ];
  for (const mutate of mutations) {
    const fixture = mergeRequestEvidence();
    mutate(fixture);
    await assert.rejects(
      verifyDeploymentEvidence(fixture.reader, 'beta', fixture.input),
      /canonical-deployment-evidence-invalid/,
    );
  }
});
test('MR artifact digest and candidate CI identity must both match the GitLab records', async () => {
  const mutations = [
    ({ baseline }) => {
      baseline[routes.candidate] += '\n';
    },
    ({ baseline }) => {
      const evidence = JSON.parse(baseline[routes.candidate]);
      evidence.ciIdentity.pipelineId++;
      baseline[routes.candidate] = JSON.stringify(evidence);
      baseline[routes.release].candidateEvidenceSha256 = hash(baseline[routes.candidate]);
    },
    ({ baseline }) => {
      baseline[routes.release].wizardRegistryReference = baseline[routes.release].registryReference;
    },
    ({ baseline, input }) => {
      const tree = 'projects/4/repository/tree?ref=' + input.binding.sourceCommit;
      baseline[tree + '&path=apps&per_page=100'][0].id = '0'.repeat(40);
    },
  ];
  for (const mutate of mutations) {
    const fixture = mergeRequestEvidence();
    mutate(fixture);
    await assert.rejects(
      verifyDeploymentEvidence(fixture.reader, 'beta', fixture.input),
      /canonical-deployment-evidence-invalid/,
    );
  }
});
test('the original Beta stop job retains authority after the MR closes and artifacts expire', async () => {
  const { input, baseline, reader, read } = mergeRequestEvidence();
  input.request.action = 'stop';
  baseline[routes.job].name = 'stop:wizard-beta';
  baseline[routes.mergeRequest].state = 'closed';
  baseline[routes.mergeRequest].sha = '0'.repeat(40);
  baseline[routes.mergeRequest].head_pipeline = null;
  for (const path of Object.keys(baseline)) {
    if (path.includes('/artifacts/') || path === routes.jobs) delete baseline[path];
  }
  assert.deepEqual(await verifyDeploymentEvidence(reader, 'beta', input), {
    ok: true,
    helperImage: input.binding.helperImage,
  });
  assert(!read.some((path) => path.includes('/artifacts/') || path === routes.jobs));
  input.request.mrIid++;
  await assert.rejects(
    verifyDeploymentEvidence(reader, 'beta', input),
    /canonical-deployment-evidence-invalid/,
  );
});
test('a GitLab environment hook cannot impersonate explicit MR Beta Stop', async () => {
  for (const [hook, isBetaStop] of [
    ['  environment: {name: review, on_stop: stop:review}', false],
    ['  environment: {name: review, on_stop: stop:wizard-beta}', true],
    ['  variables: {STOP: &stopJob stop:wizard-beta}\n  environment: {name: review, on_stop: *stopJob}', true],
  ]) {
    const { input, baseline, reader } = mergeRequestEvidence();
    input.request.action = 'stop';
    baseline[routes.job].name = 'stop:wizard-beta';
    baseline[routes.mergeRequest].state = 'closed';
    const file = baseline[routes.config];
    const bytes = Buffer.concat([
      Buffer.from(file.content, 'base64'),
      Buffer.from('\nreview:publish:\n  script: [echo review]\n' + hook + '\n'),
    ]);
    file.content = bytes.toString('base64');
    file.content_sha256 = hash(bytes);

    if (isBetaStop) {
      await assert.rejects(
        verifyDeploymentEvidence(reader, 'beta', input),
        /canonical-deployment-evidence-invalid/,
      );
    } else {
      assert.equal((await verifyDeploymentEvidence(reader, 'beta', input)).ok, true);
    }
  }
});
module.exports = { proof, results };
