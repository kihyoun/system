#!/usr/bin/env node
'use strict';
const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const {execFileSync}=require('child_process');
const {validate}=require('../../apps/bootstrapper/dist/modules/source-preparation/wizardSource.service');
const root=path.resolve(__dirname,'../..');
const securityRelease=require('../../infrastructure/gitlab/security-release.json');
const trust=require('../../apps/bootstrapper/dist/modules/host-bootstrap/caVerification.service');
const {buildWithJobCache}=require('../../apps/bootstrapper/dist/modules/cleanup/buildCache');
const {cleanupAuthority}=require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const {ManagedChildProcess}=require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const {contextSourcePath,controllerDockerfile,requireCandidateFirewall,MissingFirewallFixture}=require('../../apps/bootstrapper/dist/modules/ci/contextSelection');
const {checkoutIdentity}=require('../../apps/bootstrapper/dist/modules/release/sourceIdentity');
const {productVersion}=require('../../apps/bootstrapper/dist/common/runtime/productVersion');
const {
  candidateBuildMetadata,buildMetadataLabelArguments,installWizardBuildInput,
  verifyCandidateBuildLabels,verifyWizardBuildOutput
}=require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');
const defaults={
  daemon:'docker:29.9.2-dind@sha256:9e79b879b177fbd72c34376a3dd3d91747da5db49e1f560f76aea59561471977',
  gitlab:securityRelease.toImage,
  previousGitlab:securityRelease.fromImage,
  runner:securityRelease.runner.toImage,
  previousRunner:securityRelease.runner.fromImage,
  previousHelper:securityRelease.runner.fromHelperImage,
  proxy:'jwilder/nginx-proxy@sha256:9f45a8096a1c78c8842500029e819984d3bdd77f60b6e459091bd80561301746',
  nginx:'nginx@sha256:332d0beea97cff8c0d5d27976c0778a4b00345b9d74c2feaaf8efde548314948',
  helper:securityRelease.runner.helperImage
};
function identifiers(env=process.env){
  if(!/^\d+$/.test(env.CI_PROJECT_ID||'')||!/^\d+$/.test(env.CI_JOB_ID||'')||!(/^[a-f0-9]{40}$/.test(env.CI_COMMIT_SHA||'')))throw Error('Valid CI source and job identifiers required.');
  const suffix=env.CI_PROJECT_ID+'-'+env.CI_JOB_ID;
  return {candidate:'system-platform-candidate:ci-'+suffix,wizard:'system-platform-wizard:ci-'+suffix,firewall:'system-platform-firewall:ci-'+suffix};
}
function ciIdentity(env=process.env){
  const identity={projectId:Number(env.CI_PROJECT_ID),pipelineId:Number(env.CI_PIPELINE_ID),candidateJobId:Number(env.CI_JOB_ID)};
  if(!Object.values(identity).every(value=>Number.isSafeInteger(value)&&value>0))throw Error('Exact positive CI project, pipeline and candidate job identities required.');
  return identity;
}
function wizardDockerfile(files) {
  const dockerfiles=files.filter(file=>/\/Dockerfile$/.test(file.path));
  if(dockerfiles.length!==1||files.filter(file=>file.path===dockerfiles[0].path+'.dockerignore').length!==1)
    throw Error('Complete managed Wizard Docker recipe required.');
  return dockerfiles[0].path;
}
function guidedSettings() {
  return require('../../apps/bootstrapper/dist/modules/project-lifecycle/previewSettings').settings({
    version:2,namespace:'root',wizard:{mode:'existing',project:'wizard'},
    review:{enabled:false,host:'',ssl:'',sslKey:''},
    beta:{enabled:true,host:'beta.candidate.test',ssl:'/ssl/live/recovery-fixture/fullchain.pem',sslKey:'/ssl/live/recovery-fixture/privkey.pem'}
  });
}

function privateWizardAcceptance(files,exists=filename=>fs.existsSync(path.join(root,filename)),layout) {
  const helpers=['src/modules/wizard-recovery/entry.ts','src/modules/wizard-recovery/wizardRecovery.service.ts','src/modules/wizard-recovery/registry.service.ts'].map(filename=>contextSourcePath(layout,filename));
  if(!helpers.some(filename=>files.includes(filename)))return false;
  if(!helpers.every(filename=>files.includes(filename))||!exists("tests/e2e/recovery.js")||!exists("tests/e2e/wizard-pin-fixture.js"))throw Error("Private Wizard startup requires the complete private-registry recovery contract.");
  return true;
}
function acmeAcceptance(files,exists=filename=>fs.existsSync(path.join(root,filename)),layout) {
  const adapter=['tests/e2e/local-acme.js','tests/e2e/prepare-acme-images.js','tests/e2e/acme-fixture/pebble.minica.pem'];
  const host=['src/modules/host-bootstrap/certificate.service.ts','src/modules/host-lifecycle/lifecycle.service.ts','tests/e2e/acme-host-runtime.js'].map(filename=>contextSourcePath(layout,filename));
  if(!adapter.some(exists))return false;
  if(!adapter.every(exists)||!host.every(filename=>files.includes(filename)))throw Error('ACME acceptance requires the complete pinned authority and fresh-source host contract.');
  return true;
}
function verifyPreparedTrust(tags,execute=execFileSync){
  for(const [role,reference,file] of [
    ['candidate',tags.candidate,'/etc/ssl/certs/ca-certificates.crt'],
    ['wizard',tags.wizard,'/etc/ssl/certs/ca-certificates.crt'],
    ['runner',defaults.runner,'/etc/ssl/certs/ca-certificates.crt'],
    ['helper',defaults.helper,'/etc/ssl/certs/ca-certificates.crt'],
    ['daemon',defaults.daemon,'/etc/ssl/certs/ca-certificates.crt'],
    ['gitlab',defaults.gitlab,'/opt/gitlab/embedded/ssl/certs/cacert.pem']
  ]){
    const bundle=execute('docker',['run','--rm','--network','none','--label','org.system-bootstrapper.test-job='+process.env.CI_JOB_ID,'--entrypoint','cat',reference,file],{encoding:'utf8'});
    if(trust.check(trust.certificates(bundle))<50)throw Error('Incomplete prepared '+role+' CA trust.');
  }
}
function verifyPreparedBuildMetadata(tags,controller,wizard,ownerLabels,execute=execFileSync){
  const capture=args=>execute('docker',args,{encoding:'utf8'});
  for(const [reference,metadata] of [[tags.candidate,controller],[tags.wizard,wizard]]){
    verifyCandidateBuildLabels(JSON.parse(capture(['image','inspect','--format','{{json .Config.Labels}}',reference])),metadata);
  }
  const read=(reference,file)=>capture(['run','--rm','--network','none','--memory','64m','--pids-limit','16',
    ...ownerLabels,'--entrypoint','cat',reference,file]);
  if(productVersion(read(tags.candidate,'/system/VERSION'))!==controller.version)throw Error('controller-build-version-mismatch');
  verifyWizardBuildOutput(JSON.parse(read(tags.wizard,'/usr/share/nginx/html/wizard-build.json')),wizard);
}
async function prepare(beginOperation){
  beginOperation('verify-candidate-context');
  if(process.arch!=='x64'||process.platform!=='linux')throw Error('Current pinned candidate images require Linux amd64.');
  const tags=identifiers();
  const identity=ciIdentity();
  const output=path.join(root,'.candidate-images');fs.mkdirSync(output,{recursive:true,mode:0o700});
  const manifest=path.join(root,'.candidate-context');
  if(fs.readFileSync(path.join(manifest,'revision'),'utf8').trim()!==process.env.CI_COMMIT_SHA)throw Error('Candidate context revision mismatch.');
  const archive=path.join(manifest,'context.tar');
  const checksum=fs.readFileSync(path.join(manifest,'sha256'),'utf8').trim();
  if(crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')!==checksum)throw Error('Candidate context checksum mismatch.');
  const trackedManifest=JSON.parse(fs.readFileSync(path.join(manifest,'manifest.json'),'utf8'));
  const source=checkoutIdentity(root,process.env.CI_COMMIT_SHA,
    (binary,args,options)=>execFileSync(binary,args,{...options,encoding:'utf8'}).trim());
  const {sourceLayout,sourceTree,wizardSourceTree}=source;
  const hasFirewall=requireCandidateFirewall(trackedManifest.files,sourceLayout);
  const snapshot=validate(JSON.parse(fs.readFileSync(path.join(root,'assets/wizard-source/snapshot.json'),'utf8')));
  if(!sourceLayout||snapshot.sourceLayout!==sourceLayout||snapshot.wizardSourceTree!==wizardSourceTree||
    snapshot.sourceRevision!==process.env.CI_COMMIT_SHA||trackedManifest.sourceLayout!==sourceLayout||
    trackedManifest.revision!==process.env.CI_COMMIT_SHA||trackedManifest.wizardSourceTree!==wizardSourceTree||
    trackedManifest.checksum!==checksum)throw Error('Exact candidate source tree required.');
  const versionFile=execFileSync('git',['show',source.sourceRevision+':VERSION'],{cwd:root,encoding:'utf8'});
  const controllerMetadata=candidateBuildMetadata(versionFile,source.sourceRevision,process.env);
  let prebuiltPackage;
  if (sourceLayout === 'system-monorepo-v2') {
    beginOperation('verify-prebuilt-cli-package');
    try { prebuiltPackage = require('./prebuilt-layout').packageInput(root, source, controllerMetadata.version, identity); }
    catch { throw Error('prebuilt-layout-package-unverified'); }
  }
  const wizardMetadata=candidateBuildMetadata(versionFile,snapshot.sourceRevision,process.env);
  beginOperation('prepare-shared-candidate-source');
  const sharedSourceBundle=require('./shared-source-bundle').prepare(root,output,source);
  beginOperation('verify-candidate-acceptance-inputs');
  const guidedPreviewSettings=guidedSettings();
  const recoveryAcceptance=trackedManifest.files.includes(contextSourcePath(sourceLayout,'src/modules/storage/manifest.ts'));
  const privateWizardRecovery=privateWizardAcceptance(trackedManifest.files,undefined,sourceLayout);
  const acmeRenewalAcceptance=acmeAcceptance(trackedManifest.files,undefined,sourceLayout);
  if(acmeRenewalAcceptance&&!recoveryAcceptance)throw Error('ACME acceptance requires marked Seed recovery.');
  if(privateWizardRecovery&&!recoveryAcceptance)throw Error('Private Wizard recovery requires marked Seed recovery.');
  if(recoveryAcceptance&&!fs.existsSync(path.join(__dirname,'recovery.js')))throw Error('Marked Seed requires the complete cold recovery adapter.');
  const run=(args,options={})=>execFileSync('docker',args,{stdio:'inherit',...options});
  const ownerLabels=[
    '--label','org.system-bootstrapper.test-job='+process.env.CI_JOB_ID,
    '--label','org.system-bootstrapper.test-project='+process.env.CI_PROJECT_ID,
    '--label','org.system-bootstrapper.test-kind=platform'
  ];
  if(process.env.GITLAB_CI==='true')ownerLabels.push('--label','org.system-bootstrapper.cleanup-authority='+cleanupAuthority(process.env));
  const buildProcess=new ManagedChildProcess();
  const build=(args,inputFile)=>buildWithJobCache(buildProcess,args,{
    cwd:root,env:process.env,timeout:null,inherit:true,inheritGroup:true,inputFile
  });
  beginOperation('build-controller');
  await build(['build','--provenance=false','--sbom=false',...ownerLabels,
    ...buildMetadataLabelArguments(controllerMetadata),
    '--label','org.system-bootstrapper.source-tree='+sourceTree,
    '-f',contextSourcePath(sourceLayout,controllerDockerfile),'-t',tags.candidate,'-'],archive);
  beginOperation('probe-public-upgrade-host');
  run(['run','--rm','--network','none','--memory','128m','--cpus','0.25',
    '--entrypoint','/usr/local/bin/node',tags.candidate,
    '/system/dist/modules/testing/publicUpgradeEntry.js','verify-host']);
  beginOperation('probe-log-rotation');
  require('../bootstrapper/log-rotation-docker').run({helperImage:tags.candidate});
  beginOperation('pull-image-nginx');
  run(['pull',defaults.nginx]);
  beginOperation('probe-nginx-http01');
  require('../persistence/http01-nginx-probe').run({helperImage:tags.candidate,nginxImage:defaults.nginx});
  if(hasFirewall){
    beginOperation('build-firewall-verifier');
    await build(['build','--provenance=false','--sbom=false','--target','firewall-verifier',...ownerLabels,
      '--label','org.system-bootstrapper.source-revision='+source.sourceRevision,
      '--label','org.system-bootstrapper.source-tree='+sourceTree,
      '-f',contextSourcePath(sourceLayout,controllerDockerfile),'-t',tags.firewall,'-'],archive);
  }
  beginOperation('build-wizard');
  const context=fs.mkdtempSync(path.join(output,'wizard-context-'));
  try{
    for(const file of snapshot.files){const name=path.join(context,file.path);fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,Buffer.from(file.content,'base64'),{mode:file.mode==='100755'?0o755:0o644});}
    const recipes=require('../../apps/bootstrapper/dist/modules/project-lifecycle/buildRecipe.service');
    const logo=fs.readFileSync(path.join(root,contextSourcePath(sourceLayout,'config/system/.docker.env.example')),'utf8').slice(0,1184);
    const recipe=recipes.forSource?recipes.forSource(logo,snapshot.sourceRevision):recipes.generate(logo);
    const buildFiles=recipe.files;
    const dockerfile=wizardDockerfile(buildFiles);
    for(const file of buildFiles){const filename=path.join(context,file.path);fs.mkdirSync(path.dirname(filename),{recursive:true});fs.writeFileSync(filename,file.content);}
    installWizardBuildInput(context,wizardMetadata);
    await build(['build','--provenance=false','--sbom=false',...ownerLabels,
      ...buildMetadataLabelArguments(wizardMetadata),
      '--label','org.system-bootstrapper.source-tree='+sourceTree,
      '--label','org.system-bootstrapper.source-revision='+process.env.CI_COMMIT_SHA,
      '-f',path.join(context,dockerfile),'-t',tags.wizard,context]);
  }finally{
    fs.rmSync(context,{recursive:true,force:true});
  }
  beginOperation('verify-build-metadata');
  verifyPreparedBuildMetadata(tags,controllerMetadata,wizardMetadata,ownerLabels);
  let configurationExporter;
  if(recoveryAcceptance){
    beginOperation('extract-wizard-configuration-exporter');
    const filename=path.join(output,'export-configuration.cjs');const descriptor=fs.openSync(filename,'wx',0o600);
    try{run(['run','--rm','--network','none','--entrypoint','cat',tags.wizard,'/opt/system-bootstrapper/test-tools/export-configuration.cjs'],{stdio:['ignore',descriptor,'inherit']});}finally{fs.closeSync(descriptor);}
    configurationExporter={archive:filename,sha256:crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex'),sourceRevision:snapshot.sourceRevision};
    beginOperation('probe-wizard-configuration-routing');
    require('../wizard/configuration-routing-export').run(filename);
    beginOperation('probe-native-restore');
    require('../persistence/native-restore-docker').run({helperImage:tags.candidate,configurationExporter});
  }
  // Operation suffixes come from the fixed role keys, never image references.
  for(const [role,image] of Object.entries(defaults)){
    beginOperation('pull-image-'+role);
    run(['pull',image]);
  }
  beginOperation('verify-image-trust');
  verifyPreparedTrust(tags);
  const images={};
  for(const [role,reference] of Object.entries({...Object.fromEntries(Object.entries(tags).filter(([role])=>role!=='firewall'||hasFirewall)),...Object.fromEntries(Object.entries(defaults).filter(([role])=>role!=='daemon'))})){
    beginOperation('export-image-'+role);
    const id=execFileSync('docker',['image','inspect','--format','{{.Id}}',reference],{encoding:'utf8'}).trim();
    if(!/^sha256:[a-f0-9]{64}$/.test(id))throw Error('Invalid inspected image identity.');
    const filename=path.join(output,role+'.tar');run(['image','save','--output',filename,reference]);images[role]={id,archive:filename};
    if(['candidate','wizard'].includes(role))images[role].configDigest=require('./public-upgrade').archiveConfigDigest(filename);
  }
  beginOperation('prepare-cleanup-images');
  const cleanupImages=require('./cleanup-native').prepare(output);
  beginOperation('prepare-public-upgrade-release');
  const publicUpgrade=await require('./public-upgrade').prepare(output);
  beginOperation('prepare-public-upgrade-source');
  publicUpgrade.source=require('./public-upgrade').prepareSource(output,publicUpgrade.metadata);
  let acmeImages;
  if(acmeRenewalAcceptance){
    beginOperation('prepare-acme-images');
    acmeImages=require('./prepare-acme-images').prepare(output);
    require('./local-acme').validate({acmeImages});
  }
  beginOperation('write-candidate-spec');
  const spec={sourceRevision:process.env.CI_COMMIT_SHA,sourceTree,wizardSourceRevision:snapshot.sourceRevision,
    sourceLayout,wizardSourceTree,sharedSourceBundle,prebuiltPackage,ciIdentity:identity,buildMetadata:{controller:controllerMetadata,wizard:wizardMetadata},
    guidedPreviewAcceptance:true,guidedPreviewSettings,configurationExporter,recoveryAcceptance,privateWizardRecovery,acmeRenewalAcceptance,acmeImages,daemonImage:defaults.daemon,images:Object.fromEntries(Object.entries(images).filter(([role])=>!['helper','previousGitlab','previousRunner','previousHelper','proxy','firewall'].includes(role))),
    ...(hasFirewall?{firewallVerifier:images.firewall}:{}),cleanupImages,publicUpgrade, supportImages:{...publicUpgrade.images,proxy:images.proxy,helper:images.helper,previousGitlab:images.previousGitlab,previousRunner:images.previousRunner,previousHelper:images.previousHelper},gitlabUpgradeAcceptance:true,representativeMigration:true,fullAcceptance:true,readinessMilliseconds:600000};
  fs.writeFileSync(path.join(output,'spec.json'),JSON.stringify(spec,null,2)+'\n',{mode:0o600});
  console.log('Prepared pinned full-platform candidate images for '+process.env.CI_COMMIT_SHA);
}
function preparationDiagnostic(error){
  if(error instanceof MissingFirewallFixture)return {
    code:'firewall-native-fixture-required',
    text:'Candidate image preparation failed: '+error.message+'; regenerate the candidate context.'
  };
  const known=new Set(['one-explicit-previous-public-upgrade-fixture-required','public-upgrade-repository-invalid',
    'cleanup-native-oci-image-handoff-required',
    'public-upgrade-download-redirect','public-upgrade-download-redirect-limit','previous-public-release-unavailable',
    'previous-public-metadata-too-large','previous-public-release-identity-invalid','previous-public-image-reference-invalid',
    'previous-public-manifest-verification-failed','previous-public-manifest-identity-mismatch','previous-public-image-identity-mismatch',
    'previous-public-build-metadata-mismatch',
    'public-upgrade-candidate-archive-config-invalid','public-upgrade-exact-source-required',
    'previous-public-source-identity-mismatch','public-upgrade-source-archive-failed','public-upgrade-source-cleanup-failed',
    'candidate-build-metadata-invalid','candidate-build-labels-mismatch','controller-build-version-mismatch','wizard-build-output-mismatch','prebuilt-layout-package-unverified']);
  const message=error?.message;
  const code=known.has(message)?message:'candidate-preparation-failed';
  return {code,text:'Candidate image preparation failed: '+code+'; see public build log.'};
}
function preparationFailure(error){
  return preparationDiagnostic(error).text;
}
function retainPreparationFailure(operation,code,env=process.env){
  if(env.GITLAB_CI!=='true'||env.SYSTEM_DISPOSABLE_CANDIDATE!=='I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION')return;
  let jobId;
  try{
    identifiers(env);
    const {projectId,pipelineId,candidateJobId}=ciIdentity(env);
    if(String(projectId)!==env.CI_PROJECT_ID||String(pipelineId)!==env.CI_PIPELINE_ID||String(candidateJobId)!==env.CI_JOB_ID)return;
    jobId=candidateJobId;
  }catch{
    return;
  }
  try{
    const results=path.join(root,'test-results'), report=path.join(results,'successor');
    // The managed parent creates this directory before invoking preparation.
    if(!fs.lstatSync(results).isDirectory()||!fs.lstatSync(report).isDirectory())throw Error('Invalid candidate report directory.');
    fs.writeFileSync(path.join(report,'image-preparation-'+jobId+'-failure.json'),
      JSON.stringify({operation,code})+'\n',{mode:0o600,flag:'wx'});
  }catch{
    console.error('Candidate image preparation failure report unavailable.');
  }
}
module.exports={defaults,identifiers,ciIdentity,wizardDockerfile,guidedSettings,privateWizardAcceptance,acmeAcceptance,verifyPreparedTrust,verifyPreparedBuildMetadata,preparationFailure};
if(require.main===module){
  let operation;
  prepare(next=>{
    operation=next;
    console.error('Candidate image preparation operation: '+operation);
  }).catch(error=>{
    const {code,text}=preparationDiagnostic(error);
    console.error(text+' Operation: '+operation+'.');
    process.exitCode=1;
    retainPreparationFailure(operation,code);
  });
}
