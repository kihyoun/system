'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { LifecycleService } = require('../../apps/bootstrapper/dist/modules/lifecycle/lifecycle.service');
const { ProjectsRoutingService } = require('../../apps/bootstrapper/dist/modules/projects-routing/projectsRouting.service');
const { LiteralConfiguration } = require('../../apps/bootstrapper/dist/modules/projects-routing/ports');
const { PublicUpgradeRuntimeService } = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeRuntime.service');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-checkout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  return { root, write };
}

test('lifecycle and routing read nested checkout resources and invoke the nested CLI', async (t) => {
  const { root, write } = fixture(t);
  write('apps/bootstrapper/package.json', '{}');
  write('infrastructure/system/.docker.env', 'SYNC_ENABLE=true\n');
  write('infrastructure/gitlab/.docker.env', 'GITLAB_IP=192.0.2.10\n');
  write('infrastructure/system/docker-compose.yml', 'example: ${GITLAB_IP}\n');
  const calls = [];
  const configuration = new LiteralConfiguration();
  const routing = new ProjectsRoutingService({
    run(binary, args, options) {
      calls.push({ binary, args, options });
      return { stdout: '', stderr: '', status: 0 };
    }
  }, configuration);
  const lifecycle = new LifecycleService({
    async run(binary, args, options) {
      calls.push({ binary, args, options });
      return '';
    }
  }, configuration, routing);

  routing.run({ action: 'stop', root });
  assert.equal(calls[0].options.cwd, path.join(root, 'infrastructure/system'));
  assert.equal(calls[0].options.env.GITLAB_IP, '192.0.2.10');

  await lifecycle.sync({ root, state: path.join(root, 'state'), environment: {} }, true);
  assert.deepEqual(calls[1].args, [path.join(root, 'apps/bootstrapper/dist/cli/main.js'), 'api']);
  assert.equal(calls[1].options.cwd, root);
  assert.equal(calls[1].options.timeout, null);
  assert(!fs.existsSync(path.join(root, 'config')));
});

test('public-upgrade fixture copies a nested app into the stable flat runtime', (t) => {
  const { root, write } = fixture(t);
  const runtime = path.join(root, 'fixture');
  fs.mkdirSync(runtime);
  const source = {
    'dist/cli/main.js': 'compiled',
    'node_modules/dependency/index.js': 'dependency',
    'assets/public-runtime.json': 'immutable',
    'package.json': '{}',
  };
  for (const [name, bytes] of Object.entries(source)) {
    write('apps/bootstrapper/' + name, bytes);
  }
  write('infrastructure/gitlab/security-release.json', 'security');
  new PublicUpgradeRuntimeService().copyApplication(root, runtime);
  for (const [name, bytes] of Object.entries(source)) {
    assert.equal(fs.readFileSync(path.join(runtime, name), 'utf8'), bytes);
  }
  assert.equal(fs.readFileSync(path.join(runtime, 'config/gitlab/security-release.json'), 'utf8'), 'security');
  assert(!fs.existsSync(path.join(runtime, 'apps')));
});
