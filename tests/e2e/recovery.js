'use strict';
// Backup-only integration adapter. Every path below belongs to an owned DinD
// daemon or a private temporary driver directory; Production is never an input.
const fs=require('fs');
const path=require('path');
const os=require('os');
const crypto=require('crypto');
const {isDeepStrictEqual}=require('node:util');
const {signature,configurationValues}=require('../shared/disposable-candidate');
const {stageCommandFailure,seedPairReason,seedPairFailureCodes,seedPairFailureReasons,
  selectedRestoreReason,selectedRestoreFailureCodes}=require('../shared/stage-diagnostics');
const BASE='/recovered-data/platform';
const storage=require('./local-storage');
const SEED=storage.SEED;
const LEAF='/ssl/live/recovery-fixture/fullchain.pem';
const KEY='/ssl/live/recovery-fixture/privkey.pem';
const PRIVATE_MARKER='/opt/system-bootstrapper/private-recovery-proof';
const WIZARD_ALIAS='alias.candidate.test';
const ALIAS_ROUTE='/canonical%20wizard/nested?one=1&two=a%2Fb&one=2';
const COORDINATED_ZIP='/tmp/recovery-coordinated.zip';
const deadlineFailures=['canceled-or-overall-timeout','candidate-overall-timeout','candidate-cleanup-timeout','readiness-timeout'];
// These are source-owned public lines; raw paths, credentials and upstream
// output are never attached to errors or copied into acceptance reports.
const HARVEST_FAILURE_CODES={
  'Cannot harvest: service/TLS/renewal source is missing.':'harvest-missing-source',
  'Cannot harvest an incomplete restore; finish Seed recovery first.':'harvest-incomplete-restore',
  'A Harvest/Seed operation is already active or was interrupted.':'harvest-operation-locked',
  'Certificate renewal is active or was interrupted; retry after resolving its lock.':'harvest-certificate-locked',
  'GitLab restart failed after Harvest.':'harvest-gitlab-restart-failed',
  'GitLab did not shut down cleanly; no Seed published.':'harvest-gitlab-unclean'
};
Object.assign(HARVEST_FAILURE_CODES,{
  'harvest-source-missing':'harvest-missing-source',
  'restore-incomplete':'harvest-incomplete-restore',
  'seed-operation-busy':'harvest-operation-locked',
  'storage-operation-busy':'harvest-operation-locked',
  'gitlab-restart-failed':'harvest-gitlab-restart-failed'
});
for(const phase of ['certificate-lock','gitlab-inspect','gitlab-quiesce','gitlab-services-down','gitlab-stop','gitlab-stopped-check','gitlab-clean-exit','stage-create','srv-copy','ssl-copy','certbot-copy','manifest-create','snapshot-publish']){
  HARVEST_FAILURE_CODES['Harvest phase failed: '+phase+'.']='harvest-phase-'+phase;
}
const SEED_RESTORE_FAILURE_CODES=Object.fromEntries([
  'unsafe-configuration-backup-entry','invalid-configuration-backup','configuration-restore-failed',
  'seed-copy-failed','seed-image-identity-mismatch','seed-helper-operation-failed'
].map(code=>['Seed operation failed: '+code+'.',code]));

function privateWizardDescriptor(value,spec) {
  if(value?.kind==='shared-candidate-registry-v2') {
    const other=Object.entries({...spec.images,...spec.supportImages,...spec.acmeImages}).filter(([role])=>role!=='wizard');
    if(!Number.isSafeInteger(value.projectId)||value.projectId<1||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(value.projectPath||'')||value.projectPath.split('/').some(part=>['.','..'].includes(part))||
      value.registryHost!=='registry.candidate.test:5050'||!/^sha256:[a-f0-9]{64}$/.test(value.imageDigest||'')||
      value.sourceCommit!==spec.sourceRevision||value.imageId!==spec.images?.wizard?.id||other.some(([,image])=>image.id===value.imageId)||
      value.imageRef!==value.registryHost+'/'+value.projectPath+'/successor-wizard@'+value.imageDigest||
      ['pipelineId','jobId','runnerId','marker','markerPath','sourceImageId'].some(key=>Object.hasOwn(value,key)))throw Error('private-wizard-recovery-descriptor-invalid');
    return value;
  }
  if(value?.kind==='source-primary-native-v1') {
    const archives=Object.values({...spec.images,...spec.supportImages,...spec.acmeImages});
    if(!['projectId','pipelineId','jobId','runnerId'].every(key=>Number.isSafeInteger(value[key])&&value[key]>0)||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(value.projectPath||'')||value.projectPath.split('/').some(part=>['.','..'].includes(part))||
      !/^registry\.candidate\.test(?::5050)?$/.test(value.registryHost||'')||!/^sha256:[a-f0-9]{64}$/.test(value.imageDigest||'')||
      !/^sha256:[a-f0-9]{64}$/.test(value.imageId||'')||!/^[a-f0-9]{40}$/.test(value.sourceCommit||'')||
      value.imageRef!==value.registryHost+'/'+value.projectPath+'@'+value.imageDigest||archives.some(image=>image.id===value.imageId)||
      ['marker','markerPath','sourceImageId'].some(key=>Object.hasOwn(value,key)))throw Error('private-wizard-recovery-descriptor-invalid');
    return value;
  }
  if(value?.kind!==undefined)throw Error('private-wizard-recovery-descriptor-invalid');
  if(!value||!Number.isInteger(value.projectId)||value.projectId<1||!/^[-a-z0-9_/]+\/wizard$/.test(value.projectPath||'')||
    !/^sha256:[a-f0-9]{64}$/.test(value.imageDigest||'')||!/^sha256:[a-f0-9]{64}$/.test(value.imageId||'')||
    value.sourceImageId!==spec.images?.wizard?.id||Object.values(spec.images||{}).some(image=>image.id===value.imageId)||
    value.imageRef!=='registry.candidate.test:5050/'+value.projectPath+'/recovery-wizard@'+value.imageDigest||
    !/^[a-f0-9]{24}$/.test(value.marker||'')||value.markerPath!==PRIVATE_MARKER||
    !Number.isInteger(value.pipelineId)||value.pipelineId<1||!Number.isInteger(value.jobId)||value.jobId<1)throw Error('private-wizard-recovery-descriptor-invalid');
  return value;
}
function hashFile(filename) {
  const descriptor=fs.openSync(filename,'r'),hash=crypto.createHash('sha256'),buffer=Buffer.allocUnsafe(1024*1024);
  try {let count;while((count=fs.readSync(descriptor,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,count));}
  finally {fs.closeSync(descriptor);}
  return hash.digest('hex');
}

function exporter(spec) {
  const item=spec.configurationExporter;
  if(!item || !path.isAbsolute(item.archive||'') || !/^[a-f0-9]{64}$/.test(item.sha256||'')) throw Error('configuration-exporter-required');
  const stat=fs.lstatSync(item.archive);
  if(!stat.isFile() || stat.isSymbolicLink() || stat.size>50000000 || hashFile(item.archive)!==item.sha256) throw Error('configuration-exporter-identity-mismatch');
  return item.archive;
}
function updateConfiguration(config, settings) {
  const preserve=new Set(['GITLAB_IMAGE','GITLAB_RUNNER_IMAGE','BOOTSTRAPPER_IMAGE','WIZARD_IMAGE','NGINX_IMAGE','GITLAB_SSH_BIND','GITLAB_REGISTRY_BIND']);
  const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
  for(const [name,value]of Object.entries(settings)) {
    const expression=new RegExp('^(?:export )?'+name+'=.*$','m');
    if(preserve.has(name)&&expression.test(config))continue;
    const assignment='export '+name+'='+quote(value);
    config=expression.test(config)?config.replace(expression,()=>assignment):config+'\n'+assignment+'\n';
  }
  return config;
}
async function node(candidate, action, input, options={}) {
  return candidate.inner(['exec','-i','system_bootstrapper_1','node','-e',
    "let text='';process.stdin.on('data',x=>text+=x);process.stdin.on('end',async()=>{try{const input=JSON.parse(text);const updateConfiguration=("+updateConfiguration.toString()+");await ("+action.toString()+")(input);}catch{process.exitCode=1;}});"],
  {...options,input:JSON.stringify(input)});
}
async function syncSession(candidate,connection,waitForReady=false,probe=tlsProbe) {
  const send=(route,options,settings)=>connection?probe(candidate,'sync.candidate.test',route,options,{...connection,...settings}):candidate.request(candidate.url+route,options);
  const request=(route,options,settings)=>waitForReady?readyResponse(candidate,()=>send(route,options,settings)):send(route,options,settings);
  const login=await request('/login',{method:'POST',headers:{Host:'sync.candidate.test','Content-Type':'application/json'},
    body:JSON.stringify({username:candidate.secrets.user,password:candidate.secrets.password})});
  if(login.status!==200) throw Error('recovery-sync-login-failed');
  const token=JSON.parse(login.body).accessToken;
  const headers={Host:'sync.candidate.test',Authorization:'Bearer '+token};
  return (route,options={},settings)=>request(route,{...options,headers},settings);
}
async function syncFetch(candidate,connection,{waitForReady=false}={}) {
  const request=await syncSession(candidate,connection,waitForReady);
  const main=await request('/config/main');
  if(main.status!==200) throw Error('recovery-fetch-failed');
  const projects=await request('/config/projects');
  if(projects.status!==200) throw Error('recovery-fetch-failed');
  const result={main:JSON.parse(main.body),projects:JSON.parse(projects.body)};
  if(candidate.spec?.guidedPreviewAcceptance===true&&!candidate.spec.restore){
    const preview=await request('/projects/wizard/preview-setup');
    if(preview.status!==200)throw Error('recovery-preview-intent-fetch-failed');
    result.previewSetup=require('../../apps/bootstrapper/dist/modules/project-lifecycle/previewSettings').settings(JSON.parse(preview.body).settings);
  }
  signature(result.main.data);
  if(!Array.isArray(result.projects)||!result.projects.some(project=>project.filename==='.wizard.env')) throw Error('recovery-project-export-missing');
  return result;
}
async function transferToController(candidate, source, destination) {
  await candidate.inner(['exec','-i','system_bootstrapper_1','sh','-c','umask 077; cat > "$1"','sh',destination],{inputFile:source});
}
async function fromController(candidate, source, target) {
  await candidate.inner(['exec','system_bootstrapper_1','cat',source],{outputFile:target});
  fs.chmodSync(target,0o600);
}
async function rootToken(candidate) {
  const result=await candidate.rails("require 'json'; u=User.find_by_username('root'); t=u.personal_access_tokens.create!(name:'disposable-backup-recovery',scopes:['api'],expires_at:Date.tomorrow); puts JSON.generate(token:t.token,root_id:u.id)");
  if(typeof result.token!=='string'||!Number.isInteger(result.root_id)) throw Error('recovery-test-credential-failed');
  return result;
}
async function revoke(candidate,token) {
  try {await candidate.api('/personal_access_tokens/self',token,'DELETE');}
  catch {await candidate.rails("User.find_by_username('root').personal_access_tokens.where(name:'disposable-backup-recovery',revoked:false).find_each(&:revoke!); puts '{}'");}
}
async function checkpoint(candidate,name,action,allowedReasons=[]){
  return candidate.stage(name,async()=>{
    try{return await action();}catch(error){
      if([...deadlineFailures,...allowedReasons].includes(error?.message))throw error;
      const failure=Error(name+'-failed');
      if(Number.isInteger(error?.exitCode)&&error.exitCode>=0&&error.exitCode<=255)failure.exitCode=error.exitCode;
      if(['ETIMEDOUT','ENOBUFS','ENOENT','EACCES'].includes(error?.systemCode))failure.systemCode=error.systemCode;
      throw failure;
    }
  });
}
async function seedPairCommand(operation,action){
  try{return await action();}catch(error){
    if(deadlineFailures.includes(error?.message))throw error;
    const codes=operation==='descriptor'?seedPairFailureCodes:undefined;
    throw stageCommandFailure(error,operation,seedPairReason,codes);
  }
}
function seedPairProof(operation,check){
  try{return check();}catch{throw Error(seedPairReason(operation,'proof-invalid'));}
}
async function registryTag(candidate,projectId,repositoryId,tag,token){
  if(!Number.isInteger(projectId)||projectId<1||!Number.isInteger(repositoryId)||repositoryId<1||!/^[a-f0-9]{40}$/.test(tag))throw Error('registry-tag-identity-invalid');
  // Tag details are project-scoped; only repository metadata has a global GET.
  return candidate.api('/projects/'+projectId+'/registry/repositories/'+repositoryId+'/tags/'+tag,token);
}
function reviewIdentity(review){
  return {id:review.id,iid:review.iid,projectId:review.project_id,title:review.title,description:review.description,
    state:review.state,sourceBranch:review.source_branch,targetBranch:review.target_branch,
    sourceProjectId:review.source_project_id,targetProjectId:review.target_project_id,authorId:review.author?.id,
    createdAt:review.created_at,sha:review.sha,mergeCommitSha:review.merge_commit_sha,mergedAt:review.merged_at};
}
function discussionIdentity(discussion){
  if(!Array.isArray(discussion.notes))throw Error('recovery-discussion-notes-required');
  return {id:discussion.id,individualNote:discussion.individual_note,notes:discussion.notes.map(note=>({
    id:note.id,body:note.body,authorId:note.author?.id,createdAt:note.created_at,updatedAt:note.updated_at,
    resolvable:note.resolvable,resolved:note.resolved
  })).sort((a,b)=>a.id-b.id)};
}
async function recordReview(original,projectId,targetBranch,head,issueIid,nonce,token){
  const step=(name,action)=>checkpoint(original,'recovery-identity-'+name,action);
  const branch='recovery-review-'+original.id.slice(0,8);
  const commit=await step('review-branch',()=>original.api('/projects/'+projectId+'/repository/commits',token,'POST',{
    branch,start_sha:head,commit_message:'Preserve recovery review proof [skip ci]',
    actions:[{action:'create',file_path:'recovery-proof.txt',content:nonce+'\n'}]
  }));
  const created=await step('merge-request',()=>original.api('/projects/'+projectId+'/merge_requests',token,'POST',{
    source_branch:branch,target_branch:targetBranch,title:'Draft: Backup-only recovery review',
    description:'Recovery proof for #'+issueIid+'\n\n'+nonce,remove_source_branch:false
  }));
  const route='/projects/'+projectId+'/merge_requests/'+created.iid;
  const discussion=await step('review-discussion',()=>original.api(route+'/discussions',token,'POST',{body:'Recovery discussion '+nonce}));
  await step('review-reply',()=>original.api(route+'/discussions/'+discussion.id+'/notes',token,'POST',{body:'Recovery reply '+nonce}));
  const expected=await step('review-metadata',async()=>{
    let review;
    await original.wait(async()=>{
      review=await original.api(route,token);
      return review.sha===commit.id;
    },60000);
    const thread=await original.api(route+'/discussions/'+discussion.id,token);
    const identity=reviewIdentity(review),notes=discussionIdentity(thread);
    if(!Number.isInteger(identity.id)||identity.id<1||!Number.isInteger(identity.iid)||identity.iid<1||identity.projectId!==projectId||
      identity.sourceProjectId!==projectId||identity.targetProjectId!==projectId||identity.sourceBranch!==branch||identity.targetBranch!==targetBranch||
      identity.state!=='opened'||!Number.isInteger(identity.authorId)||typeof identity.createdAt!=='string'||!/^[a-f0-9]{40}$/.test(identity.sha)||
      identity.mergeCommitSha!==null||identity.mergedAt!==null||notes.id!==discussion.id||notes.individualNote!==false||notes.notes.length!==2||
      notes.notes.some(note=>!Number.isInteger(note.id)||!Number.isInteger(note.authorId)||typeof note.createdAt!=='string'||typeof note.updatedAt!=='string')||
      !notes.notes.some(note=>note.body==='Recovery discussion '+nonce)||!notes.notes.some(note=>note.body==='Recovery reply '+nonce))throw Error('recovery-review-identity-invalid');
    return {review:identity,discussion:notes};
  });
  return expected;
}
async function recordIdentity(original){
  const step=(name,action)=>checkpoint(original,'recovery-identity-'+name,action);
  const auth=await step('credential',()=>rootToken(original));
  try{
    const projectId=original.evidence?.projectId;
    if(!Number.isInteger(projectId)||typeof original.id!=='string'||!/^[a-f0-9]{24}$/.test(original.id))throw Error('successful-original-project-required');
    const variableKey='RECOVERY_ENCRYPTED_PROOF_'+original.id.toUpperCase();
    const project=await step('project',()=>original.api('/projects/'+projectId,auth.token));
    const branch=await step('repository-head',()=>original.api('/projects/'+projectId+'/repository/branches/'+encodeURIComponent(project.default_branch),auth.token));
    const pipeline=await step('pipeline',()=>original.api('/projects/'+projectId+'/pipelines/'+original.evidence.pipelineId,auth.token));
    const nonce=crypto.randomBytes(24).toString('hex');
    const issue=await step('issue',()=>original.api('/projects/'+projectId+'/issues',auth.token,'POST',{title:'Backup-only recovery proof',description:nonce}));
    const mergeRequest=await recordReview(original,projectId,project.default_branch,branch.commit.id,issue.iid,nonce,auth.token);
    await step('encrypted-variable',()=>original.api('/projects/'+projectId+'/variables',auth.token,'POST',{key:variableKey,value:nonce,masked:true}));
    const user=await step('user',()=>original.api('/users',auth.token,'POST',{username:'recovery_'+original.id.slice(0,8),name:'Recovery fixture',email:'recovery-'+original.id+'@example.invalid',password:crypto.randomBytes(24).toString('hex'),skip_confirmation:true}));
    const repositories=await step('registry-repositories',()=>original.api('/projects/'+projectId+'/registry/repositories',auth.token));
    const repository=repositories.find(item=>item.path.endsWith('/probe'));
    if(!repository||pipeline.status!=='success')throw Error('original-registry-proof-required');
    const tag=await step('registry-tag',()=>registryTag(original,projectId,repository.id,pipeline.sha,auth.token));
    return {rootId:auth.root_id,projectId,path:project.path_with_namespace,branch:project.default_branch,head:branch.commit.id,
      issueIid:issue.iid,mergeRequest,nonce,variableKey,userId:user.id,userName:user.username,registryId:repository.id,registryDigest:tag.digest,imageCommit:pipeline.sha};
  }finally{await step('credential-revoked',()=>revoke(original,auth.token));}
}
async function runnerIdentity(candidate) {
  const base=candidate.spec.restore?.base||'/candidate-data/platform';
  const script='('+function(base){
    const fs=require('fs'),c=require('crypto'),fail=error=>process.stdout.write(JSON.stringify({error}));
    const read=(file,limit)=>{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw Error();return fs.readFileSync(file,'utf8');};
    let text;try{text=read(base+'/config.toml',65536);}catch{return fail('recovery-runner-config-unavailable');}
    const ids=[...text.matchAll(/^\s*id\s*=\s*(\d+)\s*$/gm)];
    if(ids.length!==1||!Number.isSafeInteger(Number(ids[0][1]))||Number(ids[0][1])<1)return fail('recovery-runner-id-invalid');
    const tokens=[...text.matchAll(/^\s*token\s*=\s*"([^"\r\n]*)"\s*$/gm)];
    if(tokens.length!==1||!/^glrt-[A-Za-z0-9_.-]+$/.test(tokens[0][1]))return fail('recovery-runner-credential-invalid');
    let manager;try{manager=read(base+'/.runner_system_id',256);}catch{return fail('recovery-runner-manager-invalid');}
    const canonical=manager.trim();
    if(!/^[rs]_[A-Za-z0-9]{1,128}$/.test(canonical)||![canonical,canonical+'\n',canonical+'\r\n'].includes(manager))return fail('recovery-runner-manager-invalid');
    const hash=value=>c.createHash('sha256').update(value).digest('hex');
    process.stdout.write(JSON.stringify({runnerId:Number(ids[0][1]),credential:hash(tokens[0][1]),manager:hash(canonical)}));
  }.toString()+')(process.argv[1]);';
  const raw=await candidate.inner(['exec','system_bootstrapper_1','node','-e',script,base+'/runners/runner/1/config']);
  let identity;try{identity=JSON.parse(raw);}catch{throw Error('recovery-runner-identity-required');}
  const errors=['recovery-runner-config-unavailable','recovery-runner-id-invalid','recovery-runner-credential-invalid','recovery-runner-manager-invalid'];
  if(identity?.error)throw Error(errors.includes(identity.error)?identity.error:'recovery-runner-identity-required');
  const inspected=await candidate.inner(['inspect','runner_docker_1']);
  let container;try{container=JSON.parse(inspected)[0];}catch{throw Error('recovery-runner-container-invalid');}
  if(!container?.State?.Running||!/^sha256:[a-f0-9]{64}$/.test(container.Image||''))throw Error('recovery-runner-container-invalid');
  const result={runnerId:identity?.runnerId,credential:identity?.credential,manager:identity?.manager,imageId:container.Image};
  assertRunnerIdentity(result,result);return result;
}
function assertRunnerIdentity(expected,actual,retainManager=false) {
  const valid=value=>Number.isSafeInteger(value?.runnerId)&&value.runnerId>0&&/^[a-f0-9]{64}$/.test(value.credential||'')&&
    /^[a-f0-9]{64}$/.test(value.manager||'')&&/^sha256:[a-f0-9]{64}$/.test(value.imageId||'');
  if(!valid(expected)||!valid(actual))throw Error('recovery-runner-identity-required');
  if(actual.runnerId!==expected.runnerId)throw Error('recovery-runner-id-changed');
  if(actual.credential!==expected.credential)throw Error('recovery-runner-credential-changed');
  if(actual.imageId!==expected.imageId)throw Error('recovery-runner-image-changed');
  if(retainManager&&actual.manager!==expected.manager)throw Error('recovery-runner-manager-changed');
}
async function capture(original,dependencies={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'system-recovery-'));
  fs.chmodSync(directory,0o700);
  const inputs={directory,configArchive:path.join(directory,'bootstrapper.zip'),seedArchive:path.join(directory,'seed.tgz'),base:BASE,seed:SEED};
  const connection=dependencies.acme?{certificate:require('./local-acme').ISSUANCE_CA}:{};
  try {
    await original.stage('recovery-record-service-identity',async()=>{
      inputs.expected=await recordIdentity(original);
      inputs.expected.runnerIdentity=await runnerIdentity(original);
      inputs.expected.registryPipelineId=original.evidence.pipelineId;
      if(original.spec.guidedPreviewAcceptance===true)inputs.expected.guidedBinding=await require('./guided-preview-platform').bindingProof(original);
    });
    if(original.spec.privateWizardRecovery)await original.stage('recovery-publish-uncached-private-wizard',async()=>{
      const publish=dependencies.publishWizard||require('./wizard-pin-fixture').publish;
      inputs.expected.privateWizard=privateWizardDescriptor(await publish(original),original.spec);
    });
    await original.stage('recovery-backup-wizard-configuration',async()=>{
      // Generate a real test certificate, then place its deploy/renewal state in
      // the declared persistent sources before Harvest. This is not ACME proof.
      const guided=original.spec.guidedPreviewAcceptance===true;
      if(guided&&(!dependencies.acme||!original.guidedAcmeIdentity))throw Error('guided-preview-issued-certificate-required');
      if(!guided)await original.inner(['exec','system_gitlab_1','/opt/gitlab/embedded/bin/openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','2',
        '-subj','/CN=wizard.candidate.test','-addext','subjectAltName=DNS:wizard.candidate.test,DNS:sync.candidate.test,DNS:'+WIZARD_ALIAS+','+require('./application-routing').certificateHosts.map(host=>'DNS:'+host).join(','),
        '-keyout','/tmp/.recovery-fixture-key','-out','/tmp/.recovery-fixture-cert']);
      const certificate=await original.inner(['exec',guided?'system_bootstrapper_1':'system_gitlab_1','cat',guided?LEAF:'/tmp/.recovery-fixture-cert']);
      const privateKey=await original.inner(['exec',guided?'system_bootstrapper_1':'system_gitlab_1','cat',guided?KEY:'/tmp/.recovery-fixture-key']);
      if(!guided)await original.inner(['exec','system_gitlab_1','rm','/tmp/.recovery-fixture-cert','/tmp/.recovery-fixture-key']);
      const settings={GITLAB_IMAGE:'candidate-gitlab:under-test',GITLAB_RUNNER_IMAGE:'candidate-runner:under-test',
        BOOTSTRAPPER_IMAGE:'system-candidate:under-test',WIZARD_IMAGE:'systembootstrapper/wizard',NGINX_IMAGE:'nginx:latest',
        GITLAB_SSH_BIND:'2222',GITLAB_REGISTRY_BIND:'5050',SYNC_DOMAIN_MODE:'2',WIZARD_DOMAIN_MODE:'2',
        WIZARD_ALIASES:WIZARD_ALIAS,NGINX_PROXY_IMAGE:'candidate-proxy:under-test',
        SYNC_SSL:LEAF,SYNC_SSL_KEY:KEY,WIZARD_SSL:LEAF,WIZARD_SSL_KEY:KEY,RECOVERY_RUNTIME_PROOF:'literal=one=two $HOME'};
      await node(original,function(input){
        const fs=require('fs'),path=require('path');
        const leaf=Buffer.from(input.certificate+'\n'),key=Buffer.from(input.privateKey+'\n');
        fs.mkdirSync('/ssl/live/recovery-fixture',{recursive:true,mode:0o700});
        fs.writeFileSync('/ssl/live/recovery-fixture/fullchain.pem',leaf,{mode:0o644});
        fs.writeFileSync('/ssl/live/recovery-fixture/privkey.pem',key,{mode:0o600});
        const state='/host-letsencrypt';
        if(!input.realAcme){
        for(const name of ['archive/recovery-fixture','live/recovery-fixture','accounts/fixture','renewal'])fs.mkdirSync(path.join(state,name),{recursive:true,mode:0o700});
        fs.writeFileSync(state+'/archive/recovery-fixture/fullchain1.pem',leaf);
        fs.writeFileSync(state+'/archive/recovery-fixture/privkey1.pem',key,{mode:0o600});
        fs.symlinkSync('../../archive/recovery-fixture/fullchain1.pem',state+'/live/recovery-fixture/fullchain.pem');
        fs.symlinkSync('../../archive/recovery-fixture/privkey1.pem',state+'/live/recovery-fixture/privkey.pem');
        fs.writeFileSync(state+'/accounts/fixture/account.json',JSON.stringify({testOnly:true,identity:input.identity}),{mode:0o600});
        fs.writeFileSync(state+'/renewal/recovery-fixture.conf','[renewalparams]\nauthenticator = webroot\nwebroot_path = /candidate-data/platform/ssl/acme-http01,\n[[webroot_map]]\nwizard.candidate.test = /candidate-data/platform/ssl/acme-http01\n');
        }
        let config=updateConfiguration(fs.readFileSync('/state/.docker.env','utf8'),input.settings);
        if(input.privateWizard){
          // Deliberately promote this scenario's actual CI-published artifact
          // before the real Wizard backup; restore must retain this exact pin.
          const assignment="export WIZARD_IMAGE='"+input.privateWizard+"'";
          const expression=/^(?:export )?WIZARD_IMAGE=.*$/m;
          config=expression.test(config)?config.replace(expression,()=>assignment):config+'\n'+assignment+'\n';
        }
        fs.writeFileSync('/state/.docker.env',config,{mode:0o600});
      },{settings,certificate,privateKey,identity:original.id,privateWizard:inputs.expected.privateWizard?.imageRef,realAcme:!!dependencies.acme});
      inputs.expected.wizardAliases=WIZARD_ALIAS;
      if(dependencies.acme)inputs.expected.acme=guided?original.guidedAcmeIdentity:await dependencies.acme.issue(original);
      else await original.inner(['exec','-w','/system','system_bootstrapper_1','node','/system/dist/modules/projects-routing/entry.js','routing','reload','/system','/templates']);
      await verifyAliasLifecycle(original,connection,'original');
      await require('./application-routing').setup(original,connection);
      inputs.expected.applicationAliases=true;
      inputs.expected.certificateHash=await node(original,function(){process.stdout.write(require('crypto').createHash('sha256').update(require('fs').readFileSync('/ssl/live/recovery-fixture/fullchain.pem')).digest('hex'));},{});
      if(!dependencies.acme)inputs.expected.accountIdentity=original.id;
      const fetched=await syncFetch(original,connection);
      await node(original,function(input){require('fs').writeFileSync('/tmp/recovery-fetch.json',JSON.stringify(input),{mode:0o600});},fetched);
      await transferToController(original,exporter(original.spec),'/tmp/export-configuration.cjs');
      // Preserve the authenticated Fetch and configuration-only ZIP checks.
      await original.inner(['exec','system_bootstrapper_1','node','/opt/system-bootstrapper/export-configuration.cjs','/tmp/recovery-fetch.json','/tmp/bootstrapper.zip']);
      // Exercise the actual authenticated Fetch -> Wizard ZIP, including the
      // observation metadata and saved image selections.
      await node(original,function(input){
        const assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
        require('/system/dist/modules/storage/configuration').validateBackup('/tmp/bootstrapper.zip');
        const read=name=>execFileSync('unzip',['-p','/tmp/bootstrapper.zip',name],{encoding:'utf8',maxBuffer:5000000});
        const metadata=JSON.parse(read('recovery.json')),backup=JSON.parse(read('bootstrapper.json'));
        assert.equal(input.observation?.format,'system-runtime-observation-v1');
        assert.equal(metadata.format,'system-configuration-recovery-v1');
        assert.equal(metadata.scope,'configuration-only');
        assert.deepEqual(backup.recovery,metadata);
        assert.deepEqual(metadata.observedRuntime,input.observation);
        assert.equal(metadata.savedImages.gitlab.reference,'candidate-gitlab:under-test');
        if(input.expectedSavedController!==undefined)assert.equal(metadata.savedImages.controller.reference,input.expectedSavedController);
        assert.equal(metadata.savedImages.wizard.reference,input.wizard);
        assert.equal(metadata.observedRuntime.images.controller.imageId,input.controller);
        assert.equal(metadata.seed.verified,false);
        assert.equal(metadata.seed.generation,null);
        assert.equal(metadata.seed.manifest,null);
        assert.equal(metadata.recoveryTools.extendedConfigurationZipRequired,true);
        assert.match(read('RECOVERY.md'),/matching completed Seed/);
      },{observation:fetched.main.recoveryObservation,controller:original.spec.images.candidate.id,
        ...(guided?{expectedSavedController:original.spec.images.candidate.id}:{}),
        wizard:inputs.expected.privateWizard?.imageRef||'systembootstrapper/wizard'});
    });
    await original.stage('storage-local-live-and-missing-backup',async()=>{
      await storage.verifyLocalLive(original,'/candidate-data/platform');
      await storage.refuseMissingTarget(original);
    });
    await storage.attach(original);
    await original.stage('storage-global-live-lease',()=>storage.refuseLockedLive(original));
    await original.inner(['exec','system_bootstrapper_1','sh','-ec','printf storage-seed-fixture > /srv/gitlab/config/.storage-acceptance-proof']);
    await original.stage('recovery-completed-cold-seed',()=>captureSeed(original,inputs,connection));
    return inputs;
  } catch(error) {fs.rmSync(directory,{recursive:true,force:true});throw error;}
}

async function captureSeed(original,inputs,connection={},dependencies={}) {
  const step=(name,action,allowedReasons)=>checkpoint(original,'recovery-seed-'+name,action,allowedReasons);
  await step('runner-stop',()=>original.inner(['exec','-w','/system','system_bootstrapper_1','node','/system/dist/modules/lifecycle/entry.js','runner-stop','/system']));
  const {request,operation}=await step('observer-disconnect',async()=>{
    const request=await syncSession(original,connection,false,dependencies.tlsProbe);
    const response=await request('/command/backup',{method:'POST'},{disconnectBackup:true});
    if(response.status!==202||response.disconnected!==true||!backupStatusIs(response.working,response.working?.id,'working'))throw Error();
    return {request,operation:response.working.id};
  });
  const route='/backup/'+operation;
  const status=await step('harvest',async()=>{
    let current;
    await original.wait(async()=>{
      const response=await request(route);
      try {
        if(response.status!==200)throw Error();
        current=JSON.parse(response.body);
        if(backupStatusIs(current,operation,'working'))return false;
        if(!backupStatusIs(current,operation,'ready')||current.phase!=='awaiting-download'||
          !Number.isFinite(Date.parse(current.helperCompletedAt))||!Number.isFinite(Date.parse(current.completedAt))||
          Date.parse(current.helperCompletedAt)<Date.parse(current.completedAt)||current.configuration?.status!=='ready'||
          !/^[a-f0-9]{64}$/.test(current.configuration.sha256||'')||current.seed?.status!=='completed')throw Error(HARVEST_FAILURE_CODES[current?.error]);
        return true;
      } catch(error) {
        const known=Object.values(HARVEST_FAILURE_CODES).includes(error?.message);
        throw Object.assign(Error(known?error.message:'recovery-seed-harvest-failed'),{noRetry:true});
      }
    },original.deadline-original.now());
    return current;
  },Object.values(HARVEST_FAILURE_CODES));
  const current=await step('manifest-current',async()=>{
    const current=await original.inner(['run','--rm','--network','none','--read-only',
      '--env','GITLAB_IMAGE=candidate-gitlab:under-test','--mount','type=bind,src='+SEED+',dst=/seed,readonly',
      '--entrypoint','node','system-candidate:under-test','/system/dist/modules/storage/manifestEntry.js','current','/seed']);
    if(!/^\/seed\/snapshots\/[A-Za-z0-9][A-Za-z0-9.-]*$/.test(current))throw Error('completed-snapshot-required');
    return current;
  });
  await step('pair',async()=>{
    const generation=current.slice('/seed/snapshots/'.length);
    const snapshots=await seedPairCommand('snapshot-inventory',()=>original.call(['exec',original.daemon,'ls','-1A',SEED+'/snapshots']));
    if(snapshots!==generation)throw Error(seedPairReason('snapshot-inventory','proof-invalid'));
    const manifestPath=SEED+'/snapshots/'+generation+'/manifest.json';
    const manifestChecksum=await seedPairCommand('manifest-identity',()=>original.call(['exec',original.daemon,'sha256sum',manifestPath]));
    if(!/^[a-f0-9]{64}$/.test(status.seed.manifestSha256||'')||
      manifestChecksum!==status.seed.manifestSha256+'  '+manifestPath||status.seed.generation!==generation||
      status.seed.manifest!=='snapshots/'+generation+'/manifest.json'||status.seed.location!==SEED+'/snapshots/'+generation)
      throw Error(seedPairReason('manifest-identity','proof-invalid'));
    const download=await seedPairCommand('download',()=>request(route+'/download',{},{backupOutput:COORDINATED_ZIP}));
    if(download?.status!==200||download.sha256!==status.configuration.sha256)throw Error(seedPairReason('download','proof-invalid'));
    const descriptor=await seedPairCommand('descriptor',()=>(dependencies.node||node)(original,function(input){
      let phase='journal-inventory';
      try{
        const assert=require('node:assert/strict'),fs=require('node:fs'),{execFileSync}=require('node:child_process');
        const {backupDirectory,readBackupStatus}=require('/system/dist/modules/storage/backupRecord');
        const state='/state';
        assert.deepEqual(fs.readdirSync(backupDirectory(state)),[input.status.id]);
        phase='status-projection';
        // Match the authenticated status API's canonical projection and JSON serialization.
        assert.deepEqual(JSON.parse(JSON.stringify(readBackupStatus(state,input.status.id))),input.status);
        phase='zip-validation';
        require('/system/dist/modules/storage/configuration').validateBackup(input.filename);
        phase='zip-metadata';
        const read=name=>execFileSync('unzip',['-p',input.filename,name],{encoding:'utf8',maxBuffer:5000000});
        const archive=JSON.parse(read('recovery.json')),backup=JSON.parse(read('bootstrapper.json'));
        phase='zip-association';
        assert.deepEqual(backup.recovery,archive);
        assert.equal(archive.seed.format,'system-backup-pair-v1');
        assert.equal(archive.seed.status,'matched-completed-seed');
        assert.equal(archive.seed.verified,true);
        assert.equal(archive.seed.operation,input.status.id);
        for(const key of ['generation','manifest','manifestSha256','completedAt','gitlabImage','gitlabImageId']){
          assert.equal(archive.seed[key],input.status.seed[key]);
        }
        phase='descriptor-read';
        process.stdout.write(JSON.stringify(require('/system/dist/modules/storage/backupPair').readBackupPair(state,input.status.id).pair));
      }catch{
        process.stderr.write('Seed pair fixture failure '+phase+'\n');
        process.exitCode=1;
      }
    },{status,filename:COORDINATED_ZIP},{failureCodes:seedPairFailureCodes}));
    inputs.pairDescriptor=seedPairProof('descriptor',()=>{
      if(typeof descriptor!=='string'||Buffer.byteLength(descriptor)>16384)throw Error();
      const {parseBackupPair,seedIdentity}=require('../../apps/bootstrapper/dist/modules/storage/backupPair');
      const pair=parseBackupPair(JSON.parse(descriptor));
      if(pair.operation!==operation||pair.startedAt!==status.startedAt||pair.completedAt!==status.completedAt||
        pair.configuration.sha256!==status.configuration.sha256||!isDeepStrictEqual(pair.seed,seedIdentity(status.seed)))throw Error();
      return pair;
    });
    await seedPairCommand('archive-transfer',()=>fromController(original,COORDINATED_ZIP,inputs.configArchive));
    seedPairProof('archive-digest',()=>{
      if(hashFile(inputs.configArchive)!==inputs.pairDescriptor.configuration.sha256)throw Error();
    });
  },seedPairFailureReasons);
  await step('archive',async()=>{
    await original.inner(['run','--rm','--network','none','--read-only','--mount','type=bind,src='+SEED+',dst=/seed,readonly',
      '--entrypoint','tar','candidate-gitlab:under-test','--format=pax','--acls','--xattrs','--xattrs-include=*','--numeric-owner','-czf','-','-C','/seed','current',current.slice('/seed/'.length)],
      {outputFile:inputs.seedArchive,timeout:original.deadline-original.now()});
    fs.chmodSync(inputs.seedArchive,0o600);
    inputs.configHash=hashFile(inputs.configArchive);
    inputs.seedHash=hashFile(inputs.seedArchive);
  });
  original.evidence.backupObserverDisconnectVerified=true;
}

function backupStatusIs(status,id,state) {
  return typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)&&status?.id===id&&
    status.format==='system-coordinated-backup-v1'&&status.state===state;
}

async function selectedRestore(candidate,input) {
  if (!/^[a-f0-9]{24}$/.test(candidate.id) || !input.pairDescriptor || !/^[a-f0-9]{40}$/.test(input.expected?.head || '')) throw Error('selected-restore-rehearsal-input-invalid');
  const stage='/candidate-restore-check-'+candidate.id;
  const call=(...args)=>candidate.call(['exec',candidate.daemon,...args]);
  const command=async(operation,action,codes)=>{
    try{return await action();}catch(error){
      if(deadlineFailures.includes(error?.message))throw error;
      throw stageCommandFailure(error,operation,selectedRestoreReason,codes);
    }
  };
  await command('input-staging',async()=>{
    await call('mkdir','-m','700',stage);
    await call('mkdir','-m','700',stage+'/inputs',stage+'/scratch');
  });
  let primary;
  try {
    await command('input-staging',async()=>{
      await candidate.call(['exec','-i',candidate.daemon,'tee',stage+'/inputs/pair.json'],{input:JSON.stringify(input.pairDescriptor),maxBuffer:16384});
      await candidate.call(['exec','-i',candidate.daemon,'dd','of='+stage+'/inputs/backup.zip'],{inputFile:input.configArchive});
      await call('chmod','600',stage+'/inputs/pair.json',stage+'/inputs/backup.zip');
    });
    const output=await command('verify',()=>candidate.inner(['run','--rm','--network','none','--read-only','--tmpfs','/tmp',
      '--mount','type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
      '--mount','type=bind,src='+SEED+',dst=/chosen-seed,readonly',
      '--mount','type=bind,src='+stage+'/inputs,dst=/chosen-inputs,readonly',
      '--mount','type=bind,src='+stage+'/scratch,dst='+stage+'/scratch',
      '--entrypoint','node','system-candidate:under-test','/system/dist/cli/main.js','backup','verify-restore',
      '--descriptor','/chosen-inputs/pair.json','--configuration','/chosen-inputs/backup.zip','--seed','/chosen-seed','--work-dir',stage+'/scratch',
      '--project',input.expected.path,'--commit',input.expected.head,'--json'],
    {timeout:candidate.deadline-candidate.now(),failureCodes:selectedRestoreFailureCodes}),selectedRestoreFailureCodes);
    let result;
    try{result=JSON.parse(output);}catch{throw Error('selected-recovery-data-unverified');}
    if(result?.operation!==input.pairDescriptor.operation || result.configurationSha256!==input.configHash || result.manifestSha256!==input.pairDescriptor.seed.manifestSha256 ||
      result.ready!==true || result.data?.revisionVerified!==true || !(result.data.mergeRequests>0) || !(result.data.runners>0))throw Error('selected-recovery-data-unverified');
    if(result.gitlabImageId!==input.pairDescriptor.seed.gitlabImageId)throw Error('selected-recovery-image-mismatch');
    candidate.evidence={...candidate.evidence,selectedRestore:{
      configurationSha256:result.configurationSha256,manifestSha256:result.manifestSha256,
      gitlabImageId:result.gitlabImageId,ready:true,revisionVerified:true}};
  } catch(error) {
    primary=error;
    throw error;
  } finally {
    // The scoped candidate daemon owns both the copy and its workspace. Candidate teardown removes unsuccessful runs.
    try{
      await command('input-cleanup',()=>call('rm','-f',stage+'/inputs/backup.zip',stage+'/inputs/pair.json'));
    }catch(cleanup){
      if(!primary)throw cleanup;
      throw Object.assign(new AggregateError([primary,cleanup],primary.message,{cause:primary}),{
        exitCode:primary.exitCode,systemCode:primary.systemCode,noRetry:primary.noRetry,
        uncertain:primary.uncertain,fixtureCleanup:'unverified'
      });
    }
  }
}

async function bootstrapRestore(candidate,dependencies={}) {
  const input=candidate.spec.restore;
  if(input.base!==BASE || input.seed!==SEED || input.configHash!==hashFile(input.configArchive) || input.seedHash!==hashFile(input.seedArchive))throw Error('recovery-input-identity-mismatch');
  const privateWizard=input.expected?.privateWizard;
  if(!!candidate.spec.privateWizardRecovery!==!!privateWizard)throw Error('private-wizard-recovery-scenario-mismatch');
  if(privateWizard)privateWizardDescriptor(privateWizard,candidate.spec);
  const storageAdapter=dependencies.storage||storage;
  await storageAdapter.prepareLocal(candidate,BASE);
  await storageAdapter.attach(candidate);
  const directories=['configuration','wizard-public','templates','synctemplates','ssl','runners','gitlab/config','gitlab/logs','gitlab/data','host/letsencrypt'];
  await candidate.call(['exec',candidate.daemon,'mkdir','-p',SEED,...directories.map(name=>BASE+'/'+name)]);
  const mounts={configuration:'configuration',wizardPublic:'wizard-public',templates:'templates',synctemplates:'synctemplates',ssl:'ssl',gitlabConfig:'gitlab/config',gitlabLogs:'gitlab/logs',gitlabData:'gitlab/data'};
  for(const [name,directory]of Object.entries(mounts))await candidate.inner(['volume','create','--driver','local','--opt','type=none','--opt','o=bind','--opt','device='+BASE+'/'+directory,'system_'+name]);
  const args=['create','--name','system_bootstrapper_1','--restart','always','--env','PERSISTENCE_MODE=local','--env','PERSISTENT_MOUNT=/',
    '--env','SEED_DIR='+SEED,'--env','SEED_MOUNT='+storage.MOUNT,'--env','PERSISTENT_DIR='+BASE,'--env','SYSTEM_CONFIG_DIR=/state','--env','COMPOSE_COMPATIBILITY=1',
    '--env','GITLAB_IMAGE=candidate-gitlab:under-test','--env','GITLAB_RUNNER_IMAGE=candidate-runner:under-test',
    '--env',"GITLAB_OMNIBUS_CONFIG=puma['worker_processes'] = 2",
    '--env','GITLAB_RUNNER_HELPER_IMAGE=candidate-helper:under-test','--env','NGINX_IMAGE=nginx:latest','--env','WIZARD_IMAGE=systembootstrapper/wizard',
    ...(candidate.spec.guidedPreviewAcceptance===true?['--env','SYSTEM_WIZARD_ENVIRONMENT_IMAGE='+candidate.spec.images.candidate.id,
      '--env','SYSTEM_WIZARD_CANONICAL_CONTROLLER=system_bootstrapper_1',
      ...['gitlab','registry','wizard','sync','review','beta'].flatMap(host=>['--add-host',host+'.candidate.test:host-gateway'])]:[]),
    '--env','GITLAB_SSH_BIND=2222','--env','GITLAB_REGISTRY_BIND=5050','--volume','/var/run/docker.sock:/var/run/docker.sock',
    '--volume',BASE+'/runners:'+BASE+'/runners','--volume',BASE+'/host/letsencrypt:/host-letsencrypt',
    '--volume','system_configuration:/state','--volume','system_wizardPublic:/wizard-public','--volume','system_templates:/templates','--volume','system_synctemplates:/synctemplates','--volume','system_ssl:/ssl',
    '--volume','system_gitlabConfig:/srv/gitlab/config','--volume','system_gitlabLogs:/srv/gitlab/log','--volume','system_gitlabData:/srv/gitlab/data'];
  await candidate.inner([...args,'--entrypoint','/bin/sh','system-candidate:under-test','-c','sleep infinity']);
  await candidate.inner(['start','system_bootstrapper_1']);
  await transferToController(candidate,input.configArchive,'/system/bootstrapper.zip');
  await candidate.inner(['exec','-w','/system','system_bootstrapper_1','node','/system/dist/modules/configuration/entry.js','push','/system','/state','/system/bootstrapper.zip']);
  const wizardImage=await candidate.inner(['exec','system_bootstrapper_1','bash','-c','source /state/.docker.env; printf "%s" "${WIZARD_IMAGE:-systembootstrapper/wizard}"']);
  if(wizardImage!==(privateWizard?.imageRef||'systembootstrapper/wizard'))throw Error('wizard-pin-recovery-artifact-not-declared');
  if(privateWizard)for(const identity of [privateWizard.imageRef,privateWizard.imageId]){
    let present=false;try{await candidate.inner(['image','inspect',identity]);present=true;}catch{/* the new private layer must genuinely be absent */}
    if(present)throw Error('private-wizard-recovery-image-already-cached');
  }
  await candidate.inner(['run','--rm','-i','--read-only','--network','none','--mount','type=bind,src='+SEED+',dst=/seed',
    '--entrypoint','tar','candidate-gitlab:under-test','--acls','--xattrs','--xattrs-include=*','--same-owner','--same-permissions','--numeric-owner','-xzf','-','-C','/seed'],
    {inputFile:input.seedArchive,timeout:candidate.deadline-candidate.now()});
  if(!dependencies.storage)await candidate.stage('selected-pair-isolated-restore',()=>selectedRestore(candidate,input));
  if(!dependencies.storage)await candidate.stage('storage-global-live-lease',()=>storage.refuseLockedLive(candidate,'restore'));
  await storageAdapter.refuseInvalidRestore(candidate,BASE);
  // The initial import supplies only the refusal fixtures. Remove it so the
  // actual native restore must validate and import the unchanged Wizard ZIP.
  await node(candidate,function(){
    const fs=require('fs');
    fs.unlinkSync('/state/.docker.env');
    fs.rmSync('/state/.projects.env',{recursive:true});
    fs.mkdirSync('/state/.projects.env',{mode:0o700});
  },{});
  const hostBackup='/recovery-inputs/bootstrapper.zip';
  await candidate.call(['exec','-i',candidate.daemon,'sh','-ec',
    'umask 077; mkdir -m 700 /recovery-inputs; cat > '+hostBackup],{inputFile:input.configArchive});
  await candidate.stage('recovery-seed-native-restore',()=>candidate.inner(
    ['exec','--env','SYSTEM_SEED_CONFIGURATION_BACKUP='+hostBackup,'-w','/system','system_bootstrapper_1','node','/system/dist/modules/storage/entry.js','launch','restore'],
    {timeout:180000,failureCodes:SEED_RESTORE_FAILURE_CODES}));
  if(candidate.spec.guidedPreviewAcceptance===true)await require('./guided-preview-platform').restoreTrust(candidate);
  await storageAdapter.detach(candidate,{retainDevice:!!candidate.spec.publicUpgrade});
  candidate.externalSeedRestored=true;
  // Rebind retained renewal files through the same provider as host recovery.
  await candidate.inner(['run','--rm','--network','none','--memory','128m','--cpus','0.25','--entrypoint','node',
    '--volume',BASE+'/host/letsencrypt:/renewal-state','system-candidate:under-test',
    '/system/dist/modules/host-bootstrap/entry.js','rebind-renewal','--checkout','/system',
    '--directory','/renewal-state/renewal','--webroot',BASE+'/ssl/acme-http01']);
  await candidate.inner(['rm','--force','system_bootstrapper_1']);
  await candidate.inner([...args,'system-candidate:under-test']);
  await candidate.inner(['start','system_bootstrapper_1']);
  // The sleeper's writable layer was discarded; provide the same real backup
  // to the later authenticated Push/restart proof in the normal controller.
  await transferToController(candidate,input.configArchive,'/system/bootstrapper.zip');
}

async function routingProbe(candidate,host,route,options={},connection={}) {
  const timeoutMilliseconds=connection.timeoutMilliseconds??10000;
  if(!Number.isInteger(timeoutMilliseconds)||timeoutMilliseconds<1||timeoutMilliseconds>300000)throw Error('invalid-owned-routing-timeout');
  const networks=JSON.parse(await candidate.inner(['inspect','--format','{{json .NetworkSettings.Networks}}','system_bootstrapper_1']));
  const gateway=networks.bridge?.Gateway;
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(gateway))throw Error('missing-private-gateway');
  const raw=await node(candidate,async function(input){
    const transport=require(input.tls?'https':'http'),fs=require('fs');
    const directory='/state/.coordinated-backups';
    const operations=()=>fs.existsSync(directory)?fs.readdirSync(directory):[];
    if(input.disconnectBackup&&operations().length!==0)throw Error();
    const response=await new Promise((resolve,reject)=>{
      let disconnecting=false;
      const request=transport.request({hostname:input.host,port:input.port,path:input.route,
        lookup:(_host,options,done)=>options.all?done(null,[{address:input.gateway,family:4}]):done(null,input.gateway,4),
        ...(input.tls?{servername:input.host,ca:fs.readFileSync(input.certificate),rejectUnauthorized:true}:{}),
        ...(input.disconnectBackup?{agent:false}:{}),
        method:input.options.method||'GET',headers:input.options.headers||{},timeout:input.timeoutMilliseconds},response=>{
        if(input.disconnectBackup&&response.statusCode===202){
          // Leave the response body unread, then observe the durable operation
          // after the deliberately destroyed transport has closed.
          const socket=response.socket;
          if(socket.destroyed){reject(Error());return;}
          disconnecting=true;
          response.on('error',()=>{});
          socket.once('close',()=>{
            try {
              const ids=operations();
              if(ids.length!==1||!/^[a-f0-9]{32}$/.test(ids[0]))throw Error();
              const working=JSON.parse(fs.readFileSync(directory+'/'+ids[0]+'/status.json','utf8'));
              if(working.id!==ids[0])throw Error();
              resolve({status:202,disconnected:true,working});
            } catch(error){reject(error);}
          });
          request.destroy();
          return;
        }
        const serial=input.tls?response.socket.getPeerCertificate().serialNumber:undefined;
        const trace=(input.options.method||'GET')==='GET'&&/^\/api\/v4\/projects\/[1-9][0-9]*\/jobs\/[1-9][0-9]*\/trace$/.test(input.route);
        const saveBackup=input.backupOutput&&response.statusCode===200;
        const limit=saveBackup?50*1024*1024:524288;
        const chunks=[];let size=0;response.on('data',chunk=>{
          if(trace){chunks.splice(0,chunks.length,Buffer.from(Buffer.concat([...chunks,chunk]).subarray(-65536)));return;}
          size+=chunk.length;if(size>limit){request.destroy();reject(Error());}else chunks.push(chunk);
        });
        response.on('error',reject);
        response.on('end',()=>{
          const bytes=Buffer.concat(chunks);
          if(saveBackup){
            try {
              fs.writeFileSync(input.backupOutput,bytes,{mode:0o600,flag:'wx'});
              resolve({status:200,sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')});
            } catch(error){reject(error);}
          } else resolve({status:response.statusCode,headers:response.headers,body:bytes.toString('utf8'),serial});
        });
      });
      request.on('error',error=>{if(!disconnecting)reject(error);});
      request.on('timeout',()=>request.destroy(Error()));
      request.end(input.options.body);
    });
    process.stdout.write(JSON.stringify(response));
  },{host,gateway,route,options,tls:connection.tls!==false,certificate:connection.certificate||LEAF,port:connection.port||(connection.tls===false?80:443),timeoutMilliseconds,
    ...(connection.disconnectBackup?{disconnectBackup:true}:{}),...(connection.backupOutput?{backupOutput:connection.backupOutput}:{})},
  {timeout:timeoutMilliseconds+10000,...(connection.disconnectBackup||connection.backupOutput?{boundedTransport:true}:{})});
  return JSON.parse(raw);
}
async function tlsProbe(candidate,host,route,options={},connection={}) {
  return routingProbe(candidate,host,route,options,{...connection,tls:true});
}
async function httpProbe(candidate,host,route,options={},connection={}) {
  return routingProbe(candidate,host,route,options,{...connection,tls:false});
}
// Wizard is started before the Sync listener. Retry only proxy/transport
// startup failures; a reachable application's rejected credentials remain fatal.
async function readyResponse(candidate,request) {
  let response;
  await candidate.wait(async()=>{
    try {response=await request();}catch{return false;}
    return ![502,503,504].includes(response.status);
  },candidate.spec.readinessMilliseconds||600000);
  return response;
}
async function verifyAliasRouting(candidate,connection={},dependencies={}) {
  const probeTls=dependencies.tlsProbe||tlsProbe,probeHttp=dependencies.httpProbe||httpProbe,execute=dependencies.node||node;
  const challenge='/.well-known/acme-challenge/canonical-alias-check';
  const content='system-bootstrapper-canonical-alias-http01';
  await execute(candidate,function(input){
    const fs=require('fs'),path=require('path'),file='/ssl/acme-http01'+input.challenge;
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,input.content,{mode:0o644});
  },{challenge,content});
  try {
    for(const [probe,tls]of [[probeHttp,false],[probeTls,true]]){
      for(const route of ['/',ALIAS_ROUTE]){
        const response=await readyResponse(candidate,()=>probe(candidate,WIZARD_ALIAS,route,{},connection));
        if(response.status!==308||response.headers?.location!=='https://wizard.candidate.test'+route||
          (tls&&connection.serial&&response.serial!==connection.serial))throw Error('canonical-alias-redirect-failed');
      }
      const response=await readyResponse(candidate,()=>probe(candidate,WIZARD_ALIAS,challenge,{},connection));
      if(response.status!==200||response.body!==content||response.headers?.location!==undefined||
        (tls&&connection.serial&&response.serial!==connection.serial))throw Error('canonical-alias-challenge-failed');
      const missing=await readyResponse(candidate,()=>probe(candidate,WIZARD_ALIAS,challenge+'-missing',{},connection));
      if(missing.status!==404||missing.headers?.location!==undefined||
        (tls&&connection.serial&&missing.serial!==connection.serial))throw Error('canonical-alias-challenge-failed');
    }
  } finally {
    await execute(candidate,function(input){require('fs').rmSync('/ssl/acme-http01'+input.challenge,{force:true});},{challenge});
  }
}
async function verifyAliasLifecycle(candidate,connection,phase,dependencies={}) {
  if(!['original','restored'].includes(phase))throw Error('canonical-alias-phase-invalid');
  const verify=dependencies.verifyAliasRouting||verifyAliasRouting;
  const step=(name,action)=>checkpoint(candidate,'recovery-'+phase+'-alias-'+name,action,
    ['canonical-alias-redirect-failed','canonical-alias-challenge-failed']);
  await step('routing',()=>verify(candidate,connection));
  await step('reload',async()=>{
    await candidate.inner(['exec','-w','/system','system_bootstrapper_1','node','/system/dist/modules/projects-routing/entry.js','routing','reload','/system','/templates']);
    await verify(candidate,connection);
  });
  await step('restart',async()=>{
    await candidate.inner(['restart','system_web_1']);
    await verify(candidate,connection);
  });
}
async function verifyConfiguration(candidate,input,dependencies={}) {
  const probe=dependencies.tlsProbe||tlsProbe;
  const execute=dependencies.node||node;
  const realAcme=!!input.expected.acme;
  const connection=realAcme?{certificate:require('./local-acme').ISSUANCE_CA}:{};
  const step=(name,action)=>checkpoint(candidate,'recovery-restored-'+name,action);
  await step('wizard-tls',()=>candidate.wait(async()=>{
    const page=await probe(candidate,'wizard.candidate.test','/',{},connection);
    return page.status===200&&/<html/i.test(page.body);
  },candidate.spec.readinessMilliseconds||600000));
  const token=await step('sync-login',async()=>{
    const login=await readyResponse(candidate,()=>probe(candidate,'sync.candidate.test','/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:candidate.secrets.user,password:candidate.secrets.password})},connection));
    if(login.status!==200)throw Error();
    const token=JSON.parse(login.body).accessToken;
    if(typeof token!=='string'||!token)throw Error();
    return token;
  });
  const config=await step('configuration-fetch',async()=>{
    const response=await readyResponse(candidate,()=>probe(candidate,'sync.candidate.test','/config/main',{headers:{Authorization:'Bearer '+token}},connection));
    if(response.status!==200)throw Error();
    const config=JSON.parse(response.body).data;
    if(typeof config!=='string')throw Error();
    return config;
  });
  await step('config-signature',()=>signature(config));
  await step('seed-directory',()=>{if(configurationValues(config,['SEED_DIR']).SEED_DIR!==SEED)throw Error();});
  await step('runtime-extension',()=>{if(configurationValues(config,['RECOVERY_RUNTIME_PROOF']).RECOVERY_RUNTIME_PROOF!=='literal=one=two $HOME')throw Error();});
  if(input.expected.wizardAliases!==undefined)await step('alias-configuration',()=>{
    if(input.expected.wizardAliases!==WIZARD_ALIAS||configurationValues(config,['WIZARD_ALIASES']).WIZARD_ALIASES!==WIZARD_ALIAS)throw Error();
  });
  const proof=await step('certificate-state',async()=>{
    const proof=JSON.parse(await execute(candidate,function(input){
      const fs=require('fs'),crypto=require('crypto');
      process.stdout.write(JSON.stringify({certificate:crypto.createHash('sha256').update(fs.readFileSync('/ssl/live/recovery-fixture/fullchain.pem')).digest('hex'),
        account:input.realAcme?undefined:JSON.parse(fs.readFileSync('/host-letsencrypt/accounts/fixture/account.json','utf8')).identity,
        renewal:fs.readFileSync('/host-letsencrypt/renewal/recovery-fixture.conf','utf8'),
        oldLivePresent:fs.existsSync('/candidate-data/platform')}));
    },{realAcme}));
    if(proof.certificate!==input.expected.certificateHash||(!realAcme&&proof.account!==input.expected.accountIdentity)||proof.oldLivePresent)throw Error();
    return proof;
  });
  await step('renewal-path',()=>{
    if(typeof proof.renewal!=='string'||!proof.renewal.includes(BASE+'/ssl/acme-http01')||proof.renewal.includes('/candidate-data/platform'))throw Error();
  });
}
async function verifyRestore(candidate,input) {
  await candidate.stage(input.expected.acme?'recovery-acme-tls-and-config':'recovery-synthetic-tls-and-config',()=>verifyConfiguration(candidate,input));
  if(input.expected.wizardAliases!==undefined)await verifyAliasLifecycle(candidate,input.expected.acme?{certificate:require('./local-acme').ISSUANCE_CA}:{},'restored');
  if(input.expected.applicationAliases)await require('./application-routing').verify(candidate,input.expected.acme?{certificate:require('./local-acme').ISSUANCE_CA}:{});
  if(input.expected.privateWizard)await verifyPrivateWizard(candidate,input.expected.privateWizard);
  if(candidate.spec.guidedPreviewAcceptance===true)await candidate.stage('recovery-guided-source-binding',async()=>{
    const restored=await require('./guided-preview-platform').bindingProof(candidate);
    if(!input.expected.guidedBinding||JSON.stringify(restored)!==JSON.stringify(input.expected.guidedBinding))throw Error('restored-guided-source-binding-changed');
    candidate.guidedBindingRestored=true;
  });
  await candidate.stage('recovery-gitlab-data-identity',async()=>{
    await candidate.wait(async()=>{await candidate.inner(['exec','system_gitlab_1','curl','-fsS','--max-time','3','http://127.0.0.1/-/readiness']);return true;},candidate.spec.readinessMilliseconds||600000);
    await verifyServiceIdentity(candidate,input.expected);
  });
}
async function verifyServiceIdentity(candidate,expected,authentication){
  candidate.mergeRequestRecoveryVerified=false;
  const auth=authentication||await rootToken(candidate);
  if(typeof auth.token!=='string'||!auth.token||!Number.isInteger(auth.root_id))throw Error('recovery-test-credential-failed');
  try {
    if(typeof expected.variableKey!=='string'||!/^RECOVERY_ENCRYPTED_PROOF_[A-F0-9]{24}$/.test(expected.variableKey))throw Error('restored-service-identity-mismatch');
    const project=await candidate.api('/projects/'+expected.projectId,auth.token);
    const branch=await candidate.api('/projects/'+expected.projectId+'/repository/branches/'+encodeURIComponent(expected.branch),auth.token);
    const issue=await candidate.api('/projects/'+expected.projectId+'/issues/'+expected.issueIid,auth.token);
    const variable=await candidate.api('/projects/'+expected.projectId+'/variables/'+encodeURIComponent(expected.variableKey),auth.token);
    const user=await candidate.api('/users/'+expected.userId,auth.token);
    const tag=await checkpoint(candidate,'recovery-restored-registry-tag',()=>registryTag(candidate,expected.projectId,expected.registryId,expected.imageCommit,auth.token));
    if(auth.root_id!==expected.rootId || project.path_with_namespace!==expected.path || branch.commit.id!==expected.head || issue.description!==expected.nonce ||
      variable.value!==expected.nonce || user.username!==expected.userName || tag.digest!==expected.registryDigest)throw Error('restored-service-identity-mismatch');
    await checkpoint(candidate,'recovery-restored-merge-request',async()=>{
      const expectedReview=expected.mergeRequest;
      if(!expectedReview?.review||!expectedReview?.discussion)throw Error('recovery-review-proof-required');
      const route='/projects/'+expected.projectId+'/merge_requests/'+expectedReview.review.iid;
      const review=await candidate.api(route,auth.token);
      const discussion=await candidate.api(route+'/discussions/'+expectedReview.discussion.id,auth.token);
      const source=await candidate.api('/projects/'+expected.projectId+'/repository/branches/'+encodeURIComponent(expectedReview.review.sourceBranch),auth.token);
      if(JSON.stringify(reviewIdentity(review))!==JSON.stringify(expectedReview.review)||
        JSON.stringify(discussionIdentity(discussion))!==JSON.stringify(expectedReview.discussion)||source.commit.id!==expectedReview.review.sha)throw Error('restored-review-identity-mismatch');
    });
  } finally {if(!authentication)await revoke(candidate,auth.token);}
  candidate.mergeRequestRecoveryVerified=true;
}
async function verifyPrivateWizard(candidate,expected){
  await candidate.stage('recovery-private-wizard-image-and-credential-cleanup',async()=>{
    const identity=await candidate.inner(['inspect','--format','{{.Image}}','system_wizard_1']);
    const proof=['source-primary-native-v1','shared-candidate-registry-v2'].includes(expected.kind)?
      await candidate.inner(['inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}','system_wizard_1']):
      await candidate.inner(['exec','system_wizard_1','cat',PRIVATE_MARKER]);
    const cleanup=await candidate.rails("require 'json';p=Project.find("+expected.projectId+");raise unless p.full_path=="+JSON.stringify(expected.projectPath)+";puts JSON.generate(active:p.deploy_tokens.where(name:'system-bootstrapper-wizard-image-recovery',revoked:false).count)");
    if(identity!==expected.imageId||proof!==(['source-primary-native-v1','shared-candidate-registry-v2'].includes(expected.kind)?expected.sourceCommit:expected.marker)||cleanup.active!==0)throw Error('private-wizard-restoration-or-credential-cleanup-failed');
    candidate.privateWizardPinVerified=true;
  });
}
async function verifyRegistryBlob(candidate,input) {
  await candidate.stage('recovery-original-registry-blob-ci',async()=>{
    const phase=input.phase??'restored';
    if(!['restored','upgraded','rollback'].includes(phase))throw Error('restored-registry-job-not-successful');
    const baseline=candidate.restoredRunnerIdentity;
    const runnerImageId=input.runnerImageId===undefined?baseline?.imageId:input.runnerImageId;
    if(input.runnerImageId!==undefined&&(!/^sha256:[a-f0-9]{64}$/.test(runnerImageId)||
      ![candidate.spec.images?.runner?.id,candidate.spec.supportImages?.previousRunner?.id].includes(runnerImageId)))throw Error('recovery-runner-image-changed');
    const auth=await rootToken(candidate);
    try {
      const expected=input.expected;
      // A cold rollback restores the earlier CI file too. Distinct fixed phase
      // markers make each existing probe a real commit, including after rollback.
      const content=`# Recovery Registry proof: ${phase}\nstages: [verify]\nrestored-registry-blob:\n  stage: verify\n  image: {name: system-candidate:under-test, pull_policy: never}\n  tags: [docker]\n  script:\n    - printf '%s' "$CI_REGISTRY_PASSWORD" | docker login "$CI_REGISTRY" --username "$CI_REGISTRY_USER" --password-stdin\n    - docker pull "$CI_REGISTRY_IMAGE/probe:${expected.imageCommit}"\n    - docker run --rm --network none "$CI_REGISTRY_IMAGE/probe:${expected.imageCommit}" node -e "if(require('fs').readFileSync('/candidate-proof','utf8')!=='candidate-registry-ok')process.exit(1)"\n`;
      await candidate.api('/projects/'+expected.projectId+'/repository/files/.gitlab-ci.yml',auth.token,'PUT',{branch:expected.branch,content,commit_message:'Verify restored original registry blob'});
      const commit=await candidate.api('/projects/'+expected.projectId+'/repository/files/.gitlab-ci.yml?ref='+encodeURIComponent(expected.branch),auth.token);
      let pipeline;
      await candidate.wait(async()=>{const runs=await candidate.api('/projects/'+expected.projectId+'/pipelines',auth.token);pipeline=runs.find(run=>run.sha===commit.last_commit_id);return pipeline&&['success','failed','skipped','canceled'].includes(pipeline.status);},180000);
      const jobs=await candidate.api('/projects/'+expected.projectId+'/pipelines/'+pipeline.id+'/jobs',auth.token);
      if(!Number.isSafeInteger(pipeline.id)||pipeline.id<1||!Array.isArray(jobs))throw Error('restored-registry-job-not-successful');
      const diagnostics=require('../shared/job-diagnostics');
      const observed=jobs.filter(job=>Number.isSafeInteger(job.id)&&job.id>0&&job.name==='restored-registry-blob'&&
        ['success','failed','skipped','canceled'].includes(job.status)).map(job=>({id:job.id,name:job.name,status:job.status,
        ...(Number.isSafeInteger(job.runner?.id)&&job.runner.id>0?{runnerId:job.runner.id}:{}),
        ...(diagnostics.failureReason(job.failure_reason)?{failureReason:diagnostics.failureReason(job.failure_reason)}:{}),
        ...(Number.isFinite(job.duration)&&job.duration>=0?{duration:job.duration}:{}),
        ...(Number.isFinite(job.queued_duration)&&job.queued_duration>=0?{queuedSeconds:job.queued_duration}:{})}));
      for(const job of observed.filter(job=>job.status==='failed')){
        try{job.diagnostics=diagnostics.classify(await candidate.api('/projects/'+expected.projectId+'/jobs/'+job.id+'/trace',auth.token));}
        catch{job.diagnostics={codes:['trace-unavailable']};}
      }
      if(pipeline.status!=='success'){
        Object.assign(candidate.evidence,{failurePipelineId:pipeline.id,pipelineStatus:pipeline.status,jobs:observed});
        throw Error('restored-registry-ci-failed');
      }
      if(jobs.length!==1||observed.length!==1||jobs[0].status!=='success'||!jobs[0].runner?.id||(expected.runnerIdentity&&jobs[0].runner.id!==expected.runnerIdentity.runnerId))throw Error('restored-registry-job-not-successful');
      const current=await runnerIdentity(candidate);assertRunnerIdentity(baseline&&{...baseline,imageId:runnerImageId},current,true);
      const manager=jobs[0].runner_manager?.system_id;
      if(typeof manager!=='string'||!/^[rs]_[A-Za-z0-9]{1,128}$/.test(manager)||
        crypto.createHash('sha256').update(manager).digest('hex')!==current.manager)throw Error('recovery-runner-job-manager-mismatch');
      // The later registry jobs do not re-observe the restored TLS mode or renewal.
      const restoredTls=phase==='restored'
        ? {syntheticTlsVerified:!expected.acme,acmeRenewalVerified:false}
        : {syntheticTlsVerified:candidate.evidence.recovery?.syntheticTlsVerified,
          acmeRenewalVerified:candidate.evidence.recovery?.acmeRenewalVerified};
      candidate.evidence.recovery={originalProjectId:expected.projectId,originalRegistryPreserved:true,pipelineId:pipeline.id,jobId:jobs[0].id,
        ...restoredTls,privateWizardPinVerified:candidate.privateWizardPinVerified===true,
        mergeRequestRecoveryVerified:candidate.mergeRequestRecoveryVerified===true,guidedBindingRestored:candidate.guidedBindingRestored===true};
    } finally {await revoke(candidate,auth.token);}
  });
}
async function run(original,reportDirectory,dependencies={}) {
  let input,second,acme=dependencies.acme,originalRemoved=false;
  let primary,failed=false;
  try {
    if(original.spec.acmeRenewalAcceptance===true&&!acme){
      const LocalAcme=dependencies.LocalAcme||require('./local-acme').LocalAcme;
      acme=new LocalAcme(original,reportDirectory);await acme.start();
    }
    input=await (dependencies.capture || capture)(original,{acme});
    await original.stage('recovery-original-host-removed',async()=>{if(!original.cleanup())throw Error('original-host-cleanup-failed');originalRemoved=true;});
    const Candidate=dependencies.Candidate || require('../shared/disposable-candidate').Candidate;
    second=new Candidate({...original.spec,recoveryAcceptance:true,restore:input},{checkpoint:instance=>instance.report(reportDirectory(instance)),progress:original.progress});
    second.deadline=original.deadline;
    let canceled=false;
    Object.defineProperty(second,'canceled',{configurable:true,get:()=>canceled||original.canceled,set:value=>{canceled=value;}});
    // Expected credentials are test oracles, never recovery input. Bootstrap
    // installs only the actual exported ZIP and completed Seed into the new host.
    second.secrets={...original.secrets};
    second.report(reportDirectory(second));
    await second.start();
    await (dependencies.verifyRestore || verifyRestore)(second,input);
    if(!dependencies.Candidate)await second.stage('storage-detached-backup-normal-operation',async()=>{
      second.restoredRunnerIdentity=await runnerIdentity(second);
      assertRunnerIdentity(input.expected.runnerIdentity,second.restoredRunnerIdentity);
      await storage.verifyLocalLive(second,BASE);await storage.assertAbsent(second);
      await storage.refuseMissingTarget(second);
      await storage.verifyControlWithoutBackup(second);
      if(input.expected.wizardAliases!==undefined)await verifyAliasRouting(second,input.expected.acme?{certificate:require('./local-acme').ISSUANCE_CA}:{});
      if(input.expected.applicationAliases)await require('./application-routing').verify(second,input.expected.acme?{certificate:require('./local-acme').ISSUANCE_CA}:{});
    });
    await second.platform();
    await (dependencies.verifyRegistryBlob || verifyRegistryBlob)(second,input);
    if(acme)await acme.renew(second,input.expected.acme);
    if(original.spec.guidedPreviewAcceptance===true&&!dependencies.Candidate){
      // Private future-publication fixture input retains where lifecycle ran.
      // This is not the final restored acceptance receipt.
      second.guidedFixtureOrigin={runId:original.id,results:original.results.map(({name,status})=>({name,status})),
        guidedPreview:require('../../apps/bootstrapper/dist/modules/release/guidedPreviewEvidence').validateAuthority(original.evidence.guidedPreview,original.results,{
          ...original.spec,candidateImageId:original.spec.images.candidate.id,wizardImageId:original.spec.images.wizard.id})};
    }
    if(original.spec.gitlabUpgradeAcceptance===true){
      await require('./gitlab-upgrade').run(second);
      original.evidence.gitlabUpgrade=second.evidence.gitlabUpgrade;
    }
    if(!dependencies.Candidate)second.evidence.storage={localLiveVerified:second.localLiveVerified===true,externalSeedRestored:second.externalSeedRestored===true,
      backupDetached:second.backupDetached===true,missingBackupGuardVerified:second.missingBackupGuardVerified===true,
      globalLeaseVerified:second.globalLeaseVerified===true,invalidRestoreGuardVerified:second.invalidRestoreGuardVerified===true};
    original.evidence.recovery={runId:second.id,backupOnly:true,originalHostRemoved:true,syntheticTlsVerified:!acme,acmeRenewalVerified:second.acmeRenewalVerified===true,privateWizardPinVerified:second.privateWizardPinVerified===true,mergeRequestRecoveryVerified:second.mergeRequestRecoveryVerified===true,localLiveVerified:second.localLiveVerified===true,externalSeedRestored:second.externalSeedRestored===true,backupDetached:second.backupDetached===true,guidedBindingRestored:second.guidedBindingRestored===true,applicationAliasesVerified:second.applicationAliasesVerified===true};
  } catch(error) {
    failed=true;
    primary=error;
    throw error;
  } finally {
    const failures=[];
    const finish=(operation,reason,action)=>{
      try{action();return true;}catch(error){
        const failure=stageCommandFailure({
          exitCode:error?.exitCode,systemCode:error?.systemCode??error?.code,signal:error?.signal,
          noRetry:error?.noRetry,uncertain:error?.uncertain
        },operation,()=>reason);
        failures.push(Object.assign(failure,{operation}));
        return false;
      }
    };
    const remove=(operation,owner)=>finish(operation,'restored-host-cleanup-failed',()=>{
      if(!owner.cleanup())throw Error('restored-host-cleanup-failed');
    });
    let restoredRemoved=true;
    if(second){
      restoredRemoved=remove('restored-host-cleanup',second);
      finish('restored-host-report','restored-host-report-failed',()=>second.report(reportDirectory(second)));
    }
    if(acme){
      if(!originalRemoved)originalRemoved=remove('original-host-cleanup',original);
      if(originalRemoved&&restoredRemoved)remove('acme-authority-cleanup',acme);
    }
    if(input&&originalRemoved&&failures.length===0){
      finish('recovery-input-cleanup','recovery-input-cleanup-failed',()=>fs.rmSync(input.directory,{recursive:true,force:true}));
    }
    if(failures.length){
      if(!failed&&failures.length===1)throw failures[0];
      const cause=failed?primary:failures[0];
      const {exitCode,systemCode,noRetry,uncertain}=stageCommandFailure(cause,'recovery-cleanup',()=> 'restored-host-cleanup-failed');
      throw Object.assign(new AggregateError(failed?[primary,...failures]:failures,cause?.message,{cause}),{
        exitCode,systemCode,noRetry,uncertain
      });
    }
  }
}
module.exports={runnerIdentity,assertRunnerIdentity,capture,bootstrapRestore,verifyRestore,verifyServiceIdentity,verifyPrivateWizard,verifyRegistryBlob,run,exporter,tlsProbe,httpProbe,verifyAliasRouting,verifyAliasLifecycle,syncFetch,hashFile,updateConfiguration,privateWizardDescriptor,recordIdentity,registryTag,verifyConfiguration,readyResponse,captureSeed,HARVEST_FAILURE_CODES,SEED_RESTORE_FAILURE_CODES,BASE,SEED,WIZARD_ALIAS,ALIAS_ROUTE};
Object.assign(module.exports,{node,rootToken,revoke,selectedRestore});
