'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {exportFixture,pairedZip,managedBetaFixture,checksum}=require('../shared/coordinated-backup-fixture');
const {inventory,payloadRoots}=require('../../apps/bootstrapper/dist/modules/storage/manifest');
const core=require('../../apps/bootstrapper/dist/modules/storage/coordinatedBackup');
const normalizePreview=require('../../apps/bootstrapper/dist/common/runtime/previewSettings').normalizePreview;
const backup={...core,capture: state=>core.capture(state,normalizePreview),runWorkflow: options=>core.runWorkflow({...options,normalizePreview})};
const seedOperation=require('../../apps/bootstrapper/dist/modules/storage/lease');
const logo=fs.readFileSync(path.join(__dirname,'../../apps/bootstrapper/src/common/configurationSignature.ts'),'utf8').match(/return `([\s\S]*?)`;/)[1];
const helperName='system-storage-harvest-'+'a'.repeat(24);
function fixture(run) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'coordinated-backup-'));
  try {
    const state=path.join(root,'state'),seed=path.join(root,'seed'),certbot=path.join(root,'certbot'),id='a'.repeat(32);
    for(const dir of [state,seed,certbot,path.join(state,'.projects.env'),backup.directory(state,id)]) fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(state,'.docker.env'),logo+"\nGITLAB_IMAGE='gitlab/test:1'\n");
    fs.writeFileSync(path.join(state,'.projects.env/.wizard.env'),logo+"\nPROJECT_NAME='wizard'\n");
    const publish=generation=>{
      const snapshot=path.join(seed,'snapshots',generation);
      for(const directory of payloadRoots) fs.mkdirSync(path.join(snapshot,directory),{recursive:true});
      fs.writeFileSync(path.join(snapshot,'manifest.json'),JSON.stringify({format:'system-bootstrapper-seed-v2',consistency:'gitlab-stopped',entries:inventory(snapshot),runnerImage:'',completedAt:'2026-01-01T00:00:00.000Z',gitlabImage:'gitlab/test:1',gitlabImageId:'sha256:'+'b'.repeat(64)}));
      if(fs.existsSync(path.join(seed,'current')))fs.unlinkSync(path.join(seed,'current'));
      fs.symlinkSync('snapshots/'+generation,path.join(seed,'current'));
    };
    publish('old');run({state,seed,certbot,id,publish});
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}
test('native lease spans exact capture, Harvest and export; prior generations retained',()=>fixture(options=>{
  const held=new seedOperation.StorageLease(options.state,{operation:'harvest'});
  try {
    const result=backup.runWorkflow({...options,harvest:token=>{
      assert.equal(fs.readFileSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock/coordinated-owner'),'utf8'),token);
      assert.throws(()=>new seedOperation.StorageLease(options.state,{}),/storage-operation-busy/);
      options.publish('new');
    },exporter:(input,output)=>{
      const captured=JSON.parse(fs.readFileSync(input));
      assert.equal(captured.seedAssociation.generation,'new');
      assert.deepEqual(captured.seedAssociation.configurationFiles,backup.checksums(backup.capture(options.state)));
      assert.ok(fs.existsSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock')));
      exportFixture(input,output);
    }});
    assert.equal(result.state,'ready');assert.equal(result.seed.status,'completed');
    assert.ok(fs.existsSync(path.join(options.seed,'snapshots/old/manifest.json')));
    assert.ok(!fs.existsSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock')));
    assert.ok(!fs.existsSync(path.join(backup.directory(options.state,options.id),'configuration-input.json')));
  } finally {held.release(true);}
}));
test('Harvest failure preserves prior current and never attempts export',()=>fixture(options=>{
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>{throw Error('seed-copy-failed');},exporter:()=>assert.fail('must not export')}),/seed-copy-failed/);
  assert.equal(backup.completed(options.seed).generation,'old');
  assert.equal(JSON.parse(fs.readFileSync(path.join(backup.directory(options.state,options.id),'status.json'))).state,'failed');
}));
for(const failure of ['export','changed','resumption'])test(failure+' failure reports partial and retains completed Seed',()=>fixture(options=>{
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>{
    options.publish('new');
    if(failure==='changed')fs.appendFileSync(path.join(options.state,'.docker.env'),"CHANGED='yes'\n");
    if(failure==='resumption')throw Error('seed-copy-failed');
  },exporter:()=>{throw Error('configuration-export-failed');}}));
  const result=JSON.parse(fs.readFileSync(path.join(backup.directory(options.state,options.id),'status.json')));
  assert.equal(result.state,'partial');assert.equal(result.configuration.status,'unavailable');assert.equal(result.seed.generation,'new');
  assert.equal(result.seed.status,failure==='resumption'?'completed-resumption-unconfirmed':'completed');
  assert.ok(fs.existsSync(path.join(options.seed,'snapshots/old/manifest.json')));
}));
test('uncertain child preserves TLS lease and reports no matching ZIP',()=>fixture(options=>{
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>{const error=Error('seed-copy-failed');error.uncertain=true;throw error;},exporter:()=>assert.fail()}));
  assert.ok(fs.existsSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock')));
}));
test('renewal lease conflicts fail before Harvest without removing another owner',()=>fixture(options=>{
  fs.mkdirSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock'));
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>assert.fail(),exporter:()=>assert.fail()}),/certificate-operation-busy/);
  assert.ok(fs.existsSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock')));
}));
test('TLS cleanup uncertainty preserves verified bytes without claiming operation settlement',()=>fixture(options=>{
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>options.publish('new'),exporter:(input,output)=>{
    exportFixture(input,output);
    fs.writeFileSync(path.join(options.certbot,'.system-bootstrapper-certificate-lock/other-owner'),'must not remove');
  }}),/certificate-lease-cleanup-failed/);
  const result=JSON.parse(fs.readFileSync(path.join(backup.directory(options.state,options.id),'status.json')));
  assert.equal(result.state,'interrupted');assert.equal(result.configuration.status,'ready');
  assert.equal(result.error,'certificate-lease-cleanup-failed');
  assert.ok(result.pairVerifiedAt);
}));
test('a failed Harvest retains its original outcome if TLS lease cleanup also fails',()=>fixture(options=>{
  const primary=Error('seed-copy-failed');
  const certificateLock=path.join(options.certbot,'.system-bootstrapper-certificate-lock');
  assert.throws(()=>backup.runWorkflow({...options,harvest:()=>{
    fs.writeFileSync(path.join(certificateLock,'other-owner'),'must not remove');
    throw primary;
  },exporter:()=>assert.fail('must not export')}),error=>
    error.uncertain&&error.cause===primary&&error.secondaryFailure.code==='certificate-lease-cleanup-failed');
  const result=JSON.parse(fs.readFileSync(path.join(backup.directory(options.state,options.id),'status.json')));
  assert.equal(result.error,primary.message);
  assert.equal(result.phase,'needs-inspection');
  assert(fs.existsSync(certificateLock));
}));
test('stopped helper with unreleased global lease cannot publish ready after interruption',()=>fixture(options=>{
  const root=backup.directory(options.state,options.id);
  backup.writeStatus(root,{id:options.id,state:'ready',configuration:{status:'ready'}});
  fs.mkdirSync(path.join(options.state,'.storage-operation-lock'));
  assert.equal(backup.helperCompleted(options.state,options.id,helperName),false);
  const result=JSON.parse(fs.readFileSync(path.join(root,'status.json')));
  assert.equal(result.state,'interrupted');assert.equal(result.configuration.status,'unavailable');
  assert.equal(result.error,'storage-lease-release-unconfirmed');
  assert.equal(result.helperCompletedAt,undefined);
}));
test('the ready pair gains its helper completion marker only after the live barriers clear',()=>fixture(options=>{
  const root=backup.directory(options.state,options.id);
  backup.writeStatus(root,{id:options.id,state:'ready',configuration:{status:'ready'}});
  assert.equal(backup.helperCompleted(options.state,options.id,helperName),true);
  const result=JSON.parse(fs.readFileSync(path.join(root,'status.json')));
  assert.equal(result.state,'ready');
  assert(Number.isFinite(Date.parse(result.helperCompletedAt)));
}));
test('a successor operation can hold both leases while the completed backup is published',()=>fixture(options=>{
  const root=backup.directory(options.state,options.id);
  const held=new seedOperation.StorageLease(options.state,{helperName,
    operation:'harvest',imageId:'sha256:'+'c'.repeat(64)});
  held.acquireEnvironment();
  backup.writeStatus(root,{id:options.id,state:'ready',configuration:{status:'ready'}});
  held.release(true);

  const successor=new seedOperation.StorageLease(options.state,{
    helperName:'system-storage-restore-'+'b'.repeat(24),operation:'restore',imageId:'sha256:'+'e'.repeat(64),
  });
  successor.acquireEnvironment();
  const owner=fs.readFileSync(successor.owner,'utf8');
  assert.equal(backup.helperCompleted(options.state,options.id,helperName),true);
  assert.equal(fs.readFileSync(successor.owner,'utf8'),owner);
  assert(fs.existsSync(successor.environment));
  const result=JSON.parse(fs.readFileSync(path.join(root,'status.json')));
  assert.equal(result.state,'ready');
  assert(Number.isFinite(Date.parse(result.helperCompletedAt)));
  successor.release(true);
}));
test('native capture exports validated portable preview intent without server IDs or evidence',()=>fixture(options=>{
  const intent={version:1,namespace:'team',wizard:{mode:'import',project:'wizard-source',origin:'https://github.com/example/wizard.git'},
    review:{enabled:true,host:'review.example.test',ssl:'/ssl/review/fullchain.pem',sslKey:'/ssl/review/privkey.pem'},
    beta:{enabled:false,host:'',ssl:'',sslKey:''}};
  fs.writeFileSync(path.join(options.state,'preview-setup.json'),JSON.stringify({settings:intent,operation:'server-only',projects:{wizard:{id:991}},pipeline:{id:992},token:'must-not-copy'}));
  const input=backup.capture(options.state);
  assert.deepEqual(input.previewSetup,intent);
  assert.ok(!JSON.stringify(input).includes('server-only'));
  assert.ok(!JSON.stringify(input).includes('must-not-copy'));
  fs.writeFileSync(path.join(options.state,'preview-setup.json'),JSON.stringify({settings:{...intent,projects:{id:991}}}));
  assert.throws(()=>backup.capture(options.state));
}));

const { environmentHash } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const { record } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const { readBackupConfiguration, readBackupPair } = require('../../apps/bootstrapper/dist/modules/storage/backupPair');
const { ConfigurationBackupArchive } = require('../../apps/bootstrapper/dist/common/runtime/configurationBackupArchive');

function configureManagedBeta(state) {
  const project = path.join(state, '.projects.env/.wizard.env');
  const filename = project + '.system-beta.json';
  const managed = managedBetaFixture(logo, environmentHash, record);
  fs.writeFileSync(project, managed.wizardEnv);
  fs.chmodSync(project, 0o600);
  fs.writeFileSync(filename, managed.bindingText, { mode: 0o600 });
  return { ...managed, filename };
}

test('coordinated capture verifies the exact managed Beta authority in both recovery JSON records', () => fixture(options => {
  const managed = configureManagedBeta(options.state);
  const status = backup.runWorkflow({
    ...options, harvest: () => options.publish('new'), exporter: exportFixture,
  });
  assert.equal(status.state, 'ready');
  assert(backup.helperCompleted(options.state, options.id, helperName));
  const { bytes } = readBackupPair(options.state, options.id, options.seed);
  const archive = new ConfigurationBackupArchive(bytes);
  const recovery = JSON.parse(archive.read('recovery.json'));
  const serialized = JSON.parse(archive.read('bootstrapper.json'));
  assert.deepEqual(recovery, serialized.recovery);
  assert.deepEqual(recovery.seed.systemBetaBinding, {
    content: managed.bindingText, sha256: checksum(managed.bindingText),
  });
  assert.equal(archive.read('.projects.env/.wizard.env').toString(), managed.wizardEnv);
  assert(!archive.names().includes('.projects.env/.wizard.env.system-beta.json'));
  assert(!recovery.seed.configurationFiles.some(entry => entry.filename.endsWith('.json')));
}));

test('a valid replacement binding during Harvest withholds the ZIP and retains completed Seed', () => fixture(options => {
  const managed = configureManagedBeta(options.state);
  assert.throws(() => backup.runWorkflow({
    ...options, harvest() {
      options.publish('new');
      const next = { ...managed.binding, candidateJobId: managed.binding.candidateJobId + 1 };
      fs.writeFileSync(managed.filename, JSON.stringify(next) + '\n');
    },
    exporter: () => assert.fail('the binding changed during Harvest'),
  }), /configuration-changed-during-backup/);
  assert.equal(backup.completed(options.seed).generation, 'new');
  const status = JSON.parse(fs.readFileSync(path.join(backup.directory(options.state, options.id), 'status.json')));
  assert.equal(status.configuration.status, 'unavailable');
}));

test('a coordinated exporter that omits only the captured binding cannot declare a pair ready', () => fixture(options => {
  configureManagedBeta(options.state);
  assert.throws(() => backup.runWorkflow({
    ...options, harvest: () => options.publish('new'),
    exporter(input, output) {
      const captured = JSON.parse(fs.readFileSync(input, 'utf8'));
      delete captured.seedAssociation.systemBetaBinding;
      const files = [['.docker.env', captured.main.data], ...captured.projects.map(
        file => ['.projects.env/' + file.filename, file.data],
      )];
      fs.writeFileSync(output, pairedZip(captured.seedAssociation, files), { mode: 0o600 });
    },
  }), /configuration-backup-system-beta-binding-mismatch/);
  const status = JSON.parse(fs.readFileSync(path.join(backup.directory(options.state, options.id), 'status.json')));
  assert.equal(status.state, 'partial');
  assert.equal(status.configuration.status, 'unavailable');
  assert.equal(backup.completed(options.seed).generation, 'new');
  assert.throws(() => readBackupConfiguration(options.state, options.id), /configuration-backup-unavailable/);
  assert.throws(() => readBackupPair(options.state, options.id, options.seed), /configuration-backup-unavailable/);
}));

test('native capture rejects a symlink at the canonical binding path without reading through it', () => fixture(options => {
  const managed = configureManagedBeta(options.state);
  const foreign = path.join(options.state, 'foreign-bindings.json');
  fs.renameSync(managed.filename, foreign);
  fs.symlinkSync(foreign, managed.filename);
  const reads = [];
  const original = fs.openSync;
  fs.openSync = (filename, flags, ...args) => {
    if (filename === foreign || filename === managed.filename) reads.push({ filename, flags });
    return original(filename, flags, ...args);
  };
  try {
    assert.throws(() => backup.capture(options.state), /unsafe-system-beta-binding/);
  } finally {
    fs.openSync = original;
  }
  assert(reads.every(({ filename, flags }) =>
    filename === managed.filename && typeof flags === 'number' && flags & fs.constants.O_NOFOLLOW));
  assert.equal(fs.readlinkSync(managed.filename), foreign);
  assert.equal(fs.readFileSync(foreign, 'utf8'), managed.bindingText);
}));
