'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkCapacity, measureDockerStorage } = require('../../dist/modules/cleanup/capacity');

const gib = 1024 ** 3;

test('capacity measures workspace and actual Docker storage separately and fails closed on unverified storage', async () => {
  const context = {
    root: __dirname, projectId: '27', phase: 'pre', now: Date.now(), retentionHours: 24,
    env: {
      SYSTEM_CI_MIN_MEMORY_GIB: '0',
      SYSTEM_CI_MIN_WORKSPACE_GIB: '0',
      SYSTEM_CI_MIN_DOCKER_GIB: '40',
    }
  };
  const process = {
    async run(binary, args) {
      assert.equal(binary, 'docker');
      assert.equal(args[0], 'run');
      assert.ok(args.includes('--rm'));
      assert.ok(args.includes('--read-only'));
      assert.ok(args.includes('type=volume,target=/ci-storage,readonly,volume-nocopy'));
      assert.equal(args.some(arg => arg.includes('type=bind')), false);
      return '20971520 4096\n8388608 4096\n';
    }
  };
  const report = await checkCapacity(context, 'platform', process);
  assert.equal(report.memory.status, 'ready');
  assert.equal(report.workspace.status, 'ready');
  assert.deepEqual(report.dockerVolumes,
    { status: 'ready', availableBytes: 80 * gib, requiredBytes: 40 * gib });
  assert.deepEqual(report.dockerSnapshots,
    { status: 'insufficient', availableBytes: 32 * gib, requiredBytes: 40 * gib });
  assert.equal(report.ready, false);
  const unavailable = { async run() { throw Error('daemon-unavailable'); } };
  assert.deepEqual(await measureDockerStorage(context, unavailable), {});
  const unverified = await checkCapacity(context, 'platform', unavailable);
  assert.equal(unverified.ready, false);
  assert.equal(unverified.dockerVolumes.status, 'unverified');
  assert.equal(unverified.dockerSnapshots.status, 'unverified');
});
