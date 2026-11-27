'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { cleanupAuthority } = require('../../dist/modules/cleanup/authority');
const { buildWithJobCache } = require('../../dist/modules/cleanup/buildCache');
const { BuildCleanupBackend } = require('../../dist/modules/cleanup/buildCleanupBackend');
const { buildkitImage } = require('../../dist/modules/project-ci/deliveryPolicy');

const ownerLabel = 'org.system-bootstrapper.ci.build-cache';
const projectLabel = ownerLabel + '.project';
const authorityLabel = 'org.system-bootstrapper.cleanup-authority';
const created = '2026-04-03T13:20:13.111Z';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-cache-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    GITLAB_CI: 'true',
    CI_SERVER_URL: 'https://gitlab.example.test',
    CI_PROJECT_ID: '27',
    CI_JOB_ID: '53',
    SYSTEM_CI_BUILDKIT_MAX_GIB: '7',
    SYSTEM_CI_BUILDKIT_FREE_GIB: '4',
    SYSTEM_CI_BUILDKIT_MAX_HOURS: '5',
  };
  const calls = [];
  const volumes = new Map();
  const containers = new Map();
  const fault = { copy: false, removeVolume: false };
  const argsFor = (args, flag) => args
    .flatMap((argument, index) => argument === flag ? [args[index + 1]] : []);
  const transport = {
    async run(binary, args, options) {
      assert.equal(binary, 'docker');
      calls.push({ args, options });
      const [kind, command] = args;

      if (kind === 'buildx') {
        return '';
      }
      if (kind === 'exec') {
        const [, id, executable, mode] = args;
        assert.equal(executable, 'buildctl');
        assert.equal(mode, 'du');
        assert.ok(containers.has(id));
        if (args.includes('--filter')) {
          assert.ok(args.includes('inuse'));
          return containers.get(id).active ? '2\n' : '0\n';
        }
        return '512\n-1\n1024\n\n';
      }

      const names = argsFor(args, '--name');
      const filters = argsFor(args, '--filter');
      const labels = Object.fromEntries(argsFor(args, '--label').map(label => label.split('=')));
      const objects = kind === 'volume' ? volumes : containers;

      if (command === 'ls') {
        return [...objects.entries()].filter(([, item]) => filters.every(filter => {
          const [field, key, value] = filter.split('=');
          if (field === 'name') {
            return new RegExp(key).test(item.Name);
          }
          assert.equal(field, 'label');
          return item.Labels?.[key] === value;
        })).map(([id]) => id).join('\n');
      }
      if (command === 'inspect') {
        assert.ok(objects.has(args[2]), 'inspected the complete expected identifier');
        return JSON.stringify([objects.get(args[2])]);
      }
      if (command === 'create') {
        const [name] = names;
        if (kind === 'volume') {
          volumes.set(name, { Name: name, Labels: labels, Driver: 'local', CreatedAt: created });
          return name;
        }
        assert.ok(args.includes('--privileged'));
        assert.ok(args.includes(buildkitImage));
        const id = String(containers.size + 1).repeat(64);
        const stateName = argsFor(args, '--mount')[0].split(',')[1].split('=')[1];
        containers.set(id, {
          Name: '/' + name,
          Id: id,
          Created: created,
          Config: { Image: buildkitImage, Labels: labels, Cmd: args.slice(-2) },
          HostConfig: { Privileged: true },
          State: { Running: false },
          Mounts: [{ Name: stateName, Type: 'volume', Destination: '/var/lib/buildkit', RW: true }],
        });
        return id + '\n';
      }
      if (command === 'cp') {
        if (fault.copy) {
          throw Error('interrupted-builder-config');
        }
        const id = args[3].split(':')[0];
        containers.get(id).policy = fs.readFileSync(args[2], 'utf8');
        return '';
      }
      if (command === 'start' || command === 'stop') {
        containers.get(args.at(-1)).State.Running = command === 'start';
        return '';
      }
      if (command === 'rm') {
        const id = args.at(-1);
        if (kind === 'volume') {
          if (fault.removeVolume) {
            throw Error('interrupted-volume-removal');
          }
          assert.ok([...containers.values()].every(container => container.Mounts[0].Name !== id));
        }
        assert.ok(objects.delete(id));
        return '';
      }
      throw Error('unexpected Docker command: ' + args.join(' '));
    }
  };
  const context = {
    env, root, projectId: env.CI_PROJECT_ID, jobId: env.CI_JOB_ID, phase: 'pre',
    now: Date.parse(created) + 86400001, retentionHours: 24,
  };
  const build = (options = {}, args = ['build', '--provenance=false', '--sbom=false', '-t', 'example:ci', '-']) =>
    buildWithJobCache(transport, args, { cwd: root, env, timeout: null, ...options });
  return { root, env, calls, containers, volumes, fault, context, build, backend: new BuildCleanupBackend(transport) };
}

test('trusted builds keep original inputs and flags, reuse owned job cache, and isolate jobs', async t => {
  const f = fixture(t);
  const auth = path.join(f.root, 'docker-auth');
  const archive = path.join(f.root, 'context.tar');
  const signal = new AbortController().signal;
  const upstream = ['--config', auth, 'build', '--provenance=false', '--sbom=false', '-t', 'example:ci', '-'];
  const output = () => undefined;
  await f.build({ inputFile: archive, signal, inherit: true, inheritGroup: true, output }, upstream);
  for (const call of f.calls.slice(0, -1)) {
    assert.equal(call.options.inputFile, undefined);
    assert.equal(call.options.output, undefined);
    assert.equal(call.options.inherit, undefined);
    assert.equal(call.options.inheritGroup, true);
  }
  assert.equal(f.calls.at(-1).options.inherit, true);
  assert.equal(f.calls.at(-1).options.output, output);
  const jobId = '54';
  await Promise.all([
    f.build({ inputFile: archive }),
    f.build({ env: { ...f.env, CI_JOB_ID: jobId } }),
  ]);

  assert.equal(f.containers.size, 2);
  assert.equal(f.volumes.size, 2);
  for (const container of f.containers.values()) {
    assert.equal(container.Config.Labels[authorityLabel], cleanupAuthority(f.env));
    assert.equal(container.Config.Labels[projectLabel], '27');
    assert.match(container.policy, /maxUsedSpace = 7516192768/);
    assert.match(container.policy, /minFreeSpace = 4294967296/);
    assert.match(container.policy, /keepDuration = "5h"/);
  }

  const builds = f.calls.filter(({ args }) => args[0] === 'buildx' && args[1] === 'build');
  assert.equal(builds.length, 3);
  const first = builds[0];
  assert.deepEqual(first.args.slice(4), ['--load', ...upstream.slice(3)]);
  assert.equal(first.options.env.DOCKER_CONFIG, auth);
  assert.equal(first.options.inputFile, archive);
  assert.equal(first.options.signal, signal);
  assert.equal(first.options.timeout, null);
  for (const { args, options } of f.calls.filter(({ args }) => args[0] === 'buildx')) {
    assert.equal(fs.existsSync(options.env.BUILDX_CONFIG), false);
    if (args[1] === 'create') {
      assert.ok(args.includes('remote'));
      assert.match(args.at(-1), /^docker-container:\/\/[0-9a-f]{64}$/);
      assert.equal(args.includes('--use'), false);
    }
  }
  assert.equal(f.calls.some(({ args }) => args.includes('prune')), false);
});

test('cleanup skips active builds, rechecks agreement before deletion, and keeps foreign resources', async t => {
  const f = fixture(t);
  await f.build();
  await f.build({ env: { ...f.env, CI_JOB_ID: '54', CI_SERVER_URL: 'https://other.example.test' } });
  const [container] = f.containers.values();
  container.active = true;
  const [active] = await f.backend.inventory(f.context);
  assert.match(active.protectedReason, /in use/);
  await assert.rejects(f.backend.remove(active, f.context), /identity-or-activity-changed/);

  container.active = false;
  const [resource] = await f.backend.inventory(f.context);
  assert.equal(resource.estimatedBytes, 1536);
  assert.equal(resource.jobId, f.env.CI_JOB_ID);
  assert.equal(resource.protectedReason, undefined);

  container.active = true;
  await assert.rejects(f.backend.remove(resource, f.context), /identity-or-activity-changed/);
  container.active = false;
  container.Config.Labels[ownerLabel] = 'f'.repeat(32);
  await assert.rejects(f.backend.remove(resource, f.context), /identity-or-activity-changed/);
  container.Config.Labels[ownerLabel] = resource.id.split(':')[1];
  await f.backend.remove(resource, f.context);
  assert.equal(f.containers.size, 1);
  assert.equal(f.volumes.size, 1);
  assert.deepEqual(await f.backend.inventory(f.context), []);
  assert.equal(f.calls.some(({ args }) => args.includes('prune') || args.includes('--force')), false);
});

test('an interrupted build and partial removal reconcile on subsequent inventory', async t => {
  const f = fixture(t);
  f.fault.copy = true;
  await assert.rejects(f.build(), /interrupted-builder-config/);
  const [partial] = await f.backend.inventory(f.context);
  assert.equal(partial.protectedReason, undefined);
  assert.equal(partial.estimatedBytes, undefined);

  f.fault.removeVolume = true;
  await assert.rejects(f.backend.remove(partial, f.context), /interrupted-volume-removal/);
  assert.equal(f.containers.size, 0);
  assert.equal(f.volumes.size, 1);
  const [orphan] = await f.backend.inventory(f.context);
  assert.match(orphan.id, /^volume:/);
  assert.notEqual(orphan.id, partial.id);
  await assert.rejects(f.backend.remove(partial, f.context), /identity-or-activity-changed/);
  f.fault.removeVolume = false;
  await f.backend.remove(orphan, f.context);
  assert.equal(f.volumes.size, 0);
});
