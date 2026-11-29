'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {once}=require('node:events');
const {ManagedChildProcess}=require('/system/dist/common/runtime/managedChild');
const {CleanupService}=require('/system/dist/modules/cleanup/cleanup.service');
const {CleanupFiles}=require('/system/dist/modules/cleanup/files');
const {DockerCleanupBackend}=require('/system/dist/modules/cleanup/dockerCleanup');
const {BuildCleanupBackend}=require('/system/dist/modules/cleanup/buildCleanupBackend');
const {CleanupLease}=require('/system/dist/modules/cleanup/lease');
const {cleanupAuthority}=require('/system/dist/modules/cleanup/authority');
const {buildWithJobCache,builderName,volumeName}=require('/system/dist/modules/cleanup/buildCache');
const {checkCapacity,measureDockerStorage}=require('/system/dist/modules/cleanup/capacity');
const {cleanupScopes}=require('/system/dist/modules/cleanup/types');

const project='919100',otherProject='919101',active='919180',failed='919181',canceled='919182',current='919185';
const ciServer='https://gitlab.cleanup-fixture.invalid';
const owns='org.system-bootstrapper.cleanup-fixture';
const jobLabel='org.system-bootstrapper.test-job',projectLabel='org.system-bootstrapper.test-project';
const kindLabel='org.system-bootstrapper.test-kind',authorityLabel='org.system-bootstrapper.cleanup-authority';
const runLabel='com.system-bootstrapper.test-run';
const nodeImage='node:24.22.0-alpine3.24@sha256:44fce696f38ba8c987c4db89954051000bbd05ffd8d8659ba15ed4a8602e937f';
const runnerPrefix='com.gitlab.gitlab-runner.';
const timeout=240000;
let phase='daemon';

function command(processRunner,context,args,overrides={}){
  return processRunner.run('docker',args,{cwd:context.root,env:context.env,
    signal:context.signal,timeout:30000,...overrides}).then(output=>output.trim());
}

function encodeLabels(values){
  return Object.entries(values).flatMap(([key,value])=>['--label',key+'='+value]);
}

async function validateDaemon(docker,runId,daemonId){
  assert(/^[a-f0-9]{24}$/.test(runId||'')&&/^[a-zA-Z0-9:.-]{12,128}$/.test(daemonId||'')&&
    fs.lstatSync('/var/run/docker.sock').isSocket(),'cleanup-fixture-identity-required');
  const identity=JSON.parse(await docker(['info','--format','{{json .}}']));
  assert(identity.ID===daemonId&&identity.Labels?.includes(owns+'='+runId)&&
    identity.DockerRootDir==='/var/lib/docker','cleanup-fixture-daemon-mismatch');
}

async function verifyLease(processRunner,context,jobState,runId,daemonId,docker){
  const owner=spawn(process.execPath,[__filename,runId,daemonId,'lease-owner'],{env:context.env,
    stdio:['ignore','ignore','ignore','ipc']});
  const exited=once(owner,'exit');
  const contenderAbort=new AbortController();
  let release,next;
  try {
    const [message]=await Promise.race([once(owner,'message',{signal:context.signal}),exited]);
    assert.equal(message,'acquired');
    const lock='system-cleanup-lock-'+cleanupAuthority(context.env).slice(0,24)+'-'+project;
    const lookup=()=>docker(['container','ls','-aq','--no-trunc','--filter','name=^/'+lock+'$']);
    const original=await lookup();
    assert(/^[a-f0-9]{64}$/.test(original));
    const observed=Promise.withResolvers();
    const observer={async run(binary,args,options){
      const output=await processRunner.run(binary,args,options);
      if(args[0]==='container'&&args[1]==='inspect'&&args.at(-1)===original)observed.resolve();
      return output;
    }};
    next=new CleanupLease(observer,jobState).acquire({...context,
      signal:AbortSignal.any([context.signal,contenderAbort.signal])});
    void next.catch(observed.reject);
    await observed.promise;
    assert.equal(await lookup(),original,'a concurrent caller displaced a live lease');
    assert.equal(owner.kill('SIGKILL'),true);
    assert.deepEqual(await exited,[null,'SIGKILL']);
    release=await next;
    const adopted=await lookup();
    assert(/^[a-f0-9]{64}$/.test(adopted)&&adopted!==original,'killed owner was not reconciled');
    await release();release=undefined;next=undefined;
    assert.equal(await lookup(),'');
  } finally {
    if(owner.exitCode===null&&owner.signalCode===null)owner.kill('SIGKILL');
    contenderAbort.abort();
    if(release)await release();
    else if(next)await next.then(unlock=>unlock(),()=>{});
    await exited;
  }
}

async function postCleanup(service,files,processRunner,context,currentContainer){
  phase='post-scratch';
  const root=fs.mkdtempSync('/tmp/cleanup-native-post-');
  const env={...context.env,GITLAB_CI:'true',CI_PROJECT_DIR:root,CI_PROJECT_ID:project,CI_JOB_ID:current,
    CI_COMMIT_SHA:'c'.repeat(40)};
  const post={...context,root,env,now:Date.now(),phase:'post',jobId:current};
  const previousTmp=process.env.TMPDIR;
  try {
    files.prepare(post);
    const scratch=(await processRunner.run(process.execPath,['/system/dist/cli/main.js','cleanup','--scratch-path'],
      {cwd:root,env,signal:context.signal,timeout:30000})).trim();
    assert.equal(scratch,files.path(post));
    const stat=fs.lstatSync(scratch);
    const identity=[current,stat.dev,stat.ino].join('-');
    fs.writeFileSync(path.join(scratch,'work'),'disposable work',{mode:0o600});
    const lookalikeJob='919186';
    const lookalike=files.path({...post,jobId:lookalikeJob});
    fs.mkdirSync(lookalike,{mode:0o700});
    const foreignStat=fs.lstatSync(lookalike);
    assert.notEqual(foreignStat.ino,stat.ino);
    const marker='.system-job-owner.json';
    // A plausible owner record copied from another directory must not authorize deletion.
    const copied={...JSON.parse(fs.readFileSync(path.join(scratch,marker),'utf8')),job:lookalikeJob};
    const markerBytes=JSON.stringify(copied)+'\n';
    fs.writeFileSync(path.join(lookalike,marker),markerBytes,{mode:0o600});
    process.env.TMPDIR=scratch;
    assert.equal(os.tmpdir(),scratch);
    phase='post-removal';
    const result=await service.execute({...post,env:{...env,TMPDIR:scratch}},['containers','files'],true);
    assert(result.complete&&!result.dryRun);
    assert.equal(result.items.filter(item=>item.action==='removed').length,2);
    assert(result.items.some(item=>item.name===currentContainer&&item.scope==='containers'&&item.action==='removed'));
    assert(result.items.some(item=>item.id===identity&&item.scope==='files'&&item.action==='removed'));
    phase='post-ownership';
    assert.equal(fs.lstatSync(scratch,{throwIfNoEntry:false}),undefined);
    assert(result.items.some(item=>item.name==='job-'+lookalikeJob&&item.scope==='files'&&
      item.action==='retained'&&item.reason==='unverified-scratch-owner-or-mount'));
    assert.equal(fs.lstatSync(lookalike).ino,foreignStat.ino);
    assert.equal(fs.readFileSync(path.join(lookalike,marker),'utf8'),markerBytes);
    phase='post-space';
    const storage={scratchRemoved:true,unverifiedScratchRetained:true};
    for(const [role,key] of [['volume','volumeAvailableBytes'],['snapshot','snapshotAvailableBytes']]){
      const before=result.availableBefore?.[key],after=result.availableAfter?.[key];
      const change=result.observedFreeBytesChange?.[key];
      assert(Number.isSafeInteger(before)&&before>=0&&Number.isSafeInteger(after)&&after>=0&&Number.isSafeInteger(change));
      assert.equal(change,after-before);
      storage[role]={before,after,change};
    }
    return storage;
  } finally {
    if(previousTmp===undefined)delete process.env.TMPDIR;
    else process.env.TMPDIR=previousTmp;
    fs.rmSync(root,{recursive:true,force:true});
  }
}

async function run(context,processRunner,docker,runId,daemonId){
  const authority=cleanupAuthority(context.env);
  const jobState=async(_context,id)=>id===active?'active':terminal.has(id)?'terminal':'unknown';
  const terminal=new Set([failed,canceled]);
  const labels=(job,kind,extra={})=>encodeLabels({[jobLabel]:job,[projectLabel]:project,
    [kindLabel]:kind,[authorityLabel]:authority,[owns]:runId,...extra});
  const runner=(creator,suffix)=>{
    const name='runner-'+createHash('sha256').update(runId+suffix).digest('hex').slice(0,32)+
      '-cache-3c3f060a0374fc8bc39395164f415a70';
    const volumeLabels=Object.fromEntries(Object.entries({type:'cache',managed:'true','project.id':project,
      destination:'/cache',reusable:'true',protected:'false','job.id':creator,'runner.system_id':'s_fixture1234',
      'job.url':ciServer+'/fixture/project/-/jobs/'+creator}).map(([key,value])=>[runnerPrefix+key,value]));
    return {name,labels:encodeLabels({...volumeLabels,[owns]:runId})};
  };
  const lease=new CleanupLease(processRunner,jobState);
  const dockerBackend=new DockerCleanupBackend(processRunner,async generation=>generation.managerId==='s_fixture1234');
  const buildBackend=new BuildCleanupBackend(processRunner);
  const files=new CleanupFiles();
  const scopes=['containers','build-cache','runner-cache','networks','volumes','images'];
  const service=new CleanupService({backends:Object.fromEntries(cleanupScopes.map(scope=>[
    scope,scope==='build-cache'?buildBackend:scope==='files'?files:dockerBackend])),
  acquire:input=>lease.acquire(input),currentJob:async input=>input.jobId===current,jobState,
  usage:input=>measureDockerStorage(input,processRunner)});
  const execute=(apply=false,selected=scopes)=>service.execute({...context,now:Date.now()},selected,apply);
  const names=async()=>{
    const result={};
    for(const [kind,args] of [
      ['containers',['container','ls','-aq','--no-trunc']],
      ['images',['image','ls','--all','--quiet','--no-trunc']],
      ['volumes',['volume','ls','-q']],
      ['networks',['network','ls','-q','--no-trunc']],
    ])result[kind]=[...new Set((await docker(args)).split(/\s+/).filter(Boolean))].sort();
    return result;
  };
  const build=async(job)=>{
    phase='build';
    const directory=fs.mkdtempSync('/tmp/cleanup-native-build-');
    const tag='system-candidate:ci-'+project+'-'+job;
    try {
      fs.writeFileSync(path.join(directory,'Dockerfile'),'FROM scratch\nCOPY proof.txt /proof.txt\n');
      fs.writeFileSync(path.join(directory,'proof.txt'),'cleanup-fixture-'+runId+'-'+job+'\n');
      await buildWithJobCache(processRunner,['build','--network=none','--provenance=false','--sbom=false',
        ...labels(job,'candidate-image'),'-t',tag,directory],{cwd:context.root,
        env:{...context.env,GITLAB_CI:'true',CI_PROJECT_ID:project,CI_JOB_ID:job,
          SYSTEM_CI_BUILDKIT_MAX_GIB:'1',SYSTEM_CI_BUILDKIT_FREE_GIB:'0',SYSTEM_CI_BUILDKIT_MAX_HOURS:'1'},
        signal:context.signal,timeout:45000});
      const id=await docker(['image','inspect','--format','{{.Id}}',tag]);
      assert(/^sha256:[a-f0-9]{64}$/.test(id));
      return tag;
    } finally {fs.rmSync(directory,{recursive:true,force:true});}
  };
  const retainedContainers=[],retainedVolumes=[];
  const container=async(name,dockerLabels,start=false)=>{
    const id=await docker([...(start?['run','-d']:['container','create']),
      '--pull','never','--name',name,'--network','none','--memory','64m','--cpus','0.25',
      ...dockerLabels,'--entrypoint','/bin/busybox',nodeImage,'sleep','240']);
    assert(/^[a-f0-9]{64}$/.test(id));return id;
  };
  const volume=async(name,dockerLabels)=>{
    assert.equal(await docker(['volume','create','--name',name,...dockerLabels]),name);return name;
  };
  const volumeUsage=async name=>{
    await docker(['run','--rm','--pull','never','--network','none','--memory','64m','--cpus','0.25',
      '--mount','type=volume,src='+name+',dst=/fixture,volume-nocopy','--entrypoint','node',nodeImage,
      '-e',"require('fs').writeFileSync('/fixture/proof',require('crypto').randomBytes(16*1024*1024),{flush:true})"]);
    const written=await docker(['run','--rm','--pull','never','--network','none','--read-only',
      '--mount','type=volume,src='+name+',dst=/fixture,readonly,volume-nocopy','--entrypoint','/bin/busybox',nodeImage,
      'stat','-c','%b %B','/fixture/proof']);
    const [blocks,bytes]=written.split(' ').map(Number);
    assert(blocks*bytes>=16*1024*1024,'fixture did not allocate Docker volume storage');
  };

  phase='lease';await verifyLease(processRunner,context,jobState,runId,daemonId,docker);
  phase='create-active-container';
  retainedContainers.push(await container('system-tests-'+project+'-'+active,labels(active,'isolated'),true));
  phase='create-lookalike';
  retainedContainers.push(await container('system-tests-'+project+'-'+failed,labels(failed,'isolated',{[authorityLabel]:'0'.repeat(64)})));
  phase='create-foreign-container';
  retainedContainers.push(await container('system-tests-'+otherProject+'-'+failed,labels(failed,'isolated',{[projectLabel]:otherProject})));
  phase='create-compose-container';
  retainedContainers.push(await container('system-tests-'+project+'-919183',labels('919183','isolated',{'com.docker.compose.project':'system'})));
  phase='create-recovery-volume';
  retainedVolumes.push(await volume('system-candidate-'+runId,labels(failed,'platform-daemon',{
    [runLabel]:runId,'org.system-bootstrapper.recovery':'retain'})));
  phase='create-active-runner-cache';
  const activeCache=runner(active,'active');retainedVolumes.push(await volume(activeCache.name,activeCache.labels));
  phase='create-legacy-runner-cache';
  const legacyCache='runner-fixture-project-'+project+'-concurrent-0-cache-'+'d'.repeat(32);
  retainedVolumes.push(await volume(legacyCache,encodeLabels({[owns]:runId})));
  const activeImage=await build(active);
  // Establish the daemon's shared capacity probe before taking the baseline.
  phase='capacity-baseline';
  const observedStorage=await measureDockerStorage(context,processRunner);
  assert(Number.isSafeInteger(observedStorage.volumeAvailableBytes)&&Number.isSafeInteger(observedStorage.snapshotAvailableBytes));
  phase='inventory-baseline';
  const rollingBaseline=await names();
  phase='protected-inventory';
  const initialDry=await execute();
  const retainedReasons=new Map(initialDry.items.map(item=>[item.name,item.reason]));
  phase='retain-active-container';
  assert.equal(retainedReasons.get('system-tests-'+project+'-'+active),'active-job');
  phase='retain-lookalike';
  assert.equal(retainedReasons.get('system-tests-'+project+'-'+failed),'docker-ownership-unverified');
  phase='retain-compose-container';
  assert.equal(retainedReasons.get('system-tests-'+project+'-919183'),'docker-protected-labels');
  phase='retain-recovery-volume';
  assert.equal(retainedReasons.get('system-candidate-'+runId),'docker-protected-labels');
  phase='retain-active-runner-cache';
  assert.equal(retainedReasons.get(activeCache.name),'active-job');
  phase='retain-legacy-runner-cache';
  assert.equal(retainedReasons.get('legacy-runner-cache'),'docker-runner-cache-legacy');
  phase='retain-active-build-cache';
  assert.equal(retainedReasons.get(builderName(authority,project,active)),'active-job');
  phase='exclude-foreign-container';
  assert(!retainedReasons.has('system-tests-'+otherProject+'-'+failed));

  phase='cli';
  const cli=await processRunner.run(process.execPath,['/system/dist/cli/main.js','cleanup','--scope','containers,volumes',
    '--project-id',project,'--retention-hours','0','--json','--dry-run'],{cwd:context.root,env:context.env,
    signal:context.signal,timeout:30000});
  phase='cli-result';
  const cliReport=JSON.parse(cli);
  assert(cliReport.dryRun&&cliReport.complete&&cliReport.projectId===project&&
    cliReport.items.some(item=>item.reason==='job-state-unverified')&&cliReport.items.every(item=>item.action==='retained'));
  phase='cli-side-effects';
  assert.deepEqual(await names(),rollingBaseline);

  const volumeAvailableBytesChange=[];
  for(const [index,job] of [failed,canceled,'919184'].entries()){
    terminal.add(job);
    const tag=await build(job);
    phase='create-abandoned-network';
    const shortRun=createHash('sha256').update(runId+job).digest('hex').slice(0,24);
    const candidate='system-candidate-'+shortRun;
    const ownerLabels=labels(job,'platform-daemon',{[runLabel]:shortRun});
    assert(/^[a-f0-9]{64}$/.test(await docker(['network','create','--internal',...ownerLabels,candidate])));
    phase='create-abandoned-volume';
    await volume(candidate,ownerLabels);
    phase='populate-abandoned-volume';
    await volumeUsage(candidate);
    phase='create-abandoned-container';
    assert(/^[a-f0-9]{64}$/.test(await docker(['container','create','--pull','never','--name',candidate,
      '--privileged','--network',candidate,'--mount','type=volume,src='+candidate+',dst=/var/lib/docker,volume-nocopy',
      ...ownerLabels,'--entrypoint','/bin/busybox',nodeImage,'true'])));
    phase='create-abandoned-runner-cache';
    const abandoned=runner(job,'old-'+index);await volume(abandoned.name,abandoned.labels);
    const expected=new Set(['containers','build-cache','runner-cache','networks','volumes','images']);
    phase='inventory-dry-run';
    const before=await execute();
    // A dry run observes dependencies before container removal. The apply report
    // has a second inventory after releasing candidate mounts and endpoints.
    assert(before.dryRun&&before.complete&&before.items.every(item=>item.action==='retained'||item.action==='would-remove'));
    phase='inventory-image';
    assert(before.items.some(item=>item.name===tag&&item.action==='would-remove'));
    phase='inventory-abandoned-container';
    assert(before.items.some(item=>item.name===candidate&&item.scope==='containers'&&item.action==='would-remove'));
    if(index===0){
      phase='inventory-retention';
      const recent=await service.execute({...context,now:Date.now(),retentionHours:1},scopes);
      assert(recent.items.some(item=>item.name===tag&&item.reason==='within-retention'));
    }
    phase='sweep-removal';
    const applied=await service.execute({...context,now:Date.now(),phase:'pre'},scopes,true);
    assert(applied.complete&&!applied.dryRun&&applied.items.filter(item=>item.action==='removed').length===expected.size);
    phase='sweep-scope';
    for(const item of applied.items.filter(item=>item.action==='removed'))assert(expected.delete(item.scope));
    assert.equal(expected.size,0);
    phase='sweep-space';
    const actual=applied.observedFreeBytesChange?.volumeAvailableBytes;
    assert(Number.isSafeInteger(actual));
    assert.equal(actual,applied.availableAfter.volumeAvailableBytes-applied.availableBefore.volumeAvailableBytes);
    volumeAvailableBytesChange.push(actual);
    phase='sweep-baseline';
    assert.deepEqual(await names(),rollingBaseline,'cleanup left unexpected Docker objects across repeated jobs');
    phase='sweep-running-container';
    assert.equal(await docker(['container','inspect','--format','{{.State.Running}}',retainedContainers[0]]),'true');
    phase='sweep-running-builder';
    assert.equal(await docker(['container','inspect','--format','{{.State.Running}}',builderName(authority,project,active)]),'true');
    phase='sweep-followup';
    const followup=await execute();
    assert(followup.items.every(item=>item.action==='retained'));
  }

  phase='post-create';
  const currentContainer='system-tests-'+project+'-'+current;
  await container(currentContainer,labels(current,'isolated'));
  const postScratchStorage=await postCleanup(service,files,processRunner,context,currentContainer);
  phase='post-baseline';
  assert.deepEqual(await names(),rollingBaseline);

  phase='capacity';
  const capacity=await checkCapacity({...context,env:{...context.env,SYSTEM_CI_MIN_MEMORY_GIB:'1',
    SYSTEM_CI_MIN_WORKSPACE_GIB:'1',SYSTEM_CI_MIN_DOCKER_GIB:'1'}},'build',processRunner);
  assert(capacity.ready&&[capacity.memory,capacity.workspace,capacity.dockerVolumes,capacity.dockerSnapshots,
    ...(capacity.daemonMemory?[capacity.daemonMemory]:[])]
    .every(item=>item.status==='ready'&&Number.isSafeInteger(item.availableBytes)&&item.availableBytes>0));
  const aboveAvailable=Math.ceil(capacity.dockerVolumes.availableBytes/(1024**3))+2;
  if(aboveAvailable<=1024){
    phase='capacity-refusal';
    const refusal=await checkCapacity({...context,env:{...context.env,SYSTEM_CI_MIN_MEMORY_GIB:'0',
      SYSTEM_CI_MIN_WORKSPACE_GIB:'0',SYSTEM_CI_MIN_DOCKER_GIB:String(aboveAvailable)}},'build',processRunner);
    assert.equal(refusal.ready,false);assert.equal(refusal.dockerVolumes.status,'insufficient');
  }

  // The fixtures protected during every sweep are ours. Retire the fake job
  // and remove only our identified sentinels before platform bootstrap.
  phase='retire-build-cache';terminal.add(active);
  const retiredJob=async(_context,id)=>terminal.has(id)?'terminal':'unknown';
  const retiredService=new CleanupService({backends:{'build-cache':buildBackend,images:dockerBackend},
    acquire:input=>lease.acquire(input),currentJob:async()=>false,jobState:retiredJob,usage:async()=>({})});
  const retired=await retiredService.execute({...context,now:Date.now()},['build-cache','images'],true);
  assert(retired.complete&&retired.items.some(item=>item.name===activeImage&&item.action==='removed'));
  assert.equal(await docker(['volume','ls','-q','--filter','name=^'+volumeName(builderName(authority,project,active))+'$']),'');
  phase='retire-containers';
  for(const id of retainedContainers){
    assert.equal(await docker(['container','inspect','--format','{{index .Config.Labels "'+owns+'"}}',id]),runId);
    await docker(['container','rm','--force',id]);
  }
  phase='retire-volumes';
  for(const name of retainedVolumes){
    assert.equal(await docker(['volume','inspect','--format','{{index .Labels "'+owns+'"}}',name]),runId);
    await docker(['volume','rm',name]);
  }
  return {format:'system-cleanup-native-v1',jobEvidence:'isolated-job-state-fixture',repeatedSweeps:3,
    protectedResourcesVerified:true,killedOwnerVerified:true,capacityVerified:true,cliVerified:true,postCleanupVerified:true,
    buildCacheVerified:true,volumeAvailableBytesChange,postScratchStorage};
}

async function main(){
  const [runId,daemonId,mode]=process.argv.slice(2);
  assert(mode===undefined||mode==='lease-owner','cleanup-fixture-mode-invalid');
  const processRunner=new ManagedChildProcess();
  const env={PATH:process.env.PATH,HOME:'/tmp',DOCKER_HOST:'unix:///var/run/docker.sock',SYSTEM_CLEANUP_GITLAB_URL:ciServer};
  const context={root:'/system',env,projectId:project,phase:'manual',retentionHours:0,now:Date.now(),signal:AbortSignal.timeout(timeout)};
  const docker=(args,options)=>command(processRunner,context,args,options);
  await validateDaemon(docker,runId,daemonId);
  if(mode==='lease-owner'){
    assert(process.send,'cleanup-fixture-parent-required');
    const release=await new CleanupLease(processRunner,async()=> 'unknown').acquire(context);
    process.send('acquired');
    try {await once(process,'disconnect',{signal:context.signal});}finally {await release();}
    return;
  }
  process.stdout.write(JSON.stringify(await run(context,processRunner,docker,runId,daemonId))+'\n');
}

if(require.main===module)main().catch(()=>{process.stderr.write('cleanup-native-proof-'+phase+'\n');process.exitCode=1;});

module.exports={postCleanup};
