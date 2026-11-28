'use strict';
// Storage acceptance stays inside owned disposable daemons. A separate outer
// volume models removable backup media; live data remains on each daemon's root.
const {LABEL}=require('../shared/disposable-candidate');
const {stageCommandFailure,restoreGuardReason}=require('../shared/stage-diagnostics');
const DEVICE='/seed-device';
const MOUNT='/external-seed';
const SEED=MOUNT+'/seed';
const STORAGE_ENTRY='/system/dist/modules/storage/entry.js';
const HELPER_LABEL='org.system-bootstrapper.storage-operation';
const HELPER_INSPECT='{"id":{{json .Id}},"name":{{json .Name}},"label":{{json (index .Config.Labels "'+HELPER_LABEL+'")}},'+
  '"state":{{json .State.Status}},"exit":{{json .State.ExitCode}},"running":{{json .State.Running}},'+
  '"paused":{{json .State.Paused}},"restarting":{{json .State.Restarting}},"dead":{{json .State.Dead}},'+
  '"restartPolicy":{{json .HostConfig.RestartPolicy.Name}}}';
async function prepareOwner(candidate,dependencies={}) {
  const Owner=dependencies.Owner||require('../shared/disposable-candidate').Candidate;
  const owner=new Owner({...candidate.spec,fullAcceptance:false,recoveryAcceptance:false},
    {docker:candidate.exec,now:candidate.now,sleep:candidate.sleep,checkpoint:candidate.checkpoint,cleanupKind:'platform-seed-fixture'});
  owner.deadline=candidate.deadline;
  Object.defineProperty(owner,'canceled',{configurable:true,get:()=>candidate.canceled,set:()=>{}});
  candidate.backupOwner=owner;
  owner.checkpoint(owner);
  const volume=await owner.create('volume',['volume','create','--label',LABEL+'='+owner.id,owner.name]);
  return ['--mount','type=volume,source='+volume+',target='+DEVICE];
}
async function attach(candidate) {
  if(!candidate.backupOwner)throw Error('storage-backup-owner-required');
  await candidate.call(['exec',candidate.daemon,'sh','-ec',
    'test -d '+DEVICE+'; mkdir -p '+MOUNT+'; mount --bind '+DEVICE+' '+MOUNT+'; mkdir -p '+SEED]);
}
async function detach(candidate,{retainDevice=false}={}) {
  await candidate.call(['exec',candidate.daemon,'sh','-ec',
    retainDevice?'umount '+MOUNT+'; rmdir '+MOUNT:'umount '+MOUNT+'; umount '+DEVICE+'; rmdir '+MOUNT+' '+DEVICE]);
  await assertAbsent(candidate);
}
async function assertAbsent(candidate) {
  const result=await candidate.call(['exec',candidate.daemon,'sh','-ec',
    'test ! -e '+SEED+'; ! awk \'$5 == "'+MOUNT+'" { found=1 } END { exit !found }\' /proc/self/mountinfo; printf absent']);
  if(result!=='absent')throw Error('storage-backup-still-attached');
}
async function verifyLocalLive(candidate,base) {
  if(!['/candidate-data/platform','/recovered-data/platform'].includes(base))throw Error('storage-owned-root-required');
  const result=await candidate.call(['exec',candidate.daemon,'sh','-ec',
    'if ! test "$(stat -c %d /)" = "$(stat -c %d '+base+')"; then printf storage-live-not-on-root; exit 1; fi; '+
    'if test -e '+SEED+'; then printf storage-backup-still-attached; exit 1; fi; printf local'],
    {failureCodes:{...failureCodes('storage-live-not-on-root'),...failureCodes('storage-backup-still-attached')}});
  if(result!=='local')throw Error('storage-live-not-on-root');
  const marker=await candidate.call(['exec',candidate.daemon,'cat',base+'/.system-bootstrapper-volume']);
  if(marker!=='system-bootstrapper-persistence-v1')throw Error('storage-live-marker-invalid');
  const containers=JSON.parse(await candidate.inner(['inspect','system_bootstrapper_1','system_gitlab_1']));
  if(containers.length!==2||containers.some(item=>item.Mounts.some(mount=>mount.Destination==='/seed'||mount.Source===MOUNT||mount.Source===SEED)))throw Error('storage-permanent-backup-binding');
  candidate.localLiveVerified=true;
}
module.exports={DEVICE,MOUNT,SEED,prepareOwner,attach,detach,assertAbsent,verifyLocalLive};

async function prepareLocal(candidate,base) {
  if(!['/candidate-data/platform','/recovered-data/platform'].includes(base))throw Error('storage-owned-root-required');
  await candidate.inner(['run','--rm','--network','none','--entrypoint','node',
    '--mount','type=bind,src=/,dst=/host','--env','PERSISTENCE_MODE=local','--env','PERSISTENT_MOUNT=/',
    '--env','PERSISTENT_DIR='+base,'system-candidate:under-test','/system/dist/cli/main.js','storage','prepare-local']);
}
function failureCodes(code) {
  return {[code]:code,['Seed operation failed: '+code+'.']:code};
}
function guardCommandFailure(error,phase) {
  if(['canceled-or-overall-timeout','candidate-overall-timeout','candidate-cleanup-timeout',
    'storage-restore-helper-inventory-unverified'].includes(error?.message))return error;
  return stageCommandFailure(error,phase,restoreGuardReason);
}
async function refused(candidate,code,operation='harvest',seed,phase) {
  try {
    await candidate.inner(['exec',...(seed?['--env','SEED_DIR='+seed]:[]),'-w','/system','system_bootstrapper_1',
      'node',STORAGE_ENTRY,'launch',operation],
      {timeout:null,failureCodes:failureCodes(code)});
  } catch(error) {
    if(error.message===code&&error.exitCode===1&&!error.systemCode&&!error.signal&&error.uncertain!==true)return;
    if(phase)throw guardCommandFailure(error,phase);
    throw error;
  }
  throw Error(phase?restoreGuardReason(phase,'not-refused'):'storage-refusal-not-enforced');
}
async function helperInventory(candidate) {
  const readback=()=>Error('storage-restore-helper-inventory-unverified');
  const raw=await candidate.inner(['container','ls','--all','--quiet','--no-trunc','--filter','label='+HELPER_LABEL]);
  if(typeof raw!=='string')throw readback();
  const ids=raw===''?[]:raw.split(/\r?\n/);
  if(ids.length>16||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9]{64}$/.test(id)))throw readback();
  const entries=[];
  for(const id of ids.sort()){
    const raw=await candidate.inner(['container','inspect','--format',HELPER_INSPECT,id]);
    let row;
    try{row=JSON.parse(raw);}catch{throw readback();}
    if(row?.id!==id||typeof row.label!=='string'||!/^system-storage-(?:restore|harvest)-[a-f0-9]{24}$/.test(row.label)||
      row.name!=='/'+row.label||row.state!=='exited'||!Number.isInteger(row.exit)||row.exit<0||row.exit>255||
      row.running!==false||row.paused!==false||row.restarting!==false||row.dead!==false||
      !['','no'].includes(row.restartPolicy))throw readback();
    entries.push([id,row.name,row.exit]);
  }
  return JSON.stringify(entries);
}
async function verifyHelperSettlement(candidate,before) {
  if(await helperInventory(candidate)!==before)throw Error('storage-restore-helper-settlement-unverified');
}
async function serviceIdentity(candidate) {
  return candidate.inner(['inspect','--format','{{.Id}} {{.State.Running}} {{.RestartCount}}','system_gitlab_1']);
}
async function refuseMissingTarget(candidate) {
  const before=await serviceIdentity(candidate);
  await assertAbsent(candidate);
  await refused(candidate,'seed-target-unavailable');
  await assertAbsent(candidate);
  if(await serviceIdentity(candidate)!==before)throw Error('storage-guard-changed-live-service');
  candidate.missingBackupGuardVerified=true;
}
async function refuseLockedLive(candidate,operation='harvest') {
  const identity=operation==='restore'?()=>candidate.inner(['ps','-aq','--filter','name=^/system_gitlab_1$']):()=>serviceIdentity(candidate);
  const before=await identity(),helpers=await helperInventory(candidate);
  // A bare directory has no owner the storage launcher can independently
  // reconcile. Use the same owned lease as controller startup.
  const entry=['-w','/system','system_bootstrapper_1','node',STORAGE_ENTRY];
  const operationId=await candidate.inner(['exec',...entry,'startup-begin','1'],{timeout:null});
  if(!/^startup-[a-f0-9]{32}$/.test(operationId))throw Error('storage-restore-lease-identity-unverified');
  await refused(candidate,'storage-operation-busy',operation);
  // A timed-out or unresolved helper can still start. Keep the lease until
  // the refusal and absence of new helpers are independently verified.
  await verifyHelperSettlement(candidate,helpers);
  if(await identity()!==before)throw Error('storage-guard-changed-live-service');
  await candidate.inner(['exec','--env','SYSTEM_STARTUP_OPERATION='+operationId,...entry,'startup-finish'],{timeout:null});
  candidate.globalLeaseVerified=true;
}
function prepareCorruptSeed(seed) {
  const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
  const manifest=require('/system/dist/modules/storage/manifest');
  const {ensureSeedRepository}=require('/system/dist/modules/storage/retention');
  const stage=fs.mkdtempSync(path.join(seed,'.harvest-g-'+crypto.randomBytes(16).toString('hex')+'-'));
  for(const directory of ['srv/gitlab/config','srv/gitlab/log','srv/gitlab/data','ssl','letsencrypt']){
    fs.mkdirSync(path.join(stage,directory),{recursive:true,mode:0o700});
  }
  fs.writeFileSync(path.join(stage,'srv/gitlab/config/.storage-acceptance-proof'),'storage-seed-fixture',
    {mode:0o600,flag:'wx'});
  const generation=manifest.stageGeneration(stage);
  manifest.create(stage,{generation,repository:ensureSeedRepository(seed),owner:'standalone'});
  manifest.publish(seed,stage);
  process.stdout.write(generation);
}
async function refuseInvalidRestore(candidate,base) {
  if(base!=='/recovered-data/platform')throw Error('storage-owned-root-required');
  await candidate.stage('storage-refuse-nonempty-and-corrupt-restore',async()=>{
    const command=async(phase,action)=>{
      try{return await action();}catch(error){
        throw guardCommandFailure(error,phase);
      }
    };
    const helpers=await command('helper-inventory',()=>helperInventory(candidate));
    const settle=async()=>{
      const actual=await command('helper-inventory',()=>helperInventory(candidate));
      if(actual!==helpers)throw Error('storage-restore-helper-settlement-unverified');
    };
    const outer=(name,...args)=>candidate.call(['exec',candidate.daemon,name,...args]);
    const selected=()=>command('original-seed-readback',()=>outer('readlink',SEED+'/current'));
    const current=await selected();
    if(!/^snapshots\/[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(current))throw Error('storage-completed-seed-required');
    const marker=base+'/gitlab/data/.storage-existing';
    const markerIdentity=await command('nonempty-prepare',()=>outer('sh','-ec',
      'umask 077; set -C; test ! -e "$1"; test ! -L "$1"; printf retained > "$1"; stat -c %d:%i -- "$1"','sh',marker));
    if(!/^[0-9]+:[0-9]+$/.test(markerIdentity))throw Error('storage-restore-nonempty-identity-unverified');
    await refused(candidate,'restore-target-not-empty','restore',undefined,'nonempty');
    await settle();
    await command('nonempty-readback',()=>outer('sh','-ec',
      'test -f "$1"; test ! -L "$1"; test "$(stat -c %d:%i -- "$1")" = "$2"; test "$(cat -- "$1")" = retained; rm -- "$1"',
      'sh',marker,markerIdentity));

    // A published Seed can share file inodes across generations and verifies
    // nanosecond timestamps. The negative probe owns a separate tiny Seed.
    const seed=await command('isolated-prepare',()=>outer('mktemp','-d',MOUNT+'/.candidate-corrupt-seed.XXXXXX'));
    if(!/^\/external-seed\/\.candidate-corrupt-seed\.[A-Za-z0-9]{6}$/.test(seed))throw Error('storage-owned-root-required');
    const seedIdentity=await command('isolated-prepare',()=>outer('stat','-c','%d:%i','--',seed));
    if(!/^[0-9]+:[0-9]+$/.test(seedIdentity))throw Error('storage-restore-isolated-identity-unverified');
    const image='candidate-gitlab:under-test';
    const imageId=await command('isolated-prepare',()=>candidate.inner(['image','inspect','--format','{{.Id}}',image]));
    if(!/^sha256:[a-f0-9]{64}$/.test(imageId))throw Error('seed-image-identity-mismatch');
    const generation=await command('isolated-prepare',()=>candidate.inner(['run','--rm','--pull','never','--network','none','--read-only','--entrypoint','node',
      '--mount','type=bind,src='+seed+',dst=/seed','--env','GITLAB_IMAGE='+image,'--env','GITLAB_IMAGE_ID='+imageId,
      'system-candidate:under-test','-e','('+prepareCorruptSeed.toString()+')(process.argv[1]);','/seed']));
    if(!/^g-[a-f0-9]{32}-[A-Za-z0-9]{6}$/.test(generation))throw Error('storage-completed-seed-required');
    await command('isolated-check',()=>candidate.inner(['exec','--env','SEED_DIR='+seed,'-w','/system','system_bootstrapper_1','node',
      STORAGE_ENTRY,'launch','restore','--check-only'],{timeout:null}));
    await settle();
    const proof=seed+'/snapshots/'+generation+'/srv/gitlab/config/.storage-acceptance-proof';
    await command('isolated-corrupt',()=>outer('sh','-ec','printf corrupt > "$1"','sh',proof));
    await refused(candidate,'seed-payload-invalid','restore',seed,'corrupt');
    await settle();
    await command('live-readback',()=>outer('sh','-ec',
      'test -d "$1"; test ! -L "$1"; contents=$(ls -A -- "$1"); test -z "$contents"; test ! -e "$1/.system-bootstrapper-restore-incomplete"','sh',base+'/gitlab/data'));
    if(await selected()!==current)throw Error('storage-completed-seed-required');
    await command('isolated-cleanup',()=>outer('sh','-ec',
      'test -d "$1"; test ! -L "$1"; test "$(stat -c %d:%i -- "$1")" = "$2"; rm -rf -- "$1"; test ! -e "$1"; test ! -L "$1"',
      'sh',seed,seedIdentity));
    candidate.invalidRestoreGuardVerified=true;
  });
}
async function verifyControlWithoutBackup(candidate) {
  await assertAbsent(candidate);
  const identity=async()=>JSON.parse(await candidate.inner(['inspect','--format',
    '{"id":{{json .Id}},"image":{{json .Image}},"started":{{json .State.StartedAt}},"running":{{json .State.Running}}}',
    'system_bootstrapper_1']));
  const before=await identity();
  const networks=JSON.parse(await candidate.inner(['inspect','--format','{{json .NetworkSettings.Networks}}','system_bootstrapper_1']));
  const gateway=networks.bridge?.Gateway;
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(gateway||''))throw Error('missing-private-gateway');
  const script="let text='';process.stdin.on('data',x=>text+=x);process.stdin.on('end',async()=>{try{const input=JSON.parse(text);await ("+async function(input){
    const fs=require('fs'),https=require('https');
    const request=(route,body,headers={})=>new Promise((resolve,reject)=>{
      const req=https.request({hostname:'sync.candidate.test',servername:'sync.candidate.test',path:route,port:443,method:'POST',
        lookup:(_host,options,done)=>options.all?done(null,[{address:input.gateway,family:4}]):done(null,input.gateway,4),
        ca:fs.readFileSync(input.certificate),rejectUnauthorized:true,headers,timeout:10000},res=>{
        const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size>1048576){req.destroy();reject(Error());}else chunks.push(chunk);});
        res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));
      });req.on('error',reject);req.on('timeout',()=>req.destroy(Error()));req.end(body);
    });
    const login=await request('/login',JSON.stringify({username:input.user,password:input.password}),{'Content-Type':'application/json'});
    if(login.status!==200)throw Error();
    const boundary='storage-acceptance-'+require('crypto').randomBytes(16).toString('hex');
    const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="bootstrapper.zip"; filename="bootstrapper.zip"\r\nContent-Type: application/zip\r\n\r\n'),fs.readFileSync('/system/bootstrapper.zip'),Buffer.from('\r\n--'+boundary+'--\r\n')]);
    const response=await request('/config/zip',body,{'Content-Type':'multipart/form-data; boundary='+boundary,Authorization:'Bearer '+JSON.parse(login.body).accessToken});
    const result=JSON.parse(response.body);
    if(response.status!==200||result.applyMode!=='none'||result.status?.needRestart!==false)throw Error();
    process.stdout.write('accepted');
  }.toString()+")(input);}catch{process.exitCode=1;}});";
  const certificate=candidate.spec.restore?.expected?.acme?require('./local-acme').ISSUANCE_CA:'/ssl/live/recovery-fixture/fullchain.pem';
  const result=await candidate.inner(['exec','-i','system_bootstrapper_1','node','-e',script],
    {input:JSON.stringify({gateway,certificate,user:candidate.secrets.user,password:candidate.secrets.password}),timeout:30000});
  if(result!=='accepted')throw Error('storage-push-without-backup-failed');
  if(!before.running||JSON.stringify(await identity())!==JSON.stringify(before))throw Error('storage-unchanged-push-restarted-controller');
  // An unchanged Push no longer requests a platform restart. Exercise that
  // contract first, then deliberately restart this same owned controller to
  // retain the independent no-backup startup and authenticated Fetch proof.
  await candidate.inner(['restart','--time','30','system_bootstrapper_1']);
  await candidate.wait(async()=>{
    const after=await identity();
    if(after.id!==before.id||after.image!==before.image)throw Object.assign(Error('storage-restart-controller-identity-changed'),{noRetry:true});
    return after.running&&after.started!==before.started;
  },180000);
  const recovery=require('./recovery');
  await candidate.wait(async()=>{
    const page=await recovery.tlsProbe(candidate,'wizard.candidate.test','/',{},{certificate});return page.status===200&&/<html/i.test(page.body);
  },candidate.spec.readinessMilliseconds||600000);
  // Wizard routing can return before Sync has reopened its listener.
  await recovery.syncFetch(candidate,{certificate},{waitForReady:true});
  await assertAbsent(candidate);
  candidate.backupDetached=true;
}
Object.assign(module.exports,{prepareLocal,failureCodes,refused,refuseMissingTarget,refuseLockedLive,refuseInvalidRestore,verifyControlWithoutBackup});
