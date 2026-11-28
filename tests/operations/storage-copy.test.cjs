'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {harvest,restore}=require('../../apps/bootstrapper/dist/modules/storage/copy');
const {ProcessFailure,nativeProcess}=require('../../apps/bootstrapper/dist/common/runtime/process');
const manifest=require('../../apps/bootstrapper/dist/modules/storage/manifest');
function fixture(t,options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'storage-copy-'));
  const saved={...process.env};t.after(()=>{fs.rmSync(root,{recursive:true,force:true});process.env=saved;});
  const paths=Object.fromEntries(['seed','srv','ssl','certbot'].map(name=>[name,path.join(root,name)]));paths.gitlab='fixture';
  for(const directory of Object.values(paths).filter(name=>name!=='fixture'))fs.mkdirSync(directory);
  fs.mkdirSync(path.join(paths.srv,'gitlab/data'),{recursive:true});
  fs.writeFileSync(path.join(paths.srv,'gitlab/data/database'),'fixture');
  fs.mkdirSync(path.join(paths.certbot,'renewal'));fs.writeFileSync(path.join(paths.certbot,'renewal/example.conf'),'renewal');
  const calls=[],logs=[],settings={running:false,...options};
  const serviceDir=path.join(root,'services'),sv=path.join(root,'sv');
  fs.mkdirSync(serviceDir);
  for(const name of ['postgresql','redis'])fs.symlinkSync(root,path.join(serviceDir,name));
  fs.writeFileSync(sv,'#!'+process.execPath+'\n'+`const fs=require('node:fs');
const settings=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'settings.json'))},'utf8'));
for(const service of process.argv.slice(3)) {
 if(process.argv[2]==='status')console.log(settings.proof===undefined?'down: '+service:settings.proof);
 else fs.appendFileSync(${JSON.stringify(path.join(root,'up-calls'))},service+'\\n');
}
if(settings.proofFailure&&process.argv[2]==='status'||settings.restartFailure&&process.argv[2]==='u')process.exit(1);
`,{mode:0o755});
  const serviceCommand=(args,opts)=>{
    fs.writeFileSync(path.join(root,'settings.json'),JSON.stringify(settings));
    if(settings.proof==='')for(const entry of fs.readdirSync(serviceDir))fs.unlinkSync(path.join(serviceDir,entry));
    const native=args.slice(2).map(arg=>arg==='/opt/gitlab/service'?serviceDir:arg==='/opt/gitlab/embedded/bin/sv'?sv:arg);
    return nativeProcess.run(native[0],native.slice(1),opts).stdout.replaceAll(serviceDir,'/opt/gitlab/service');
  };
  const runtime={monotonicSeconds:()=>0,log:message=>logs.push(message),process:{run(binary,args,opts) {
    calls.push([binary,...args]);let stdout='';
    if(binary==='rsync') {
      assert.equal(opts.timeout,0,'the native copy does not have a parent wall clock');
      if (args[0] === '-dt') settings.onFinalizeDirectory?.(args);
      if(settings.copyFailure && (settings.copyFailure===true||args.at(-1).includes('/'+settings.copyFailure+'/')))
        throw new ProcessFailure('rsync',settings.uncertainCopy?null:12,settings.uncertainCopy?'SIGTERM':null,!!settings.uncertainCopy);
      if(settings.slowCopy&&args.at(-1).includes('/srv/'))return nativeProcess.run(binary,['--bwlimit=128',...args],opts);
      return nativeProcess.run(binary,args,opts);
    }
    assert.equal(binary,'docker');assert(!args.includes('/bin/sh')&&!args.includes('bash'));
    if(args[0]==='inspect') {
      if(args[2]==='{{.State.Running}}')stdout=String(settings.running);
      else if(args[2].includes('ExitCode'))stdout=settings.malformedState?'private malformed':`${settings.running} ${settings.exitCode||0} ${!!settings.oom}`;
      else if(args[2]==='{{.Image}}')stdout='sha256:'+'a'.repeat(64);
      else if(args[2]==='{{.Config.Image}}')stdout='gitlab:fixture';
    } else if(args[0]==='ps')stdout='fixture';
    else if(args[0]==='image')stdout=settings.wrongImage?'sha256:wrong':'sha256:'+'a'.repeat(64);
    else if(args.includes('gitlab-ctl')) {
      assert(args.includes('timeout'));assert(Number(args[7])>0&&Number(args[7])<=108);
      if(settings.realTimeout)nativeProcess.run('timeout',['-k','0.1','0.1',process.execPath,'-e','setInterval(()=>{},1000)']);
      if(settings.quiesceFailure)throw new ProcessFailure('docker',settings.quiesceFailure,null,false);
      if(settings.uncertainStop)throw new ProcessFailure('docker',null,'SIGKILL',true);
    } else if(args.includes('status')) {
      stdout=serviceCommand(args,opts);
    } else if(args.includes('u')) {
      stdout=serviceCommand(args,opts);
    } else if(args[0]==='stop'){
      if(settings.stopFailure)throw new ProcessFailure('docker',1,null,false);
      settings.running=false;
    }
    else if(args[0]==='start') {
      if(settings.restartFailure)throw new ProcessFailure('docker',1,null,false);
      settings.running=true;
    }
    return {stdout,stderr:'',status:0};
  }}};
  return {paths,runtime,calls,logs,settings,root,certificate:path.join(paths.certbot,'.system-bootstrapper-certificate-lock'),lock:path.join(paths.seed,'.operation-lock')};
}
test('Harvest publishes verified cold generations with real rsync, ownership, modes and ordered native stop proof',async t=>{
  const f=fixture(t,{running:true});
  fs.mkdirSync(path.join(f.paths.seed,'srv'));fs.writeFileSync(path.join(f.paths.seed,'srv/legacy'),'retain');
  fs.chmodSync(f.paths.ssl,0o711);fs.mkdirSync(path.join(f.paths.ssl,'live'),{mode:0o700});
  fs.writeFileSync(path.join(f.paths.ssl,'live/key'),'private',{mode:0o600});
  nativeProcess.run('mkfifo',[path.join(f.paths.srv,'gitlab/data/pipe')]);
  const socket=require('node:net').createServer();
  await new Promise(resolve=>socket.listen(path.join(f.paths.srv,'gitlab/data/socket'),resolve));
  t.after(()=>socket.close());
  harvest(f.paths,f.runtime);
  const first=manifest.current(f.paths.seed);assert.equal(manifest.verify(first).consistency,'gitlab-stopped');
  assert(!fs.existsSync(path.join(first,'srv/gitlab/data/pipe')));
  assert(!fs.existsSync(path.join(first,'srv/gitlab/data/socket')));
  assert.equal(fs.readFileSync(path.join(first,'letsencrypt/renewal/example.conf'),'utf8'),'renewal');
  assert(f.calls.findIndex(call=>call.includes('gitlab-ctl'))<f.calls.findIndex(call=>call.includes('status')));
  assert(f.calls.findIndex(call=>call.includes('status'))<f.calls.findIndex(call=>call[1]==='stop'));
  fs.writeFileSync(path.join(f.paths.srv,'gitlab/data/database'),'second');harvest(f.paths,f.runtime);
  assert.notEqual(manifest.current(f.paths.seed),first);
  assert.equal(fs.readFileSync(path.join(first,'srv/gitlab/data/database'),'utf8'),'fixture');
  assert.equal(fs.readFileSync(path.join(f.paths.seed,'srv/legacy'),'utf8'),'retain');
  f.settings.running=false;
  for(const directory of [f.paths.srv,f.paths.ssl,f.paths.certbot])fs.rmSync(directory,{recursive:true});
  restore(f.paths,f.runtime);
  assert.equal(fs.readFileSync(path.join(f.paths.srv,'gitlab/data/database'),'utf8'),'second');
  for(const [relative,mode] of [['',0o711],['live',0o700],['live/key',0o600]])assert.equal(fs.statSync(path.join(f.paths.ssl,relative)).mode&0o777,mode);
  assert(!fs.existsSync(f.lock));assert(!fs.existsSync(f.certificate));
});
test('Harvest refuses incomplete data, foreign TLS leases and unclean or unproven stops before copy',t=>{
  for(const options of [{exitCode:1},{exitCode:137},{exitCode:139},{exitCode:143},{oom:true},{malformedState:true},{proof:'run: postgresql'},{proof:''},{proof:'private malformed'},{proof:'down:malformed'},{proofFailure:true}]){
    const f=fixture(t,{running:true,...options});assert.throws(()=>harvest(f.paths,f.runtime));
    assert(!f.calls.some(call=>call[0]==='rsync'));assert(!fs.existsSync(path.join(f.paths.seed,'current')));
    assert(!f.logs.join('\n').includes('private malformed'));assert(f.settings.running);
    if('proof' in options||options.proofFailure)assert(!f.calls.some(call=>call[1]==='stop'));
  }
  for(const options of [{exitCode:137},{exitCode:143},{oom:true}]){
    const f=fixture(t,options);assert.throws(()=>harvest(f.paths,f.runtime));
    assert(!f.calls.some(call=>['exec','start'].includes(call[1])));
  }
  for(const boundary of ['incomplete','certificate','foreign-owner']){
    const f=fixture(t,{running:true});
    if(boundary==='incomplete')fs.writeFileSync(path.join(f.paths.srv,'gitlab/data/.system-bootstrapper-restore-incomplete'),'guard');
    else {fs.mkdirSync(f.certificate);fs.writeFileSync(path.join(f.certificate,'coordinated-owner'),'a'.repeat(48));}
    assert.throws(()=>harvest(f.paths,f.runtime,boundary==='foreign-owner'?'b'.repeat(48):undefined));assert.equal(f.calls.length,0);
  }
  const f=fixture(t,{running:true});fs.mkdirSync(f.certificate);fs.writeFileSync(path.join(f.certificate,'coordinated-owner'),'a'.repeat(48));
  harvest(f.paths,f.runtime,'a'.repeat(48));assert(fs.existsSync(f.certificate));
  assert(!fs.existsSync(path.join(manifest.current(f.paths.seed),'letsencrypt/.system-bootstrapper-certificate-lock')));
});
test('Harvest failure phases preserve the previous Seed and remote completion ownership before recovery',t=>{
  for(const options of [{copyFailure:'srv'},{copyFailure:'ssl'},{copyFailure:'letsencrypt'},{quiesceFailure:7},{realTimeout:true},{quiesceFailure:7,restartFailure:true},{uncertainStop:true},{quiesceFailure:1},{manifestFailure:'create'},{manifestFailure:'publish'}]){
    const f=fixture(t,{running:true});harvest(f.paths,f.runtime);const first=manifest.current(f.paths.seed);f.calls.length=0;
    Object.assign(f.settings,options);const original=manifest[options.manifestFailure];
    if(options.manifestFailure)manifest[options.manifestFailure]=()=>{throw Object.assign(Error('fixture-manifest-failed'),{exitCode:19});};
    try {assert.throws(()=>harvest(f.paths,f.runtime),error=>{
      if(options.quiesceFailure)assert.equal(error.status??error.exitCode,options.quiesceFailure);
      if(options.realTimeout)assert.equal(error.status,124);
      if(options.restartFailure)assert.equal(error.secondaryFailure.code,'gitlab-restart-failed');
      return true;
    });} finally {if(options.manifestFailure)manifest[options.manifestFailure]=original;}
    assert.equal(manifest.current(f.paths.seed),first);
    const uncertain=!!options.uncertainStop||options.quiesceFailure===1||!!options.restartFailure;
    assert.equal(fs.existsSync(f.lock),uncertain);
    assert.equal(fs.existsSync(f.certificate),uncertain);
    if(options.quiesceFailure||options.realTimeout||options.uncertainStop){assert(!f.calls.some(call=>call[1]==='stop'));assert.equal(f.calls.some(call=>call.includes('u')),!uncertain||!!options.restartFailure);}
  }
});
test('uncertain native copy retains certificate, Seed and stage barriers and does not restart a writer',t=>{
  const f=fixture(t,{running:true,copyFailure:true,uncertainCopy:true,restartFailure:true});
  assert.throws(()=>harvest(f.paths,f.runtime),error=>error instanceof ProcessFailure&&error.uncertain);
  assert(!f.calls.some(call=>call[1]==='start'));
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
  assert(fs.readdirSync(f.paths.seed).some(name=>name.startsWith('.harvest-')));
  assert(!fs.existsSync(path.join(f.paths.seed,'current')));
});
test('ambiguous Docker stop cannot resume GitLab or release the barriers',t=>{
  const f=fixture(t,{running:true,stopFailure:true});
  assert.throws(()=>harvest(f.paths,f.runtime),error=>error.uncertain&&error.cause.status===1);
  assert(!f.calls.some(call=>call[1]==='start'||call.includes('u')||call[0]==='rsync'));
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
});
test('settled copy failure remains primary when stage removal fails',t=>{
  const f=fixture(t,{copyFailure:'srv'});
  const rmSync=fs.rmSync;
  fs.rmSync=(target,options)=>{
    if(path.basename(target).startsWith('.harvest-'))throw Error('stage removal failed');
    return rmSync(target,options);
  };
  try {
    assert.throws(()=>harvest(f.paths,f.runtime),error=>error.uncertain&&error.cause.status===12&&
      error.secondaryFailure.code==='harvest-cleanup-failed');
  } finally {fs.rmSync=rmSync;}
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
});
test('a slow native local transfer publishes a verified snapshot after it finishes',t=>{
  const f=fixture(t,{running:true,slowCopy:true});
  const file=path.join(f.paths.srv,'gitlab/data/database');
  fs.writeFileSync(file,Buffer.alloc(320*1024,0x61));
  const started=performance.now();
  harvest(f.paths,f.runtime);
  assert(performance.now()-started>1000);
  const snapshot=manifest.current(f.paths.seed);
  assert.equal(manifest.verify(snapshot).consistency,'gitlab-stopped');
  assert.deepEqual(fs.readFileSync(path.join(snapshot,'srv/gitlab/data/database')),fs.readFileSync(file));
  assert(f.settings.running);
  assert(!fs.existsSync(f.lock));assert(!fs.existsSync(f.certificate));
});
test('a stopped native client keeps its stage and leases until explicit termination is observed',async t=>{
  const f=fixture(t);
  harvest(f.paths,f.runtime);
  const first=manifest.current(f.paths.seed);
  const bin=path.join(f.root,'bin'),started=path.join(f.root,'blocked.pid');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin,'rsync'),'#!'+process.execPath+'\n'+
    'require("node:fs").writeFileSync('+JSON.stringify(started)+',String(process.pid));'+
    'process.kill(process.pid,"SIGSTOP"); setInterval(()=>{},1000);\n',{mode:0o755});
  const child=spawn(process.execPath,['-e',`
    const {harvest}=require(${JSON.stringify(require.resolve('../../apps/bootstrapper/dist/modules/storage/copy'))});
    const {nativeProcess}=require(${JSON.stringify(require.resolve('../../apps/bootstrapper/dist/common/runtime/process'))});
    const paths=${JSON.stringify(f.paths)};
    try {
      harvest(paths,{monotonicSeconds:()=>0,log:()=>{},process:{run(binary,args,opts){
        if(binary==='rsync')return nativeProcess.run(binary,args,opts);
        const values={'{{.State.Running}}':'false','{{.Image}}':'sha256:'+'a'.repeat(64),
          '{{.Config.Image}}':'gitlab:fixture','{{.State.Running}} {{.State.ExitCode}} {{.State.OOMKilled}}':'false 0 false'};
        if(binary!=='docker'||args[0]!=='inspect'||!Object.hasOwn(values,args[2]))throw Error('unexpected fixture command');
        return {stdout:values[args[2]],stderr:'',status:0};
      }}});
    } catch(error) {
      if(!error.uncertain||error.signal!=='SIGKILL')throw error;
      process.exitCode=31;
    }
  `],{env:{...process.env,PATH:bin+path.delimiter+process.env.PATH},stdio:'ignore',detached:true});
  const exited=once(child,'exit');
  t.after(async()=>{
    if(child.exitCode===null&&child.signalCode===null) {
      try {process.kill(-child.pid,'SIGKILL');}
      catch(error) {if(error.code!=='ESRCH')throw error;}
    }
    await exited;
  });
  for(let i=0;i<200&&!fs.existsSync(started)&&child.exitCode===null;i++)await delay(10);
  const pid=Number(fs.readFileSync(started,'utf8'));
  assert.equal(child.exitCode,null);
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
  assert(fs.readdirSync(f.paths.seed).some(name=>name.startsWith('.harvest-')));
  assert.equal(manifest.current(f.paths.seed),first);
  process.kill(pid,'SIGKILL');
  assert.deepEqual(await exited,[31,null]);
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
  assert.equal(manifest.current(f.paths.seed),first);
});
test('restore refuses absent authority, corruption, live writers and TLS leases before replacing data',t=>{
  const empty=fixture(t);restore(empty.paths,empty.runtime);assert.equal(empty.calls.length,0);
  fs.mkdirSync(path.join(empty.paths.seed,'srv'));assert.throws(()=>restore(empty.paths,empty.runtime),/legacy-seed/);
  for(const boundary of ['corruption','wrong-image','missing-image','running','certificate']){
    const f=fixture(t);harvest(f.paths,f.runtime);const source=manifest.current(f.paths.seed);f.calls.length=0;
    if(boundary==='corruption')fs.appendFileSync(path.join(source,'srv/gitlab/data/database'),'changed');
    if(boundary==='wrong-image')f.settings.wrongImage=true;
    if(boundary==='missing-image')delete process.env.GITLAB_IMAGE;
    if(boundary==='running')f.settings.running=true;
    if(boundary==='certificate')fs.mkdirSync(f.certificate);
    assert.throws(()=>restore(f.paths,f.runtime));assert(!f.calls.some(call=>call[0]==='rsync'));
    assert.equal(fs.readFileSync(path.join(f.paths.srv,'gitlab/data/database'),'utf8'),'fixture');
    assert(!fs.existsSync(path.join(f.paths.srv,'gitlab/data/.system-bootstrapper-restore-incomplete')));
  }
});
test('managed restore returns exact directory nanoseconds after removing both barriers', t => {
  const f = fixture(t);
  const roots = { srv: f.paths.srv, ssl: f.paths.ssl, letsencrypt: f.paths.certbot };
  const directories = [path.join(f.paths.srv, 'gitlab/data'), f.paths.certbot];
  for (const directory of directories) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const child = path.join(directory, 'timestamp-fixture');
      fs.writeFileSync(child, '');
      fs.unlinkSync(child);
      if (fs.statSync(directory, { bigint: true }).mtimeNs % 1000n !== 0n) break;
    }
    assert.notEqual(fs.statSync(directory, { bigint: true }).mtimeNs % 1000n, 0n);
  }
  const snapshot = harvest(f.paths, f.runtime);
  const record = manifest.verify(snapshot.root);
  const selected = ['srv/gitlab/data', 'letsencrypt'];
  const expected = selected.map(relative => {
    const index = record.entries.findIndex(entry => entry.path === relative);
    const time = record.publication.mtimeNs[index];
    assert.notEqual(BigInt(time) % 1000n, 0n);
    return time;
  });
  for (const root of Object.values(roots)) fs.rmSync(root, { recursive: true });
  restore(f.paths, f.runtime, snapshot);
  assert.deepEqual(directories.map(directory => fs.statSync(directory, { bigint: true }).mtimeNs.toString()), expected);
  assert.doesNotThrow(() => manifest.verifyRestoredPayload(record, roots));
  assert(!fs.existsSync(f.certificate));
  assert(!fs.existsSync(f.lock));
  assert(!fs.existsSync(path.join(directories[0], '.system-bootstrapper-restore-incomplete')));
});

test('historical Seed restore is verified without the managed timestamp finalization', t => {
  const f = fixture(t);
  const snapshot = harvest(f.paths, f.runtime);
  const legacy = path.join(f.paths.seed, 'snapshots/legacy');
  fs.cpSync(snapshot.root, legacy, { recursive: true });
  const filename = path.join(legacy, 'manifest.json');
  const record = JSON.parse(fs.readFileSync(filename, 'utf8'));
  delete record.publication;
  fs.writeFileSync(filename, JSON.stringify(record));
  f.calls.length = 0;
  restore(f.paths, f.runtime, manifest.verifiedGeneration(f.paths.seed, 'legacy'));
  assert.doesNotThrow(() => manifest.verifyRestoredPayload(record, {
    srv: f.paths.srv, ssl: f.paths.ssl, letsencrypt: f.paths.certbot,
  }));
  assert.deepEqual(f.calls.filter(([program]) => program === 'rsync').map(([, args]) => args),
    ['-aAX', '-aAX', '-aAX']);
  assert(!fs.existsSync(f.certificate) && !fs.existsSync(f.lock));
});

test('partial directory finalization retains Seed ownership and reestablishes the durable restore barrier', t => {
  for (const failingOperation of ['certificate-time', 'restore-time', 'restore-fsync', 'uncertain-time']) {
    const f = fixture(t);
    const snapshot = harvest(f.paths, f.runtime);
    const directory = path.join(f.paths.srv, 'gitlab/data');
    const marker = path.join(directory, '.system-bootstrapper-restore-incomplete');
    const uncertain = failingOperation === 'uncertain-time';
    const failure = new ProcessFailure('rsync', uncertain ? null : 12, uncertain ? 'SIGTERM' : null, uncertain);
    const fsyncSync = fs.fsyncSync;
    let attempts = 0;
    let failDataSync = false;
    const rollbackSync = [];
    f.settings.onFinalizeDirectory = args => {
      attempts++;
      assert.deepEqual(args.slice(0, 4), ['-dt', '--modify-window=-1', '--exclude=*', '--']);
      assert(args.slice(4).every(file => /^\/proc\/\d+\/fd\/\d+\/$/.test(file)));
      assert(fs.existsSync(f.lock));
      assert(!fs.existsSync(f.certificate));
      assert.equal(fs.existsSync(marker), attempts === 1);
      if ((failingOperation === 'certificate-time' && attempts === 1) ||
          (['restore-time', 'uncertain-time'].includes(failingOperation) && attempts === 2)) throw failure;
      if (failingOperation === 'restore-fsync' && attempts === 2) failDataSync = true;
    };
    fs.fsyncSync = descriptor => {
      const filename = fs.readlinkSync('/proc/self/fd/' + descriptor);
      if (failDataSync && filename === directory) {
        failDataSync = false;
        throw failure;
      }
      if (attempts === 2 && [directory, marker].includes(filename)) rollbackSync.push(filename);
      return fsyncSync(descriptor);
    };
    try {
      assert.throws(() => restore(f.paths, f.runtime, snapshot), error =>
        error.uncertain && (uncertain ? error === failure : error.exitCode === 12 && error.cause === failure));
    } finally {
      fs.fsyncSync = fsyncSync;
    }
    assert.equal(fs.readFileSync(marker, 'utf8'), 'system-bootstrapper-restore-incomplete\n');
    assert.equal(fs.statSync(marker).mode & 0o777, 0o600);
    assert(!fs.existsSync(f.certificate));
    assert(fs.existsSync(f.lock));
    assert(!f.logs.some(message => /^Ready\./.test(message)));
    if (failingOperation === 'certificate-time') assert.deepEqual(rollbackSync, []);
    else assert.deepEqual(rollbackSync, [marker, directory]);
  }
});

test('managed restore keeps a replacement certificate lease and refuses to report the payload ready', t => {
  const f = fixture(t);
  const snapshot = harvest(f.paths, f.runtime);
  const foreignOwner = path.join(f.certificate, 'fixture-owner');
  const marker = path.join(f.paths.srv, 'gitlab/data/.system-bootstrapper-restore-incomplete');
  let attempts = 0;
  f.settings.onFinalizeDirectory = () => {
    if (++attempts === 2) {
      fs.mkdirSync(f.certificate, { mode: 0o700 });
      fs.writeFileSync(foreignOwner, 'different holder');
    }
  };
  assert.throws(() => restore(f.paths, f.runtime, snapshot), error =>
    error.uncertain && error.code === 'restore-barrier-ownership-changed');
  assert(fs.existsSync(marker));
  assert(fs.existsSync(f.lock));
  assert.equal(fs.readFileSync(foreignOwner, 'utf8'), 'different holder');
  assert.throws(() => restore(f.paths, f.runtime, snapshot), /seed-operation-busy/);
  assert.equal(fs.readFileSync(foreignOwner, 'utf8'), 'different holder');
});

test('marker replacement during finalization preserves the primary failure and foreign ownership', t => {
  const f = fixture(t);
  const snapshot = harvest(f.paths, f.runtime);
  const marker = path.join(f.paths.srv, 'gitlab/data/.system-bootstrapper-restore-incomplete');
  const failure = new ProcessFailure('rsync', 12, null, false);
  let attempts = 0;
  f.settings.onFinalizeDirectory = () => {
    if (++attempts === 2) {
      fs.writeFileSync(marker, 'different holder', { mode: 0o600, flag: 'wx' });
      throw failure;
    }
  };
  assert.throws(() => restore(f.paths, f.runtime, snapshot), error =>
    error.uncertain && error.exitCode === 12 && error.cause === failure &&
    error.secondaryFailure.code === 'restore-marker-reestablishment-failed' &&
    error.secondaryFailure.cause.code === 'EEXIST');
  assert(fs.existsSync(f.lock));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'different holder');
});

test('directory retime stays on the opened inode when the live path becomes a symlink', t => {
  const f = fixture(t);
  const snapshot = harvest(f.paths, f.runtime);
  const data = path.join(f.paths.srv, 'gitlab/data');
  const displaced = path.join(f.root, 'displaced');
  const foreign = path.join(f.root, 'foreign');
  const markerName = '.system-bootstrapper-restore-incomplete';
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, 'sentinel'), 'not restore data');
  const before = fs.statSync(foreign, { bigint: true });
  let attempts = 0;
  f.settings.onFinalizeDirectory = () => {
    if (++attempts === 2) {
      fs.renameSync(data, displaced);
      fs.symlinkSync(foreign, data);
    }
  };
  assert.throws(() => restore(f.paths, f.runtime, snapshot), error => error.uncertain &&
    error.code === 'unsafe-seed-generation');
  assert(fs.existsSync(f.lock));
  assert.equal(fs.readlinkSync(data), foreign);
  assert.deepEqual(fs.readdirSync(foreign), ['sentinel']);
  assert.equal(fs.statSync(foreign, { bigint: true }).mtimeNs, before.mtimeNs);
  assert.equal(fs.readFileSync(path.join(displaced, markerName), 'utf8'),
    'system-bootstrapper-restore-incomplete\n');
});

test('interrupted restore retains startup guards and permits only settled failure retry',t=>{
  for(const uncertainCopy of [false,true]){
    const f=fixture(t);harvest(f.paths,f.runtime);Object.assign(f.settings,{copyFailure:'ssl',uncertainCopy});
    assert.throws(()=>restore(f.paths,f.runtime),/external-command-failed/);
    const marker=path.join(f.paths.srv,'gitlab/data/.system-bootstrapper-restore-incomplete');assert(fs.existsSync(marker));
    assert.equal(fs.existsSync(f.lock),uncertainCopy);assert.equal(fs.existsSync(f.certificate),uncertainCopy);
    if(!uncertainCopy){f.settings.copyFailure=false;restore(f.paths,f.runtime);assert(!fs.existsSync(marker));}
  }
});
test('restore preserves the original transfer failure if certificate lock cleanup fails',t=>{
  const f=fixture(t);
  harvest(f.paths,f.runtime);
  f.settings.copyFailure='ssl';
  const rmdirSync=fs.rmdirSync, cleanup=Error('fixture certificate cleanup failure');
  fs.rmdirSync=(target,options)=>{
    if(target===f.certificate)throw cleanup;
    return rmdirSync(target,options);
  };
  try {
    assert.throws(()=>restore(f.paths,f.runtime),error=>error.uncertain&&error.exitCode===12&&
      error.cause instanceof ProcessFailure&&error.cause.status===12&&
      error.secondaryFailure.code==='restore-cleanup-failed'&&error.secondaryFailure.cause===cleanup);
  } finally {fs.rmdirSync=rmdirSync;}
  assert(fs.existsSync(path.join(f.paths.srv,'gitlab/data/.system-bootstrapper-restore-incomplete')));
  assert(fs.existsSync(f.lock));assert(fs.existsSync(f.certificate));
});
test('incremental Harvest reuses only unchanged backup inodes and restores a named generation independently', t => {
  const f = fixture(t);
  const relative = 'gitlab/data';
  const files = ['unchanged', 'same-size-content', 'permissions', 'mtime'];
  const live = (name) => path.join(f.paths.srv, relative, name);
  const saved = (generation, name) => path.join(generation.root, 'srv', relative, name);
  const exact = (file) => fs.statSync(file, { bigint: true });
  for (const file of files) {
    fs.writeFileSync(live(file), 'aaaa', { mode: 0o640 });
    // Set the baseline after creation so a restrictive umask cannot erase the mode change.
    fs.chmodSync(live(file), 0o640);
    fs.utimesSync(live(file), 1700000000, 1700000000);
  }
  fs.symlinkSync('unchanged', live('alias'));
  const first = harvest(f.paths, f.runtime);
  const priorMetadata = files.map((file) => exact(saved(first, file)));
  assert.equal(fs.statSync(saved(first, 'permissions')).mode & 0o777, 0o640);
  fs.writeFileSync(live('same-size-content'), 'bbbb');
  fs.utimesSync(live('same-size-content'), 1700000000, 1700000000);
  fs.chmodSync(live('permissions'), 0o600);
  fs.utimesSync(live('mtime'), 1700000001, 1700000001);
  const second = harvest(f.paths, f.runtime);

  assert.equal(exact(saved(first, 'unchanged')).ino, exact(saved(second, 'unchanged')).ino);
  assert.notEqual(exact(live('unchanged')).ino, exact(saved(second, 'unchanged')).ino);
  files.slice(1).forEach((file) => {
    assert.notEqual(exact(saved(first, file)).ino, exact(saved(second, file)).ino, file);
  });
  assert.equal(fs.readFileSync(saved(first, 'same-size-content'), 'utf8'), 'aaaa');
  assert.equal(fs.readFileSync(saved(second, 'same-size-content'), 'utf8'), 'bbbb');
  files.forEach((file, index) => {
    const old = exact(saved(first, file));
    for (const field of ['mode', 'uid', 'gid', 'mtimeNs']) {
      assert.equal(old[field], priorMetadata[index][field]);
    }
    assert.equal(exact(saved(second, file)).mtimeNs, exact(live(file)).mtimeNs);
  });
  assert.equal(fs.statSync(saved(second, 'permissions')).mode & 0o777, 0o600);
  assert.equal(fs.readlinkSync(saved(second, 'alias')), 'unchanged');
  assert.deepEqual(manifest.verifiedGeneration(f.paths.seed, first.generation), first);
  assert.deepEqual(manifest.verifiedGeneration(f.paths.seed), second);

  for (const directory of [f.paths.srv, f.paths.ssl, f.paths.certbot]) {
    fs.rmSync(directory, { recursive: true });
  }
  restore(f.paths, f.runtime, first);
  assert.equal(fs.readFileSync(live('same-size-content'), 'utf8'), 'aaaa');
  assert.equal(exact(live('permissions')).mode, exact(saved(first, 'permissions')).mode);
  assert.equal(exact(live('mtime')).mtimeNs, exact(saved(first, 'mtime')).mtimeNs);
  assert.notEqual(exact(live('unchanged')).ino, exact(saved(first, 'unchanged')).ino);
  fs.writeFileSync(live('unchanged'), 'locally changed after restore');
  assert.equal(fs.readFileSync(saved(first, 'unchanged'), 'utf8'), 'aaaa');
  assert.equal(fs.readFileSync(saved(second, 'unchanged'), 'utf8'), 'aaaa');
});

test('retention requires the verified current replacement and preserves protected, unknown and incomplete history', t => {
  const { applySeedRetention, seedRetention } = require('../../apps/bootstrapper/dist/modules/storage/retention');
  const f = fixture(t);
  const other = fixture(t);
  const database = path.join(f.paths.srv, 'gitlab/data/database');
  const first = harvest(f.paths, f.runtime);
  fs.writeFileSync(database, 'another generation');
  const pinned = harvest(f.paths, f.runtime);
  fs.writeFileSync(database, 'third generation');
  const replacement = harvest(f.paths, f.runtime);
  const foreign = harvest(other.paths, other.runtime);
  const snapshots = path.join(f.paths.seed, 'snapshots');
  fs.cpSync(foreign.root, path.join(snapshots, foreign.generation), { recursive: true, preserveTimestamps: true });
  const legacy = path.join(snapshots, 'legacy');
  fs.cpSync(first.root, legacy, { recursive: true, preserveTimestamps: true });
  const legacyManifest = path.join(legacy, 'manifest.json');
  const record = JSON.parse(fs.readFileSync(legacyManifest, 'utf8'));
  delete record.publication;
  fs.writeFileSync(legacyManifest, JSON.stringify(record));
  fs.mkdirSync(path.join(f.paths.seed, '.harvest-interrupted'));
  fs.mkdirSync(path.join(snapshots, 'partial'));
  fs.symlinkSync(other.paths.seed, path.join(snapshots, 'unexpected-link'));
  fs.writeFileSync(path.join(f.paths.seed, 'keep-generations'), pinned.generation + '\n', { mode: 0o600 });

  assert.equal(seedRetention('all'), undefined);
  assert.equal(seedRetention('1'), 1);
  for (const invalid of ['0', '-2', '1.5', 'Infinity', '1000000000000000000000']) {
    assert.throws(() => seedRetention(invalid), /invalid-seed-retention/);
  }
  assert.deepEqual(applySeedRetention(f.paths.seed, replacement, seedRetention('all')), []);
  assert.throws(() => applySeedRetention(f.paths.seed, first, 1), /seed-retention-replacement-changed/);
  const replacementFile = path.join(replacement.root, 'srv/gitlab/data/database');
  fs.writeFileSync(replacementFile, 'corrupt');
  assert.throws(() => applySeedRetention(f.paths.seed, replacement, 1), /seed-payload-invalid/);
  assert.ok(fs.existsSync(first.root));
  const listed = manifest.listSeedGenerations(f.paths.seed);
  for (const [generation, status] of [
    [first.generation, 'verified'], [replacement.generation, 'corrupt'],
    ['legacy', 'verified'], ['partial', 'incomplete'],
    ['interrupted', 'incomplete'], ['unexpected-link', 'corrupt'],
  ]) {
    assert.equal(listed.find((entry) => entry.generation === generation)?.status, status);
  }

  fs.writeFileSync(database, 'verified replacement after discovering damage');
  const repaired = harvest(f.paths, f.runtime);
  assert.deepEqual(applySeedRetention(f.paths.seed, repaired, 1), [first.generation]);
  assert.ok(!fs.existsSync(first.root));
  assert.ok(fs.existsSync(replacement.root), 'corruption has no automatic deletion authority');
  assert.ok(fs.existsSync(pinned.root));
  assert.ok(fs.existsSync(legacy));
  assert.ok(fs.existsSync(path.join(snapshots, foreign.generation)));
  assert.ok(fs.existsSync(path.join(snapshots, 'partial')));
  assert.equal(manifest.verifiedGeneration(f.paths.seed).generation, repaired.generation);
});

test('coordinated history requires a verified completed-pair expiry receipt with the exact Seed digest', t => {
  const { applySeedRetention } = require('../../apps/bootstrapper/dist/modules/storage/retention');
  const f = fixture(t);
  const token = 'a'.repeat(48);
  fs.mkdirSync(f.certificate);
  fs.writeFileSync(path.join(f.certificate, 'coordinated-owner'), token);
  const former = harvest(f.paths, f.runtime, token);
  const replacement = harvest(f.paths, f.runtime, token);
  assert.deepEqual(applySeedRetention(f.paths.seed, replacement, 1), []);
  assert.deepEqual(applySeedRetention(f.paths.seed, replacement, 1, {
    paired: new Map([[former.generation, {
      manifestSha256: 'a'.repeat(64),
      expire: () => assert.fail('wrong digest'),
    }]]),
  }), []);
  assert.throws(() => applySeedRetention(f.paths.seed, replacement, 1, {
    paired: new Map([[former.generation, {
      manifestSha256: former.manifestSha256,
      expire: () => { throw Error('pair retirement receipt failure'); },
    }]]),
  }), /pair retirement receipt failure/);
  assert.ok(fs.existsSync(former.root));
  let expired = false;
  const removed = applySeedRetention(f.paths.seed, replacement, 1, {
    paired: new Map([[former.generation, {
      manifestSha256: former.manifestSha256,
      expire() {
        assert.ok(fs.existsSync(former.root));
        assert.deepEqual(manifest.verifiedGeneration(f.paths.seed), replacement);
        expired = true;
      },
    }]]),
  });
  assert.ok(expired);
  assert.deepEqual(removed, [former.generation]);
  assert.ok(!fs.existsSync(former.root));
  assert.deepEqual(manifest.verifiedGeneration(f.paths.seed), replacement);
});

test('the selected Seed medium blocks competing operations and refuses another lock owner', t => {
  const { applySeedRetention, holdSeedMedium } = require('../../apps/bootstrapper/dist/modules/storage/retention');
  const f = fixture(t);
  const first = harvest(f.paths, f.runtime);
  const release = holdSeedMedium(f.paths.seed);
  f.calls.length = 0;
  assert.throws(() => harvest(f.paths, f.runtime), /seed-operation-busy/);
  assert.throws(() => restore(f.paths, f.runtime), /seed-operation-busy/);
  assert.throws(() => applySeedRetention(f.paths.seed, first, 1), /seed-operation-busy/);
  assert.deepEqual(f.calls, []);
  assert.ok(fs.existsSync(f.lock));
  fs.renameSync(f.lock, f.lock + '-fixture-old');
  fs.mkdirSync(f.lock);
  assert.throws(release, /seed-medium-lease-ownership-changed/);
  assert.ok(fs.existsSync(f.lock));
});

test('corruption beneath a named Seed stops restore before configuration import and the live copy', t => {
  const f = fixture(t);
  const earlier = harvest(f.paths, f.runtime);
  fs.writeFileSync(path.join(f.paths.srv, 'gitlab/data/database'), 'later');
  const latest = harvest(f.paths, f.runtime);
  fs.writeFileSync(path.join(earlier.root, 'srv/gitlab/data/database'), 'corruption');
  f.calls.length = 0;
  assert.throws(() => restore(f.paths, f.runtime, earlier, () => {
    assert.fail('configuration import must not begin');
  }), /seed-payload-invalid/);
  assert.ok(!f.calls.some(([binary]) => binary === 'rsync'));
  assert.equal(fs.readFileSync(path.join(f.paths.srv, 'gitlab/data/database'), 'utf8'), 'later');
  assert.deepEqual(manifest.verifiedGeneration(f.paths.seed), latest);
});

test('interruption between snapshot and current renames preserves the selected recovery generation and barriers', t => {
  const { applySeedRetention } = require('../../apps/bootstrapper/dist/modules/storage/retention');
  const f = fixture(t);
  const original = harvest(f.paths, f.runtime);
  const current = path.join(f.paths.seed, 'current');
  const renameSync = fs.renameSync;
  fs.writeFileSync(path.join(f.paths.srv, 'gitlab/data/database'), 'unselected replacement');
  try {
    fs.renameSync = (source, destination) => {
      if (destination === current) {
        throw Error('fixture-publication-interruption');
      }
      return renameSync(source, destination);
    };
    assert.throws(() => harvest(f.paths, f.runtime), error =>
      error.code === 'seed-publication-unconfirmed' && error.uncertain);
  } finally {
    fs.renameSync = renameSync;
  }
  assert.equal(fs.readlinkSync(current), 'snapshots/' + original.generation);
  assert.deepEqual(manifest.verifiedGeneration(f.paths.seed), original);
  assert.ok(fs.existsSync(f.lock));
  assert.ok(fs.existsSync(f.certificate));
  assert.throws(() => applySeedRetention(f.paths.seed, original, 1), /seed-operation-busy/);
  assert.ok(fs.existsSync(original.root));
});
