'use strict';
const assert = require('assert');
const fs = require('fs');
const crypto = require('crypto');
const logo = require('../../apps/bootstrapper/dist/common/configurationSignature').default.textLogo;
const {CanonicalSession} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/canonicalSession');
const {environmentHash} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const file = '/system/config/system/.projects.env/.wizard.env', lock = file + '.environments.lock';
const prefix = '# BOOTSTRAPPER_PROJECT=';
const operation = 'a'.repeat(48), token = 'b'.repeat(48);
const receipt = {defaultProject: true, template: 'wizard', state: 'complete', operation: 'registration', namespaceId: 1,
  repository: {id: 1, path: 'root/wizard', defaultBranch: 'main', ciPath: '.system-bootstrapper/ci.yml', systemProject: true},
  wizardWorkflow: {environments: {operation, controller: 'system_bootstrapper_1', settings: {review: {enabled: false}, beta: {enabled: false}}}}};
let current = JSON.parse(JSON.stringify(receipt));
const encode = () => logo + '# body must retain exact whitespace\n\n' + prefix + Buffer.from(JSON.stringify(current)).toString('base64') + '\n\n';
const files = new Map([[file, encode()], ['/system/config/system/.docker.env', 'WIZARD_HOST=production.example.test\nGITLAB_REGISTRY_URL=https://registry.example.test\nROOT_PASSWORD=private-never-return\n']]);
const directories = new Set(), inodes = new Map(); let race, inode = 0, existsRace;
const error = code => Object.assign(new Error(code), {code});
const mockfs = {
  existsSync(name) { if (existsRace) existsRace(name); return files.has(name) || directories.has(name); },
  statSync(name) { if (!directories.has(name)) throw error('ENOENT'); return {dev: 1, ino: inodes.get(name)}; },
  readFileSync(name) { if (!files.has(name)) throw error('ENOENT'); return files.get(name); },
  writeFileSync(name, text, options = {}) { if (options.flag === 'wx' && files.has(name)) throw error('EEXIST'); files.set(name, text); },
  mkdirSync(name, options = {}) { if (directories.has(name)) { if (options.recursive) return; throw error('EEXIST'); } if (race) { const callback = race; race = null; callback(); } directories.add(name); inodes.set(name, ++inode); },
  unlinkSync(name) { if (!files.delete(name)) throw error('ENOENT'); },
  rmdirSync(name) { if ([...files.keys()].some(key => key.startsWith(name + '/'))) throw error('ENOTEMPTY'); if (!directories.delete(name)) throw error('ENOENT'); },
  renameSync(from, to) { if (!files.has(from)) throw error('ENOENT'); files.set(to, files.get(from)); files.delete(from); }
};
const session = new CanonicalSession({files: mockfs, lookup: async () => []});
const run = session.run.bind(session);
(async () => {
  const invalid = require('child_process').spawnSync(process.execPath, [require.resolve('../../apps/bootstrapper/dist/cli/main'), 'project-environments-canonical'], {input: '{"action":"lock","payload":{}}', encoding: 'utf8'});
  assert.equal(invalid.status, 1);
  assert.deepEqual(JSON.parse(invalid.stdout), {ok: false, message: 'Canonical Wizard ownership, reservation, lock, DNS, or receipt check failed.'});

  const publicRead = await run('read', {});
  assert(!JSON.stringify(publicRead).includes('private-never-return'));
  race = () => { current.wizardWorkflow.environments.operation = 'c'.repeat(48); files.set(file, encode()); };
  await assert.rejects(() => run('lock', {operation, token, helper: 'owned'}));
  assert(!directories.has(lock), 'reservation race stranded a lock');
  current.wizardWorkflow.environments.operation = operation; files.set(file, encode());
  await run('lock', {operation, token, helper: 'owned'});
  const before = files.get(file), read = await run('read', {});
  await run('cas', {operation, token, expectedHash: read.contentHash, deployments: {review: {lastPipelineId: 12}}});
  assert.strictEqual(files.get(file).replace(/^# BOOTSTRAPPER_PROJECT=.*$/m, '# MARKER'), before.replace(/^# BOOTSTRAPPER_PROJECT=.*$/m, '# MARKER'));
  await assert.rejects(() => run('cas', {operation, token, expectedHash: read.contentHash, deployments: {}}));
  current = JSON.parse(Buffer.from(files.get(file).split('\n').find(line => line.startsWith(prefix)).slice(prefix.length), 'base64'));
  current.wizardWorkflow.environments.operation = 'd'.repeat(48); files.set(file, encode());
  await assert.rejects(() => run('unlock', {operation, token: 'f'.repeat(48)}));
  assert(directories.has(lock));
  await run('unlock', {operation, token});
  assert(!directories.has(lock), 'owner could not unlock after external reservation change');
  const lost = 'e'.repeat(48);
  await run('unlock', {operation: current.wizardWorkflow.environments.operation, token: lost});
  await assert.rejects(() => run('lock', {operation: current.wizardWorkflow.environments.operation, token: lost, helper: 'delayed'}));
  assert(!directories.has(lock), 'delayed acquisition ignored its durable cancellation token');
  const replaced = '1'.repeat(48), foreign = '2'.repeat(48);
  existsRace = name => {
    if (name === file + '.environments-cancel-' + replaced && files.has(lock + '/owner')) {
      existsRace = null;
      files.set(name, replaced);
      // Cancellation released the old directory; another owner acquired it.
      inodes.set(lock, ++inode);
      files.set(lock + '/owner', JSON.stringify({token: foreign, helper: 'new-owner'}));
    }
  };
  await assert.rejects(() => run('lock', {operation: current.wizardWorkflow.environments.operation, token: replaced, helper: 'old-owner'}));
  assert(directories.has(lock), 'old acquisition removed a replacement mutex');
  assert.strictEqual(JSON.parse(files.get(lock + '/owner')).token, foreign);
  current.repository = {...current.repository, id: 5, namespaceId: 3, path: 'group/wizard',
    managementMode: 'source-primary', ciPath: '.gitlab/primary.yml'};
  current.sourcePrimary = {version: 1, ciFiles: [{path: '.gitlab/primary.yml', sha256: 'a'.repeat(64)}]};
  files.set(file, encode());
  const nativeRead = await run('read', {});
  assert.strictEqual(nativeRead.receipt.repository.id, 5);
  assert.strictEqual(nativeRead.receipt.repository.managementMode, 'source-primary');
  assert.strictEqual(nativeRead.receipt.repository.namespaceId, 3);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(nativeRead.receipt.sourcePrimary)), current.sourcePrimary);
  await run('unlock', {operation: current.wizardWorkflow.environments.operation, token: foreign});
  const environment = current.wizardWorkflow.environments;
  const bindingToken = '3'.repeat(48), boundOperation = environment.operation;
  Object.assign(environment, {
    managementMode: 'system-monorepo', phase: 'ready', sourceLayout: 'system-monorepo-v2',
    systemSource: {id: 4, path: 'example/system', namespaceId: 7, defaultBranch: 'master'},
  });
  environment.settings.beta.enabled = true;
  files.set(file, encode());
  await run('lock', {operation: boundOperation, token: bindingToken, helper: 'operator-binding'});
  const bindingFile = file + '.system-beta.json';
  const selected = {
    version: 2, sourceLayout: 'system-monorepo-v2', operation: boundOperation, environmentHash: environmentHash(environment),
    projectId: 4, projectPath: 'example/system', namespaceId: 7, defaultBranch: 'master', mrIid: 0, pipelineId: 100,
    wizardProjectId: 5, wizardProjectPath: 'group/wizard', wizardDefaultBranch: 'main', candidateJobId: 80,
    sourceCommit: 'a'.repeat(40), wizardSourceTree: 'b'.repeat(40), helperImage: 'sha256:' + 'c'.repeat(64),
    wizardImageId: 'sha256:' + 'd'.repeat(64),
    wizardImageRef: 'registry.example.test/example/system/successor-wizard@sha256:' + 'e'.repeat(64),
  };
  const originalConfig = files.get(file), firstRead = await run('read', {});
  const bind = (binding, selectedRead = firstRead) => run('bind-system-beta', {operation: boundOperation, token: bindingToken,
    expectedHash: selectedRead.contentHash, previousBindingHash: selectedRead.systemBetaBindingHash, binding});
  await assert.rejects(() => bind({...selected, namespaceId: 3}), /differs from.*configured/);
  await assert.rejects(() => bind({...selected, mrIid: 12}), /manual GitLab deployment job/);
  await bind(selected);
  assert.strictEqual(files.get(file), originalConfig, 'Binding changed the Wizard receipt or signed configuration bytes.');
  const boundRead = await run('read', {});
  assert.deepStrictEqual(JSON.parse(JSON.stringify(boundRead.systemBetaBinding)), selected);
  await assert.rejects(() => bind({...selected, pipelineId: 101}), /binding-raced/);
  const priorBinding = files.get(bindingFile);
  await bind({...selected, pipelineId: 101}, boundRead);
  assert.strictEqual(files.get(bindingFile + '.history/' + crypto.createHash('sha256').update(priorBinding).digest('hex') + '.json'), priorBinding);
  current.wizardWorkflow.environments.deployments.beta ||= {};
  current.wizardWorkflow.environments.deployments.beta.active = {projectId: 5}; files.set(file, encode());
  await assert.rejects(async () => bind(selected, await run('read', {})), /Stop and reconcile/);
  delete current.wizardWorkflow.environments.deployments.beta.active; files.set(file, encode());
  current.wizardWorkflow.environments.deployments.beta.stoppedThroughPipelineId = 101; files.set(file, encode());
  await assert.rejects(async () => bind({...selected, pipelineId: 101}, await run('read', {})), /stale System Beta candidate/);
  await run('unlock', {operation: boundOperation, token: bindingToken});
  current.repository.managementMode = 'unknown'; files.set(file, encode());
  await assert.rejects(() => run('read', {}), /ownership/);
  console.log('Canonical receipt: under-lock reservation check, token-owned unlock, exact-byte deployment CAS, hash conflicts and public-setting allowlist passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
