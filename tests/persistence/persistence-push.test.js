'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');

const script = path.resolve(__dirname, '../../apps/bootstrapper/dist/modules/configuration/entry.js');
const {WizardPublicSettingsService} = require('../../apps/bootstrapper/dist/modules/lifecycle/publicSettings.service');
const publicService = new WizardPublicSettingsService();
const publish = publicService.publish.bind(publicService);
const { managedBetaFixture } = require('../shared/coordinated-backup-fixture');
const { environmentHash } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const { record } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const cube = fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8').slice(0, 1184);

function retainWizardAuthority(state) {
  const directory = path.join(state, '.projects.env');
  const managed = managedBetaFixture(cube, environmentHash, record);
  fs.writeFileSync(path.join(directory, '.wizard.env'), managed.wizardEnv, { mode: 0o600 });
  const entries = [
    ['.wizard.env.system-beta.json', managed.bindingText],
    ['.wizard.env.system-review.json', '{"version":1,"fixture":"retained review"}\n'],
    ['.wizard.env.system-beta.json.history/previous.json', '{"version":2,"fixture":"previous beta"}\n'],
    ['.wizard.env.system-review.json.history/previous.json', '{"version":1,"fixture":"previous review"}\n'],
  ];
  const retained = entries.map(([name, content]) => {
    const filename = path.join(directory, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filename, content, { mode: 0o600 });
    return { filename, content, inode: fs.statSync(filename).ino };
  });
  return { managed, retained };
}

function assertRetainedAuthority(records) {
  for (const { filename, content, inode } of records) {
    assert.equal(fs.readFileSync(filename, 'utf8'), content);
    assert.equal(fs.statSync(filename).ino, inode);
    assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
  }
}

// Small stored ZIP fixtures keep this acceptance test independent of Python or
// a zip writer package. Production unzip and rsync execute without stubs.
function zip(entries) {
  const chunks = [], directory = [];
  let offset = 0;
  for (const [name, contents] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(contents);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
    chunks.push(local, filename, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10); end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}

function fixture(t, entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-push-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const runtime = path.join(root, 'runtime'), state = path.join(root, 'state');
  fs.mkdirSync(runtime); fs.mkdirSync(state);
  fs.mkdirSync(path.join(state, '.projects.env'));
  fs.symlinkSync(path.join(state, '.docker.env'), path.join(runtime, '.docker.env'));
  fs.symlinkSync(path.join(state, '.projects.env'), path.join(runtime, '.projects.env'));
  if (entries) fs.writeFileSync(path.join(root, 'bootstrapper.zip'), zip(entries));
  const run = (extraEnv = {}) => spawnSync(process.execPath, [script,'push',path.resolve(__dirname,'../..'),state,path.join(root,'bootstrapper.zip')], {
    cwd: runtime, encoding: 'utf8', env: {...process.env, SYSTEM_CONFIG_DIR: state, ...extraEnv}
  });
  return {root, runtime, state, run};
}

test('ZIP Push recreates a reset main file through canonical state and keeps runtime link', t => {
  const {runtime, state, run} = fixture(t, {'.docker.env': 'export SETTING=restored\n'});
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(state, '.docker.env'), 'utf8'), 'export SETTING=restored\n');
  assert.equal(fs.lstatSync(path.join(runtime, '.docker.env')).isSymbolicLink(), true);
  assert.equal(fs.statSync(path.join(state, '.docker.env')).mode & 0o777, 0o600);
});

test('archive replaces ordinary ENV entries and preserves server-owned Wizard binding and history', t => {
  const {state, run} = fixture(t, {
    '.docker.env': '# main\n', '.projects.env/.app.env': 'updated project',
    '.projects.env/.new.env': 'new project', '.projects.env/.wizard.env': 'archive wizard',
  });
  const authority = retainWizardAuthority(state);
  const projects = path.join(state, '.projects.env');
  fs.writeFileSync(path.join(projects, '.app.env'), 'previous project');
  fs.writeFileSync(path.join(projects, '.old.env'), 'removed project');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(projects, '.wizard.env'), 'utf8'), authority.managed.wizardEnv);
  assert.equal(fs.readFileSync(path.join(projects, '.app.env'), 'utf8'), 'updated project');
  assert.equal(fs.readFileSync(path.join(projects, '.new.env'), 'utf8'), 'new project');
  assert.equal(fs.existsSync(path.join(projects, '.old.env')), false);
  assertRetainedAuthority(authority.retained);
});

test('failed route-only Push restores previous ENV without removing or rewriting Wizard authority', t => {
  const main = cube + '\nGITLAB_HOST="gitlab.example.test"\nGITLAB_RUNNER_SCALE="1"\n';
  const previous = cube + '\nPROJECT_NAME="app"\nPROJECT_TEMPLATE="react"\nUSE_PROD_HOST="false"\n' +
    'USE_BETA_HOST="false"\nUSE_REVIEW_HOST="false"\n';
  const incoming = previous.replace('USE_REVIEW_HOST="false"', 'USE_REVIEW_HOST="true"') +
    'REVIEW_HOST="review.example.test"\nREVIEW_DOMAIN_MODE="1"\nREVIEW_DEPLOY_MODE="0"\n';
  const f = fixture(t, {'.docker.env': main, '.projects.env/.app.env': incoming});
  const authority = retainWizardAuthority(f.state);
  const projects = path.join(f.state, '.projects.env');
  const app = path.join(projects, '.app.env');
  fs.writeFileSync(app, previous, { mode: 0o600 });
  fs.writeFileSync(path.join(f.state, '.docker.env'), main, { mode: 0o600 });
  const trace = path.join(f.root, 'routing-entry.json');
  const hook = path.join(f.root, 'routing-failure.cjs');
  const service = require.resolve('../../apps/bootstrapper/dist/modules/projects-routing/projectsRouting.service');
  fs.writeFileSync(hook, `const assert=require('node:assert/strict'),fs=require('node:fs');
    const {ProjectsRoutingService}=require(${JSON.stringify(service)});
    ProjectsRoutingService.prototype.run=function(command){
      assert.equal(command.action,'apply');assert.deepEqual(command.projects,['app']);
      const authority=${JSON.stringify(authority.retained)};
      fs.writeFileSync(${JSON.stringify(trace)},JSON.stringify({
        applied:fs.readFileSync(${JSON.stringify(app)},'utf8')===${JSON.stringify(incoming)},
        retained:authority.every(({filename,content,inode})=>fs.existsSync(filename)&&
          fs.statSync(filename).ino===inode&&fs.readFileSync(filename,'utf8')===content),
      }));
      throw Error('fixture-routing-apply-failed');
    };`);
  // Replace the route apply only. The public entry, archive extraction, native
  // rsync project snapshot/apply/undo and ownership barrier remain real.
  const result = f.run({ NODE_OPTIONS: '--require=' + JSON.stringify(hook) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture-routing-apply-failed/);
  assert.doesNotMatch(result.stdout, /Ready\./);
  assert.equal(fs.readFileSync(app, 'utf8'), previous);
  assert.equal(fs.readFileSync(path.join(f.state, '.docker.env'), 'utf8'), main);
  assert.equal(fs.readFileSync(path.join(projects, '.wizard.env'), 'utf8'), authority.managed.wizardEnv);
  assert.deepEqual(JSON.parse(fs.readFileSync(trace, 'utf8')), { applied: true, retained: true });
  assertRetainedAuthority(authority.retained);
  assert(!fs.existsSync(path.join(f.state, '.storage-operation-lock')));
  assert(!fs.existsSync(path.join(projects, '.wizard.env.environments.lock')));
});

test('corrupt archives fail without reporting success or modifying saved configuration', t => {
  const {root, state, run} = fixture(t);
  fs.writeFileSync(path.join(root, 'bootstrapper.zip'), 'corrupt');
  fs.writeFileSync(path.join(state, '.docker.env'), 'original');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /Ready\./);
  assert.equal(fs.readFileSync(path.join(state, '.docker.env'), 'utf8'), 'original');
});

test('failed project copy propagates failure and restores owned Wizard receipt', t => {
  const {root, state, run} = fixture(t, {'.projects.env/.app.env': 'new'});
  const owned = '# BOOTSTRAPPER_PROJECT=' + Buffer.from(JSON.stringify({defaultProject: true, template: 'wizard'})).toString('base64') + '\n';
  fs.writeFileSync(path.join(state, '.projects.env/.wizard.env'), owned);
  const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
  const rsync = path.join(bin, 'rsync');
  fs.writeFileSync(rsync, '#!/bin/sh\nrm -f "$SYSTEM_CONFIG_DIR/.projects.env/.wizard.env"\nexit 23\n', {mode: 0o755});
  const result = run({PATH: bin + ':' + process.env.PATH});
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /Ready\./);
  assert.equal(fs.readFileSync(path.join(state, '.projects.env/.wizard.env'), 'utf8'), owned);
});

test('failed main copy does not report success or replace the saved file', t => {
  const {root, state, run} = fixture(t, {'.docker.env': 'replacement'});
  fs.writeFileSync(path.join(state, '.docker.env'), 'original');
  const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'cp'), '#!/bin/sh\nexit 17\n', {mode: 0o755});
  const result = run({PATH: bin + ':' + process.env.PATH});
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /Ready\./);
  assert.equal(fs.readFileSync(path.join(state, '.docker.env'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(state).filter(name => name.startsWith('.push-config.')), []);
});

test('normal ZIP Push preserves public settings for startup generation and explicit clearing', t => {
  const cube = fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8').slice(0, 1184);
  const source = cube + '\nexport WIZARD_OPERATOR_NAME="Published Operator"\n' +
    'export WIZARD_OPERATOR_ADDRESS="Line 1\nLine 2"\nexport WIZARD_OPERATOR_EMAIL="operator@example.test"\n' +
    'export WIZARD_PRIVACY_TEXT="Quoted \\"text\\" and literal \\$HOME"\nexport SYNC_PASS="never-public"\n';
  const f = fixture(t, {'.docker.env': source}), publicDir = path.join(f.root, 'public');
  fs.mkdirSync(publicDir);
  const result = f.run(); assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(f.state, '.docker.env'), 'utf8'), source);
  publish(path.join(f.state, '.docker.env'), publicDir);
  let published = JSON.parse(fs.readFileSync(path.join(publicDir, 'privacy-instance.json'), 'utf8'));
  assert.equal(published.operatorName, 'Published Operator');
  assert.equal(published.operatorAddress, 'Line 1\nLine 2');
  assert.equal(published.additionalPrivacyText, 'Quoted "text" and literal $HOME');
  assert.doesNotMatch(JSON.stringify(published), /never-public|SYNC_PASS/);
  fs.writeFileSync(path.join(f.root, 'bootstrapper.zip'), zip({'.docker.env': cube + '\nexport WIZARD_OPERATOR_NAME=""\n'}));
  const cleared = f.run(); assert.equal(cleared.status, 0, cleared.stderr);
  publish(path.join(f.state, '.docker.env'), publicDir);
  published = JSON.parse(fs.readFileSync(path.join(publicDir, 'privacy-instance.json'), 'utf8'));
  assert.equal(published.operatorName, '');
});

test('ZIP Push validates aliases against its complete new project set before any saved-state mutation', t => {
  const cube = fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8').slice(0, 1184);
  const main = cube + '\nWIZARD_ENABLE="true"\nWIZARD_HOST="wizard.example.test"\nWIZARD_DOMAIN_MODE="2"\n' +
    'WIZARD_SSL="/ssl/example/cert.pem"\nWIZARD_SSL_KEY="/ssl/example/key.pem"\nWIZARD_ALIASES="example.test"\n';
  const project = cube + '\nUSE_PROD_HOST="true"\nPROD_HOST="example.test"\nPROD_DOMAIN_MODE="2"\n';
  const f = fixture(t, {'.docker.env': main, '.projects.env/.conflict.env': project});
  fs.writeFileSync(path.join(f.state, '.docker.env'), 'original main');
  fs.writeFileSync(path.join(f.state, '.projects.env/.retained.env'), 'original project');
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /project host/);
  assert.doesNotMatch(result.stdout, /Ready\./);
  assert.equal(fs.readFileSync(path.join(f.state, '.docker.env'), 'utf8'), 'original main');
  assert.deepEqual(fs.readdirSync(path.join(f.state, '.projects.env')), ['.retained.env']);
  assert.equal(fs.readFileSync(path.join(f.state, '.projects.env/.retained.env'), 'utf8'), 'original project');
});

test('uncertain import subprocess completion retains shared barriers and does not rewrite saved input', t => {
  const f=fixture(t,{'.docker.env':'replacement'});
  fs.writeFileSync(path.join(f.state,'.docker.env'),'previous');
  const {ConfigurationService}=require('../../apps/bootstrapper/dist/modules/configuration/configuration.service');
  const {ProcessFailure}=require('../../apps/bootstrapper/dist/common/runtime/process');
  const service=new ConfigurationService({run(){throw new ProcessFailure('unzip',null,'SIGTERM',true);}},{run(){throw Error('routing must not run');}});
  assert.throws(()=>service.push({root:f.root,state:f.state,archive:path.join(f.root,'bootstrapper.zip')}),ProcessFailure);
  assert(fs.existsSync(path.join(f.state,'.storage-operation-lock/startup-owner.json')));
  assert(fs.existsSync(path.join(f.state,'.projects.env/.wizard.env.environments.lock')));
  assert.equal(fs.readFileSync(path.join(f.state,'.docker.env'),'utf8'),'previous');
});
