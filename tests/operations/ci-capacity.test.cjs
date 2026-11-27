'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkCapacity, measureDockerStorage } = require('../../apps/bootstrapper/dist/modules/cleanup/capacity');

const gib = 1024 ** 3;

test('capacity measures workspace and actual Docker storage separately and fails closed on unverified storage', async () => {
  const context = {
    root: __dirname, projectId: '27', phase: 'pre', now: Date.now(), retentionHours: 24,
    env: {
      CI_SERVER_URL: 'https://example.test',
      SYSTEM_CI_MIN_MEMORY_GIB: '0',
      SYSTEM_CI_MIN_WORKSPACE_GIB: '0',
      SYSTEM_CI_MIN_DOCKER_GIB: '40',
    }
  };
  const process = {
    async run(binary, args) {
      assert.equal(binary, 'docker');
      const authority=require('../../apps/bootstrapper/dist/modules/cleanup/authority').cleanupAuthority(context.env);
      const volume='system-ci-capacity-'+authority.slice(0,24)+'-27';
      if(args[0]==='volume') {
        if(args[1]==='create'){assert.equal(args.at(-1),volume);return volume;}
        assert.equal(args[1],'inspect');return volume+'|local|local|0|'+authority+'/27';
      }
      assert.equal(args[0], 'run');
      assert.ok(args.includes('--rm'));
      assert.ok(args.includes('--read-only'));
      assert.ok(args.includes('type=volume,source='+volume+',target=/ci-storage,readonly,volume-nocopy'));
      assert.equal(args.some(arg => arg.includes('type=bind')), false);
      return JSON.stringify({volume:String(80*gib),snapshot:String(32*gib),memory:'MemAvailable: 1048576 kB\n'});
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
  assert.equal(report.daemonMemory.availableBytes,gib);
  const wrongOwner={run:async(_binary,args)=>{ assert.equal(args[0],'volume');return 'unverified'; }};
  assert.deepEqual(await measureDockerStorage(context,wrongOwner),{});
  const unavailable = { async run() { throw Error('daemon-unavailable'); } };
  assert.deepEqual(await measureDockerStorage(context, unavailable), {});
  const unverified = await checkCapacity(context, 'platform', unavailable);
  assert.equal(unverified.ready, false);
  assert.equal(unverified.dockerVolumes.status, 'unverified');
  assert.equal(unverified.dockerSnapshots.status, 'unverified');
});
