'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { ManagedChildFailure } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { ProjectWorkflowProcess } = require('../../apps/bootstrapper/dist/modules/project-workflow/projectWorkflowProcess');
const { startJob, projectJobResult } = require('../../apps/bootstrapper/dist/modules/project-workflow/projectWorkflow');

function failure(kind, spawned, cleanup = [], group) {
  return new ManagedChildFailure(process.execPath, null, null, true, undefined, kind, cleanup, 'node', spawned, group);
}

const actions = [
  ['project', ['create', 'pipeline'], ['namespaces', 'availability']],
  ['preview', ['preview-setup-project', 'preview-setup-revoke'], [
    'preview-setup-read', 'preview-setup-read-many', 'preview-setup-source-context',
    'preview-setup-source-evidence', 'preview-setup-adoption-evidence',
  ]],
  ['activate', ['wizard-environments-primary'], ['wizard-environments-primary-status']],
  ['wizard-source', ['wizard-source'], ['wizard-source-primary-status']],
  ['managed-recipe', ['wizard-build', 'wizard-environments'], ['wizard-build-status', 'wizard-environments-status']],
];

test('GitLab mutations keep remote uncertainty after native launch and incomplete terminal evidence', async () => {
  for (const [command, writes, reads] of actions) {
    for (const action of [...writes, ...reads]) {
      for (const scenario of ['spawn-failure', 'timeout', 'process-error', 'nonzero-exit', 'output-limit', 'truncated', 'invalid-shape']) {
        let calls = 0;
        const native = new ProjectWorkflowProcess({ async run(binary, args, options) {
          calls++;
          assert.equal(binary, process.execPath);
          assert(args[0].endsWith('/dist/cli/main.js'));
          assert.deepEqual(args.slice(1), ['gitlab-provision', command, '--checkout', options.cwd]);
          assert.equal(options.timeout, 240000);
          assert.equal(options.maxBuffer, 2 * 1024 * 1024);
          assert.deepEqual(JSON.parse(options.input), { action, token: 'private-fixture' });
          assert(!JSON.stringify(args).includes('private-fixture'));
          if (scenario === 'truncated') return '{"private-fixture":';
          if (scenario === 'invalid-shape') return 'null';
          throw failure(scenario, scenario !== 'spawn-failure');
        }});
        await assert.rejects(native.gitlab({action, token: 'private-fixture'}), error => {
          assert.equal(error.uncertain, writes.includes(action) && scenario !== 'spawn-failure');
          assert.equal(error.action, action);
          assert(!error.message.includes('private-fixture'));
          return true;
        });
        assert.equal(calls, 1);
      }
    }
  }
});

test('native project replies preserve settled refusals, activation and token status formats', async () => {
  let reply = '{"state":"failed","message":"Settled native refusal."}';
  const native = new ProjectWorkflowProcess({run: async () => reply});
  assert.deepEqual(await native.gitlab({action:'preview-setup-project'}), JSON.parse(reply));
  await assert.rejects(native.gitlab({action:'wizard-environments-primary'}), error =>
    error.uncertain === true && error.message.includes('refresh the recorded operation'));
  await assert.rejects(native.gitlab({action:'token-expiry-status'}), error =>
    error.uncertain === undefined && error.message === 'GitLab token metadata is unavailable.');
  reply = '{"credentials":[]}';
  assert.deepEqual(await native.gitlab({action:'token-expiry-status'}), {credentials:[]});
  await assert.rejects(native.gitlab({action:'unsupported'}), /Unsupported GitLab action/);
});

test('two native workers hold admission through settlement and share the bounded queue fairly', async () => {
  const pending = [];
  let calls = 0;
  const native = new ProjectWorkflowProcess({run: async () => {
    calls++;
    if (calls <= 2) await new Promise(resolve => pending.push(resolve));
    return '{"state":"complete"}';
  }});
  const waiters = Array.from({length: 52}, () => native.gitlab({action:'preview-setup-project'}));
  assert.equal(calls, 2);
  await assert.rejects(native.gitlab({action:'preview-setup-read'}), /queue is busy/);
  await nextTurn();
  assert.equal(calls, 2);
  pending.forEach(resolve => resolve());
  assert((await Promise.all(waiters)).every(result => result.state === 'complete'));
  assert.equal(calls, 52);
});

test('unconfirmed local termination blocks GitLab and routing writes until the recorded group drains', async () => {
  let active = true;
  const calls = [];
  const native = new ProjectWorkflowProcess({run: async (_binary, args, options) => {
    calls.push(args[1]);
    if (calls.length === 1) {
      throw failure('timeout', true, ['group-drain-unconfirmed'], {active: () => active});
    }
    if (args[1] === 'projects-routing') {
      assert.deepEqual(args.slice(2), ['routing', 'apply', options.cwd, '/templates']);
      assert.equal(options.timeout, 180000);
      assert.equal(options.input, undefined);
      return '';
    }
    return '{"state":"complete"}';
  }});
  await assert.rejects(native.gitlab({action:'create'}), error => error.uncertain);
  assert(native.terminationPending());
  await assert.rejects(native.gitlab({action:'create'}), error => error.uncertain === false);
  await assert.rejects(native.applyRouting(), /Repository ready; routing failed/);
  await assert.rejects(native.gitlab({action:'namespaces'}), error => error.uncertain === false);
  assert.deepEqual(calls, ['gitlab-provision']);
  active = false;
  assert.equal(native.terminationPending(), false);
  await native.applyRouting();
  assert.equal((await native.gitlab({action:'create'})).state, 'complete');
});

test('multiple Wizard observers share the original job and preserve an uncertain action on failure', async () => {
  let runs = 0;
  const job = startJob('nested-uncertainty-fixture', async () => {
    runs++;
    throw Object.assign(Error('Fixture uncertain mutation.'), {uncertain:true, action:'wizard-environments-primary'});
  });
  const results = await Promise.all([projectJobResult(job), projectJobResult(job)]);
  assert.equal(runs, 1);
  assert(results.every(value => value === job));
  assert.equal(Object.hasOwn(job, 'completion'), false);
  assert.equal(job.state, 'failed');
  assert.equal(job.uncertain, true);
  assert.equal(job.uncertainAction, 'wizard-environments-primary');
});
