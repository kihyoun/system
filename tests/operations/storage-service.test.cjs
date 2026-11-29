'use strict';
require('../../apps/bootstrapper/node_modules/reflect-metadata');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {NestFactory}=require('../../apps/bootstrapper/node_modules/@nestjs/core');
const {StorageModule}=require('../../apps/bootstrapper/dist/modules/storage/storage.module');
const {StorageService}=require('../../apps/bootstrapper/dist/modules/storage/storage.service');
const {StorageLease,assertHelperReleased}=require('../../apps/bootstrapper/dist/modules/storage/lease');
const {importFreshConfiguration}=require('../../apps/bootstrapper/dist/modules/storage/configuration');
const {dockerRun,runStorageHelper}=require('../../apps/bootstrapper/dist/modules/storage/helper');
const {ProcessFailure}=require('../../apps/bootstrapper/dist/common/runtime/process');
const manifest=require('../../apps/bootstrapper/dist/modules/storage/manifest');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-service-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
test('Nest service and standalone entry use the same startup barrier and busy exit code',async t=>{
  const root=fixture(t),environment={...process.env,SYSTEM_CONFIG_DIR:root};
  const app=await NestFactory.createApplicationContext(StorageModule.register({normalizePreview:value=>value}),{logger:false});
  try {
    const service=app.get(StorageService),operation=await service.run({action:'startup-begin',ownerPid:process.pid,environment});
    const result=spawnSync(process.execPath,[path.join(__dirname,'../../apps/bootstrapper/dist/cli/main.js'),'storage','startup-begin',String(process.pid)],{env:environment,encoding:'utf8'});
    assert.equal(result.status,75,result.stderr);assert.match(result.stderr,/storage-operation-busy/);
    await service.run({action:'startup-finish',environment:{...environment,SYSTEM_STARTUP_OPERATION:operation}});
    assert(!fs.existsSync(path.join(root,'.storage-operation-lock')));
  } finally {await app.close();}
});
test('CLI redacts malformed private input',t=>{
  const result=spawnSync(process.execPath,[path.join(__dirname,'../../apps/bootstrapper/dist/cli/main.js'),'storage','validate'],{env:{...process.env,SYSTEM_STORAGE_SPEC:'secret-do-not-print'},encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/seed-operation-failed/);assert(!result.stderr.includes('secret-do-not-print'));
});
test('fresh configuration import retains environment lease and rejects overwrite',t=>{
  const root=fixture(t),state=path.join(root,'state'),zip=path.join(root,'backup.zip');fs.mkdirSync(state);
  const main=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example')).subarray(0,1184).toString()+'\nGITLAB_IMAGE=gitlab:fixture\n';
  execFileSync('python3',['-c','import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n z.writestr(".docker.env",sys.argv[2])\n z.writestr(".projects.env/.example.env","PROJECT_NAME=example\\n")',zip,main]);
  const held=new StorageLease(state,{operation:'restore'});held.acquireEnvironment();const before=fs.statSync(held.environment).ino;
  try {importFreshConfiguration(zip,state);assert.equal(fs.statSync(held.environment).ino,before);
    assert.equal(fs.readFileSync(path.join(state,'.docker.env'),'utf8'),main);
    assert.equal(fs.readFileSync(path.join(state,'.projects.env/.example.env'),'utf8'),'PROJECT_NAME=example\n');
    assert.throws(()=>importFreshConfiguration(zip,state),/restore-configuration-already-exists/);
  } finally {held.release(true);}
});
const { checksum, pairedZip, readyFixture, managedBetaFixture } = require('../shared/coordinated-backup-fixture');
const { environmentHash } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/systemBetaBinding');
const { record } = require('../../apps/bootstrapper/dist/modules/project-lifecycle/state');
const { readReceipt } = require('../../apps/bootstrapper/dist/modules/project-workflow/projectWorkflow');
const { verifyBackupZip } = require('../../apps/bootstrapper/dist/modules/storage/backupPair');

function boundConfiguration(t) {
  const root = fixture(t), state = path.join(root, 'state'), archive = path.join(root, 'backup.zip');
  const projects = path.join(state, '.projects.env');
  fs.mkdirSync(projects, { recursive: true, mode: 0o700 });
  const logo = fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'))
    .subarray(0, 1184).toString();
  const managed = managedBetaFixture(logo, environmentHash, record);
  const envs = [['.docker.env', logo + "\nGITLAB_IMAGE='gitlab/test:1'\n"],
    ['.projects.env/.wizard.env', managed.wizardEnv]];
  const { association } = readyFixture('a'.repeat(32));
  association.configurationFiles = envs.map(([filename, bytes]) => ({ filename, sha256: checksum(bytes) }));
  const systemBetaBinding = { content: managed.bindingText, sha256: checksum(managed.bindingText) };
  association.systemBetaBinding = systemBetaBinding;
  const bytes = pairedZip(association, envs);
  fs.writeFileSync(archive, bytes, { mode: 0o600 });
  const bindingFile = path.join(projects, '.wizard.env.system-beta.json');
  const verify = (selected = association, members = envs) =>
    verifyBackupZip(pairedZip(selected, members), association.operation, association);
  return { state, projects, archive, bindingFile, association, envs, managed, verify,
    selection: { archiveSha256: checksum(bytes), systemBetaBinding } };
}

test('only a matched restore selection installs the exact private Beta binding', t => {
  const bound = boundConfiguration(t);
  bound.verify();
  importFreshConfiguration(bound.archive, bound.state, undefined, bound.selection);
  assert.equal(fs.readFileSync(bound.bindingFile, 'utf8'), bound.managed.bindingText);
  assert.equal(fs.statSync(bound.bindingFile).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(bound.projects, '.wizard.env'), 'utf8'), bound.managed.wizardEnv);

  const ordinary = boundConfiguration(t);
  importFreshConfiguration(ordinary.archive, ordinary.state);
  assert(!fs.existsSync(ordinary.bindingFile));
  assert.equal(fs.readFileSync(path.join(ordinary.projects, '.wizard.env'), 'utf8'), ordinary.managed.wizardEnv);
});

test('native import preserves the existing binding and refuses a conflicting restore before writing', t => {
  const ordinary = boundConfiguration(t);
  fs.writeFileSync(path.join(ordinary.projects, '.wizard.env'), ordinary.managed.wizardEnv, { mode: 0o600 });
  fs.writeFileSync(ordinary.bindingFile, ordinary.managed.bindingText, { mode: 0o600 });
  const unrelated = path.join(ordinary.projects, '.wizard.env.system-review.json');
  fs.writeFileSync(unrelated, 'unrelated sibling record', { mode: 0o600 });
  const owner = fs.statSync(ordinary.bindingFile);
  const unrelatedOwner = fs.statSync(unrelated);
  importFreshConfiguration(ordinary.archive, ordinary.state);
  assert.equal(fs.readFileSync(ordinary.bindingFile, 'utf8'), ordinary.managed.bindingText);
  assert.equal(fs.statSync(ordinary.bindingFile).ino, owner.ino);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated sibling record');
  assert.equal(fs.statSync(unrelated).ino, unrelatedOwner.ino);

  const conflict = boundConfiguration(t);
  fs.writeFileSync(path.join(conflict.projects, '.wizard.env'), conflict.managed.wizardEnv, { mode: 0o600 });
  const retained = JSON.stringify({ ...conflict.managed.binding, candidateJobId: 31 });
  fs.writeFileSync(conflict.bindingFile, retained, { mode: 0o600 });
  assert.throws(() => importFreshConfiguration(conflict.archive, conflict.state, undefined, conflict.selection),
    /restore-system-beta-binding-conflict/);
  assert.equal(fs.readFileSync(conflict.bindingFile, 'utf8'), retained);
  assert.equal(fs.readFileSync(path.join(conflict.projects, '.wizard.env'), 'utf8'), conflict.managed.wizardEnv);
  assert(!fs.existsSync(path.join(conflict.state, '.docker.env')));
});

test('matched import refuses to overwrite a foreign managed Wizard deployment record before publishing main', t => {
  const bound = boundConfiguration(t);
  const existing = readReceipt(bound.managed.wizardEnv);
  const beta = existing.wizardWorkflow.environments.deployments.beta;
  beta.tombstone = { ...beta.tombstone, pipelineId: 21 };
  beta.lastPipelineId = 21;
  beta.stoppedThroughPipelineId = 21;
  const retained = bound.managed.wizardEnv.replace(/^# BOOTSTRAPPER_PROJECT=.*$/m,
    '# BOOTSTRAPPER_PROJECT=' + Buffer.from(JSON.stringify(existing)).toString('base64'));
  const wizard = path.join(bound.projects, '.wizard.env');
  const unrelated = path.join(bound.projects, '.wizard.env.system-review.json');
  fs.writeFileSync(wizard, retained, { mode: 0o600 });
  fs.writeFileSync(unrelated, 'foreign sibling', { mode: 0o600 });
  assert.throws(() => importFreshConfiguration(bound.archive, bound.state, undefined, bound.selection),
    /restore-system-beta-binding-conflict/);
  assert.equal(fs.readFileSync(wizard, 'utf8'), retained);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'foreign sibling');
  assert(!fs.existsSync(bound.bindingFile));
  assert(!fs.existsSync(path.join(bound.state, '.docker.env')));
});

test('pair verification refuses altered binding bytes or unrelated Wizard authority', t => {
  const bound = boundConfiguration(t);
  const invalidDigest = { ...bound.association, systemBetaBinding: {
    ...bound.selection.systemBetaBinding, sha256: '0'.repeat(64),
  } };
  assert.throws(() => bound.verify(invalidDigest), /invalid-system-beta-backup-binding/);
  const unrelatedContent = JSON.stringify({ ...bound.managed.binding, wizardProjectId: 15 });
  const unrelated = { ...bound.association, systemBetaBinding: {
    content: unrelatedContent, sha256: checksum(unrelatedContent),
  } };
  assert.throws(() => bound.verify(unrelated), /invalid-system-beta-backup-binding/);
  assert.throws(() => bound.verify(bound.association, [
    ...bound.envs, ['.projects.env/.wizard.env.system-beta.json', bound.managed.bindingText],
  ]), /unexpected-configuration-backup-entry/);
  assert(!fs.existsSync(bound.bindingFile));
});

test('older coordinated ZIPs without binding metadata still verify and import as configuration only', t => {
  const bound = boundConfiguration(t);
  const oldAssociation = { ...bound.association };
  delete oldAssociation.systemBetaBinding;
  const oldBytes = pairedZip(oldAssociation, bound.envs);
  bound.verify(oldAssociation);
  fs.writeFileSync(bound.archive, oldBytes);
  importFreshConfiguration(bound.archive, bound.state, undefined, { archiveSha256: checksum(oldBytes) });
  assert(!fs.existsSync(bound.bindingFile));
  assert.equal(fs.readFileSync(path.join(bound.projects, '.wizard.env'), 'utf8'), bound.managed.wizardEnv);
});

test('selected native import refuses changed archive bytes before using its binding', t => {
  const bound = boundConfiguration(t);
  const otherMain = bound.envs[0][1] + '\n# unrelated configuration byte change\n';
  const environment = [['.docker.env', otherMain], bound.envs[1]];
  const modified = { ...bound.association, configurationFiles:
    environment.map(([filename, bytes]) => ({ filename, sha256: checksum(bytes) })) };
  fs.writeFileSync(bound.archive, pairedZip(modified, environment));
  assert.throws(() => importFreshConfiguration(bound.archive, bound.state, undefined, bound.selection),
    /configuration-backup-changed/);
  assert(!fs.existsSync(bound.bindingFile));
  assert(!fs.existsSync(path.join(bound.state, '.docker.env')));
});

// This executable models only Docker transport and the child's mount namespace.
// The compiled entry, storage service, filesystem guards and process runner are real.
function storageDocker(input){
  const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(3);
  fs.appendFileSync(input.calls,args[0]+'\n');
  const image='sha256:'+'a'.repeat(64),id='b'.repeat(64),record=path.join(input.root,'helper.json');
  const selected=()=>JSON.parse(args.find(value=>value.startsWith('SYSTEM_STORAGE_SPEC=')).slice('SYSTEM_STORAGE_SPEC='.length));
  if(args[0]==='inspect'&&args[1]==='system_bootstrapper_1'){console.log(JSON.stringify([{Image:image}]));return;}
  if(args[0]==='container'&&args[1]==='inspect'){
    if(args[2]!==id)throw Error('unexpected helper');
    const helper=JSON.parse(fs.readFileSync(record,'utf8'));
    console.log(JSON.stringify([{Id:id,Name:'/'+helper.name,Image:image,
      State:{Running:false,Status:helper.status,ExitCode:helper.exitCode},
      Config:{Labels:{'org.system-bootstrapper.storage-operation':helper.name}}}]));
    return;
  }
  if(args[0]==='create'){fs.writeFileSync(record,JSON.stringify({name:args[args.indexOf('--name')+1],spec:selected(),status:'created'}));console.log(id);return;}
  if(args[0]==='rm'){if(args[1]!==id)throw Error('unexpected helper removal');fs.unlinkSync(record);return;}
  if(args[0]==='container'&&args[1]==='ls')return;
  if(args[0]!=='run'&&!(args[0]==='start'&&args[1]==='--attach'))throw Error('unexpected Docker command');
  const action=args[0]==='run'?'validate':'inside',helper=action==='inside'?JSON.parse(fs.readFileSync(record,'utf8')):null;
  const spec=helper?helper.spec:selected();
  if(helper&&args[2]!==id)throw Error('unexpected helper start');
  const validation=require(input.runtime+'/modules/storage/validation'),entry=require(input.runtime+'/modules/storage/entry');
  const validate=validation.validate;
  validation.validate=value=>validate(value,()=>input.mounts,input.host);
  const aliases=[['/host',input.host],['/live',input.host+'/data/platform'],['/srv/gitlab/log',input.host+'/data/platform/gitlab/logs'],['/srv/gitlab',input.host+'/data/platform/gitlab'],['/seed',input.host+'/external-seed/seed']];
  const map=value=>typeof value==='string'?(()=>{const match=aliases.find(([virtual])=>value===virtual||value.startsWith(virtual+'/'));return match?match[1]+value.slice(match[0].length):value;})():value;
  for(const name of ['existsSync','statSync','lstatSync','readFileSync','readdirSync','readlinkSync','openSync']){
    const native=fs[name];fs[name]=(value,...rest)=>native(map(value),...rest);
  }
  const realpath=fs.realpathSync;fs.realpathSync=value=>{
    const mapped=map(value),actual=realpath(mapped);
    if(mapped===value)return actual;
    const match=aliases.find(([virtual])=>value===virtual||value.startsWith(virtual+'/'));
    return match[0]+actual.slice(match[1].length);
  };
  entry.main([action],{...process.env,SYSTEM_STORAGE_SPEC:JSON.stringify(spec)}).catch(entry.reportFailure).then(()=>{
    if(helper)fs.writeFileSync(record,JSON.stringify({...helper,status:'exited',exitCode:process.exitCode||0}));
  });
}
test('native launch preserves exact missing-media, busy, nonempty and corrupt-Seed refusals through both children',async t=>{
  for(const [code,operation]of [['seed-target-unavailable','harvest'],['storage-operation-busy','harvest'],['restore-target-not-empty','restore'],['seed-payload-invalid','restore']])await t.test(code,t=>{
    const root=fixture(t),host=path.join(root,'host'),live=path.join(host,'data/platform'),seed=path.join(host,'external-seed/seed'),bin=path.join(root,'bin');
    for(const directory of ['configuration','wizard-public','templates','synctemplates','ssl','runners','gitlab/config','gitlab/logs','gitlab/data','host/letsencrypt'])fs.mkdirSync(path.join(live,directory),{recursive:true});
    fs.mkdirSync(seed,{recursive:true});fs.mkdirSync(bin);
    fs.writeFileSync(path.join(live,'.system-bootstrapper-volume'),'system-bootstrapper-persistence-v1\n');
    fs.writeFileSync(path.join(live,'configuration/.docker.env'),fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example')).subarray(0,1184).toString()+'\nGITLAB_IMAGE=gitlab:fixture\n');
    if(code==='seed-target-unavailable')fs.rmSync(path.join(host,'external-seed'),{recursive:true});
    if(code==='storage-operation-busy')new StorageLease(path.join(live,'configuration'),{
      helperName:'wizard-environments',operation:'a'.repeat(48),imageId:'sha256:'+'b'.repeat(64),
    });
    if(code==='restore-target-not-empty')fs.writeFileSync(path.join(live,'gitlab/data/user-data'),'retained');
    if(code==='seed-payload-invalid'){
      const snapshot=path.join(seed,'snapshots/completed');for(const directory of ['srv/gitlab/config','ssl','letsencrypt'])fs.mkdirSync(path.join(snapshot,directory),{recursive:true});
      const proof=path.join(snapshot,'srv/gitlab/config/proof');fs.writeFileSync(proof,'completed');manifest.create(snapshot);
      fs.symlinkSync('snapshots/completed',path.join(seed,'current'));fs.writeFileSync(proof,'corrupt');
      assert.throws(()=>manifest.verify(snapshot),error=>error.message===code);
    }
    const calls=path.join(root,'calls'),runtime=path.resolve(__dirname,'../../apps/bootstrapper/dist');
    const mounts='1 0 0:1 / / rw - overlay overlay rw\n'+(code==='seed-target-unavailable'?'':'2 1 8:2 / /external-seed rw - ext4 /dev/vdb rw\n');
    fs.writeFileSync(path.join(bin,'docker'),'#!'+process.execPath+'\n('+storageDocker.toString()+')('+JSON.stringify({root,host,calls,runtime,mounts})+');\n',{mode:0o755});
    const environment={...process.env,PATH:bin+path.delimiter+process.env.PATH,SYSTEM_CONFIG_DIR:path.join(live,'configuration'),
      PERSISTENCE_MODE:'local',PERSISTENT_MOUNT:'/',PERSISTENT_DIR:'/data/platform',SEED_DIR:'/external-seed/seed',SEED_MOUNT:'/external-seed'};
    const result=spawnSync(process.execPath,[path.join(runtime,'cli/main.js'),'storage','launch',operation],{env:environment,encoding:'utf8',timeout:10000});
    assert.equal(result.status,1,result.stderr);assert.equal(result.stdout,'');assert.equal(result.stderr.trim(),'Seed operation failed: '+code+'.');
    const actions=fs.readFileSync(calls,'utf8').trim().split('\n');assert.deepEqual(actions.slice(0,2),['inspect','run']);
    if(code==='seed-target-unavailable'){assert.deepEqual(actions,['inspect','run']);assert(!fs.existsSync(path.join(host,'external-seed')));}
    else {assert(actions.includes('create'));assert(actions.includes('start'));assert.deepEqual(actions.slice(-3),['container','rm','container']);assert(!fs.existsSync(path.join(live,'gitlab/data/.system-bootstrapper-restore-incomplete')));}
    if(code==='storage-operation-busy')assert(fs.existsSync(path.join(live,'configuration/.storage-operation-lock')));
    if(code==='restore-target-not-empty')assert.equal(fs.readFileSync(path.join(live,'gitlab/data/user-data'),'utf8'),'retained');
  });
});

function helperFixture(overrides={}) {
  const name='system-storage-harvest-'+'a'.repeat(24), image='sha256:'+'e'.repeat(64), id='b'.repeat(64);
  const row={Id:id,Name:'/'+name,Image:image,Config:{Labels:{'org.system-bootstrapper.storage-operation':name}},
    State:{Running:false,Status:'created',ExitCode:0}};
  const calls=[];
  let present=false, started=false;
  const run=(args,options)=>{
    calls.push(args);
    if(args[0]==='create'){
      present=true;
      if(overrides.createFailure)throw overrides.createFailure;
      return overrides.createOutput??id;
    }
    if(args[0]==='container'&&args[1]==='inspect'){
      assert.equal(args[2],overrides.createFailure||overrides.createOutput?name:id);
      if(overrides.inspectFailure)throw overrides.inspectFailure;
      return JSON.stringify([{...row,...(started?overrides.identityAfterStart:overrides.identity)}]);
    }
    if(args[0]==='start'){
      assert.deepEqual(args,['start','--attach',id]);
      assert.equal(options.timeout,0);
      started=true;
      row.State=overrides.state??{Running:false,Status:'exited',ExitCode:0};
      if(overrides.attachFailure)throw overrides.attachFailure;
      return '';
    }
    if(args[0]==='rm'){
      assert.deepEqual(args,['rm',id]);
      if(overrides.removeFailure)throw overrides.removeFailure;
      present=false;
      return '';
    }
    assert.deepEqual(args,['container','ls','--all','--quiet','--no-trunc','--filter','id='+id]);
    return present?id:'';
  };
  const execute=()=>runStorageHelper(run,{name,image,create:['create'],
    assertSettled:()=>{
      calls.push(['lease']);
      if(overrides.leaseFailure)throw overrides.leaseFailure;
    },
    completed:()=>{assert(!present);calls.push(['completed']);},
  });
  return {name,id,calls,execute};
}

test('failed or invalid create response only reads the precise recovery identity',()=>{
  const createFailure=new ProcessFailure('docker',null,'SIGKILL',true);
  for(const outcome of [{createFailure},{createOutput:'invalid'},{createFailure,inspectFailure:Error('daemon-unavailable')}]) {
    const f=helperFixture(outcome);
    assert.throws(f.execute,error=>error.uncertain&&error.helperName===f.name&&
      error.helperId===(outcome.inspectFailure?undefined:f.id)&&
      (!outcome.createFailure||error.cause.cause===createFailure));
    assert.deepEqual(f.calls,[['create'],['container','inspect',f.name]]);
  }
});

test('launcher preserves an unknown daemon start, a live helper and foreign readback',()=>{
  const failure=new ProcessFailure('docker',1,null,false);
  for(const state of [{Running:false,Status:'created',ExitCode:0},{Running:true,Status:'running',ExitCode:0}]) {
    const f=helperFixture({attachFailure:failure,state});
    assert.throws(f.execute,error=>error.uncertain&&error.cause.cause===failure&&
      error.cause.secondaryFailure.code==='seed-helper-completion-unconfirmed');
    assert(!f.calls.some(args=>args[0]==='rm'||args[0]==='completed'));
  }
  for(const identity of [{Id:'f'.repeat(64)},{Name:'/foreign'},{Image:'sha256:'+'c'.repeat(64)},{Config:{Labels:{}}}]) {
    const f=helperFixture({identity});
    assert.throws(f.execute,error=>error.uncertain&&error.code==='seed-helper-identity-changed');
    assert.deepEqual(f.calls,[['create'],['container','inspect',f.id]]);
  }
  const replaced=helperFixture({identityAfterStart:{Id:'f'.repeat(64)}});
  assert.throws(replaced.execute,error=>error.uncertain&&error.code==='seed-helper-identity-changed');
  assert.deepEqual(replaced.calls.map(args=>args[0]),['create','container','start','container']);
});

test('helper exit, lease release and exact removal are required before publishing completion',()=>{
  const attachFailure=new ProcessFailure('docker',null,'SIGTERM',true);
  const completed=helperFixture({attachFailure});
  completed.execute();
  assert.deepEqual(completed.calls.map(args=>args[0]),['create','container','start','container','lease','rm','container','completed']);

  const failed=helperFixture({state:{Running:false,Status:'exited',ExitCode:23}});
  assert.throws(failed.execute,error=>error instanceof ProcessFailure&&error.status===23);
  assert(!failed.calls.some(args=>args[0]==='completed'));

  const held=helperFixture({leaseFailure:Error('storage-lease-release-unconfirmed')});
  assert.throws(held.execute,error=>error.uncertain&&error.code==='storage-lease-release-unconfirmed');
  assert(!held.calls.some(args=>args[0]==='rm'));
});

test('helper failure survives secondary removal and readback failure',()=>{
  const primary=new ProcessFailure('docker',23,null,false),
    removal=Error('private fixture transport');
  const f=helperFixture({attachFailure:primary,state:{Running:false,Status:'exited',ExitCode:23},removeFailure:removal});
  assert.throws(f.execute,error=>error.uncertain&&error.cause.cause===primary&&
    error.cause.secondaryFailure.cause===removal&&
    error.cause.secondaryFailure.secondaryFailure.code==='seed-helper-removal-unconfirmed');
  assert.equal(f.calls.filter(args=>args[0]==='rm').length,1);
  assert(!f.calls.some(args=>args[0]==='completed'));
});

test('the matching live lease remains recovery evidence after helper exit',t=>{
  const state=fixture(t),helperName='system-storage-harvest-'+'d'.repeat(24);
  const held=new StorageLease(state,{helperName,operation:'harvest',imageId:'sha256:'+'e'.repeat(64)});
  held.acquireEnvironment();
  held.release(false);
  assert.throws(()=>assertHelperReleased(state,helperName),/storage-lease-release-unconfirmed/);
  assert.doesNotThrow(()=>assertHelperReleased(state,'system-storage-harvest-'+'e'.repeat(24)));
  assert.equal(JSON.parse(fs.readFileSync(held.owner,'utf8')).completion,'uncertain');
  assert(fs.existsSync(held.environment));
});

test('partial release, malformed ownership and redirected lease paths cannot prove settlement',async t=>{
  const helperName='system-storage-harvest-'+'d'.repeat(24);
  for(const situation of ['partial release','unknown owner','unknown helper','invalid JSON','symlink owner','symlink directory','symlink environment','environment without owner']) {
    await t.test(situation,subtest=>{
      const state=fixture(subtest), directory=path.join(state,'.storage-operation-lock'),
        owner=path.join(directory,'operation.json'), environment=path.join(state,'.projects.env/.wizard.env.environments.lock');
      const foreign=JSON.stringify({format:'system-storage-operation-v1',helperName:'foreign',
        operation:'harvest',imageId:'sha256:'+'e'.repeat(64),completion:'running'});
      if(situation==='environment without owner') {
        fs.mkdirSync(environment,{recursive:true,mode:0o700});
      } else if(situation==='symlink environment') {
        fs.mkdirSync(path.dirname(environment));fs.symlinkSync('missing',environment);
      } else if(situation==='symlink directory'||situation==='symlink owner') {
        const target=path.join(state,'foreign');fs.mkdirSync(target,{mode:0o700});
        const visibleOwner=path.join(target,'operation.json');
        fs.writeFileSync(visibleOwner,foreign.replace('"foreign"','"system-storage-harvest-'+'e'.repeat(24)+'"'),{mode:0o600});
        if(situation==='symlink directory')fs.symlinkSync(target,directory);
        else {fs.mkdirSync(directory,{mode:0o700});fs.symlinkSync(visibleOwner,owner);}
      } else {
        fs.mkdirSync(directory,{mode:0o700});
        if(situation==='invalid JSON')fs.writeFileSync(owner,'invalid',{mode:0o600});
        if(situation==='unknown helper')fs.writeFileSync(owner,foreign,{mode:0o600});
        if(situation==='unknown owner')fs.writeFileSync(path.join(directory,'foreign-owner.json'),foreign,{mode:0o600});
      }
      assert.throws(()=>assertHelperReleased(state,helperName),/storage-lease-release-unconfirmed/);
      assert(fs.lstatSync(situation.startsWith('environment')||situation==='symlink environment'?environment:directory));
    });
  }
});

test('controller startup, promotion and GitLab upgrade have independently recognizable owners',t=>{
  const helperName='system-storage-harvest-'+'d'.repeat(24), operation='f'.repeat(32);
  const fixtures=[
    ['startup-owner.json',{format:'system-controller-startup-v1'}],
    ['controller-owner.json',{format:'system-controller-operation-v1',processStart:'12',
      bootId:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}],
    ['upgrade-owner.json',{format:'system-gitlab-upgrade-lock-v1',start:'12'}],
  ];
  for(const [filename,fields] of fixtures) {
    const state=fixture(t), directory=path.join(state,'.storage-operation-lock');
    fs.mkdirSync(directory,{mode:0o700});
    const owner=path.join(directory,filename), record={operation,pid:1234,...fields};
    fs.writeFileSync(owner,JSON.stringify(record),{mode:0o600});
    assert.doesNotThrow(()=>assertHelperReleased(state,helperName));
    fs.writeFileSync(owner,JSON.stringify({...record,pid:0}));
    assert.throws(()=>assertHelperReleased(state,helperName),/storage-lease-release-unconfirmed/);
  }
  assert.throws(()=>assertHelperReleased(path.join(fixture(t),'missing'),helperName),/storage-lease-release-unconfirmed/);
});
test('manifest refusal codes distinguish incomplete and corrupt backups while retaining underlying causes',t=>{
  const root=fixture(t),file=path.join(root,'manifest.json');
  fs.writeFileSync(file,JSON.stringify({format:'unsupported',consistency:'gitlab-stopped'}));
  assert.throws(()=>manifest.verify(root),error=>error.message==='seed-payload-invalid');
  fs.writeFileSync(file,'private-invalid-json');
  assert.throws(()=>manifest.verify(root),error=>error.code==='seed-payload-invalid'&&error.cause instanceof SyntaxError);
  fs.unlinkSync(file);
  assert.throws(()=>manifest.verify(root),error=>error.code==='incomplete-seed-generation'&&error.cause.code==='ENOENT');
  fs.mkdirSync(file);assert.throws(()=>manifest.verify(root),error=>error.code==='seed-payload-invalid');
});
test('native storage helpers forward confirmed paired configuration and binding failures', () => {
  const failures = [
    'configuration-backup-changed', 'configuration-backup-system-beta-binding-mismatch',
    'configuration-changed-during-backup', 'invalid-system-beta-backup-binding',
    'restore-system-beta-binding-conflict', 'unsafe-system-beta-binding',
  ];
  for (const reason of failures) {
    const marker = 'Seed operation failed: ' + reason + '.';
    assert.equal(require('../e2e/public-upgrade-diagnostics.json').storageErrors[reason], reason);
    const run = dockerRun({ run(_binary, _args, options) {
      assert.equal(options.controlledFailureCodes[marker], reason);
      throw new ProcessFailure('docker', 1, null, false, reason);
    } });
    assert.throws(() => run(['start', '--attach', 'f'.repeat(64)]), {code: reason});
  }
});

test('storage refuses generic, uncertain or unbound process errors without accepting them as semantic refusals',()=>{
  const validate=['run','--rm','image','/system/dist/cli/main.js','storage','validate'];
  for(const error of [new ProcessFailure('docker',1,null,false),new ProcessFailure('docker',1,null,true,'seed-target-unavailable'),
    new ProcessFailure('docker',1,'SIGTERM',false,'seed-target-unavailable'),new ProcessFailure('docker',137,null,false,'seed-target-unavailable'),
    new ProcessFailure('other',1,null,false,'seed-target-unavailable'),new ProcessFailure('docker',1,null,false,'operator-secret')]){
    const run=dockerRun({run(){throw error;}});assert.throws(()=>run(validate),actual=>actual===error);
  }
  const failure=new ProcessFailure('docker',1,null,false,'seed-target-unavailable');
  const run=dockerRun({run(_binary,_args,options){assert.equal(options.controlledFailureCodes,undefined);throw failure;}});
  for(const args of [['inspect','system_bootstrapper_1'],['start','--attach','unowned-helper']])assert.throws(()=>run(args),actual=>actual===failure);
});

test('paired retirement dispatches a separate owned helper only after primary settlement', async t => {
  const helper = require('../../apps/bootstrapper/dist/modules/storage/helper');
  const { directory, readBackupStatus, writeStatus } = require('../../apps/bootstrapper/dist/modules/storage/backupRecord');
  for (const scenario of ['primary-uncertain', 'retirement-uncertain', 'retirement-refused', 'success', 'all']) {
    await t.test(scenario, t => {
      const state = fixture(t);
      const id = 'b'.repeat(32);
      const root = directory(state, id);
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const time = '2026-01-01T00:00:00.000Z';
      writeStatus(root, {
        format: 'system-coordinated-backup-v1',
        id,
        state: 'working',
        phase: 'preflight',
        startedAt: time,
        configuration: { status: 'pending' },
        seed: null,
      });
      const service = new StorageService({ run(_binary, args) {
        return {
          stdout: args[1] === 'inspect' ? JSON.stringify([{ Image: 'sha256:' + 'a'.repeat(64) }]) : '',
          stderr: '',
          status: 0,
        };
      } }, value => value);
      const starts = [];
      t.mock.method(helper, 'runStorageHelper', (_run, options) => {
        const env = options.create.find(arg => arg.startsWith('SYSTEM_STORAGE_SPEC='));
        const selection = JSON.parse(env.slice('SYSTEM_STORAGE_SPEC='.length));
        starts.push({ name: options.name, selection });
        assert.equal(selection.coordinatedBackup, id);
        assert.equal(selection.imageId, 'sha256:' + 'a'.repeat(64));
        const current = readBackupStatus(state, id);
        if (!selection.retentionOnly) {
          assert.equal(current.retentionPhase, scenario === 'all' ? undefined : 'pending');
          writeStatus(root, {
            ...current,
            state: 'ready',
            phase: 'finished',
            pairVerifiedAt: time,
            configuration: { status: 'ready' },
          });
          if (scenario === 'primary-uncertain') {
            throw Error('fixture-primary-unsettled');
          }
          options.assertSettled();
          options.completed();
          return;
        }
        assert.ok(current.helperCompletedAt, 'primary lease settlement must precede another helper');
        assert.equal(current.retentionPhase, 'pending');
        assert.notEqual(options.name, starts[0].name);
        if (scenario === 'retirement-uncertain') {
          throw Object.assign(Error('fixture-retirement-unsettled'), { uncertain: true });
        }
        if (scenario === 'retirement-refused') {
          throw Error('fixture-retirement-refused');
        }
        options.assertSettled();
        options.completed();
      });
      const launch = () => service.launch('harvest', {
        environment: {
          SYSTEM_CONFIG_DIR: state,
          SYSTEM_COORDINATED_BACKUP: id,
          PERSISTENT_DIR: path.join(state, 'live'),
          SEED_DIR: path.join(state, 'seed'),
          SEED_RETENTION: scenario === 'all' ? 'all' : '1',
        },
      });
      if (scenario === 'primary-uncertain') {
        assert.throws(launch, /fixture-primary-unsettled/);
        assert.equal(starts.length, 1);
        assert.equal(readBackupStatus(state, id).helperCompletedAt, undefined);
      } else {
        launch();
        assert.equal(starts.length, scenario === 'all' ? 1 : 2);
        const status = readBackupStatus(state, id);
        assert.equal(status.state, scenario === 'retirement-uncertain' ? 'interrupted' : 'ready');
        assert.equal(status.configuration.status, 'ready');
        assert.equal(status.retentionPhase,
          scenario === 'all' ? undefined : scenario === 'success' ? 'finished' : 'incomplete');
        if (scenario.startsWith('retirement-')) {
          assert.equal(status.retentionError, 'seed-retention-incomplete');
        }
      }
    });
  }
});
