'use strict';
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const os=require('os');
const {Candidate,configuration,signature,configurationValues,recover,LABEL}=require('./disposable-candidate');
const fresh=require('../e2e/fresh-quickstart');
// Git's committed LF bytes are the signed contract; Windows checkout conversion
// must not lead this fixture to rewrite or relax the Cube validator.
let example=fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8');
try {signature(example);} catch {
  example=require('child_process').execFileSync('git',['-c','core.autocrlf=false','show','HEAD:system/.docker.env.example'],{cwd:path.join(__dirname,'../..'),encoding:'utf8'});
}
const installArtifact='Fresh Quickstart phase failed: install-artifact-verification';
const installStartup='Fresh Quickstart phase failed: install-start-platform';
const privateInstall='private-quickstart-install-operand';
const artifactFailure=Error('checkout-runtime-artifact-verification-failed',{cause:Error(privateInstall)});
const startupFailure=Error('command-failed:node');
for(const [error,command,line] of [
  [artifactFailure,undefined,installArtifact],
  [new AggregateError([artifactFailure,Error(privateInstall)],'cleanup failed',{cause:artifactFailure}),undefined,installArtifact],
  [new AggregateError([Error(privateInstall),artifactFailure],'cleanup failed',{cause:Error(privateInstall)}),undefined,
    'Fresh Quickstart phase failed: install'],
  [startupFailure,{name:'node',operation:'start-platform'},installStartup],
  [startupFailure,{name:'docker',operation:'start-platform'},'Fresh Quickstart phase failed: install'],
  [startupFailure,{name:'node',operation:privateInstall},'Fresh Quickstart phase failed: install'],
  [Error('checkout-runtime-artifact-verification-failed '+privateInstall),undefined,'Fresh Quickstart phase failed: install'],
  [undefined,undefined,'Fresh Quickstart phase failed: install'],
]) {
  const diagnostic='Fresh Quickstart phase failed: '+fresh.installFailurePhase(error,command);
  assert.equal(diagnostic,line);
  assert(Object.hasOwn(fresh.failureCodes,diagnostic));
  assert(!diagnostic.includes(privateInstall));
}
const hash='a'.repeat(64);
const freshRunId='c'.repeat(24);
const freshSpec={fullAcceptance:true,sourceLayout:'system-monorepo-v2'};
assert.equal(fresh.selected(freshSpec),true);
for(const override of [{restore:{}},{sourceLayout:'system-monorepo-v1'},{fullAcceptance:false}]) {
  assert.equal(fresh.selected({...freshSpec,...override}),false);
}
const freshProof={format:'system-quickstart-native-v1',runId:freshRunId,version:'2.1.0',
  sourceLayout:freshSpec.sourceLayout,sourceRevision:'a'.repeat(40),sourceTree:'b'.repeat(40),wizardSourceTree:'c'.repeat(40),
  pipelineId:17,candidateJobId:18,packageJobId:19,packageSha256:hash,
  controllerImageId:'sha256:'+hash,wizardImageId:'sha256:'+'b'.repeat(64),
  controllerManifestDigest:'sha256:'+'c'.repeat(64),wizardManifestDigest:'sha256:'+'d'.repeat(64),
  firstAccess:true,noBuild:true,isolatedRegistry:true,storageSelected:true,cleanupVerified:true};
assert.deepEqual(fresh.sanitize({...freshProof,testCredential:'must-not-appear'}),freshProof);
for(const override of [{firstAccess:false},{cleanupVerified:false},{packageJobId:freshProof.candidateJobId},
  {packageSha256:'missing'},{wizardManifestDigest:'latest'},{sourceLayout:'system-monorepo-v1'}]) {
  assert.equal(fresh.sanitize({...freshProof,...override}),undefined);
}
const prebuiltProof={freshSelectionVerified:true,checkoutHydrated:true,packageSha256:hash,
  sourceRevision:freshProof.sourceRevision,pipelineId:freshProof.pipelineId,packageJobId:freshProof.packageJobId};
const sanitizedLayout=prebuiltLayout=>recover({runId:freshRunId,resources:[],results:[],evidence:{prebuiltLayout}})
  .evidence?.prebuiltLayout;
for(const key of ['releasedLayoutRefused','releasedLayoutCompatible']) {
  const proof={...prebuiltProof,[key]:true};
  assert.deepEqual(sanitizedLayout({...proof,privateResponse:'discard'}),proof);
}
assert.equal(sanitizedLayout({...prebuiltProof,releasedLayoutRefused:true,releasedLayoutCompatible:true}),undefined);
assert.equal(sanitizedLayout({...prebuiltProof,releasedLayoutCompatible:true,packageJobId:0}),undefined);

const spec={daemonImage:'docker:29-dind@sha256:'+hash,example,images:Object.fromEntries(
  ['candidate','wizard','gitlab','runner','nginx'].map(name=>[name,{id:'sha256:'+hash,archive:path.resolve(name+'.tar')}]))};
const config=configuration(example,{root:'root-secret',user:'test-user',password:'sync-secret'});
signature(config); assert.equal(config.slice(0,1184),example.slice(0,1184));
const baselineImages={GITLAB_IMAGE:'candidate-gitlab:under-test',GITLAB_RUNNER_IMAGE:'candidate-runner:under-test'};
assert.deepEqual(configurationValues(config,Object.keys(baselineImages)),baselineImages,
  'saved candidate configuration must select the loaded baseline aliases instead of fresh-install public pins');
const sourcedImages=require('child_process').execFileSync('bash',['-s'],{
  input:config+'\nprintf "%s\\0%s\\0" "$GITLAB_IMAGE" "$GITLAB_RUNNER_IMAGE"\n',encoding:'utf8',
  env:{...process.env,GITLAB_IMAGE:'inherited-gitlab:other',GITLAB_RUNNER_IMAGE:'inherited-runner:other'}
}).split('\0').slice(0,-1);
assert.deepEqual(sourcedImages,Object.values(baselineImages),
  'the actual shell startup must source the same saved baseline aliases');
assert(config.split('\n').some(line=>line==='#    +------+ https://www.system-bootstrapper.com'));
assert.throws(()=>configuration(example.replace('https://www.system-bootstrapper.com','http://www.system-bootstrapper.com'),{}));
assert.throws(()=>new Candidate({...spec,daemonImage:'docker:latest'}));
assert.throws(()=>new Candidate({...spec,images:{}}));
for(const [options,budget]of [[{},1200000],[{acmeRenewalAcceptance:false},1200000],[{acmeRenewalAcceptance:true},1500000],
  [{guidedPreviewAcceptance:true},1200000],[{guidedPreviewAcceptance:true,acmeRenewalAcceptance:true},1500000],
  [{gitlabUpgradeAcceptance:true},3600000],[{gitlabUpgradeAcceptance:true,acmeRenewalAcceptance:true},3600000],
  [{gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:false},3600000],
  [{gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:'true'},3600000],
  [{gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:true},4500000],
  [{gitlabUpgradeAcceptance:true,acmeRenewalAcceptance:true,guidedPreviewAcceptance:true},4500000],
  [{publicUpgrade:{}},1200000],
  [{gitlabUpgradeAcceptance:true,publicUpgrade:{}},3600000],
  [{gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:true,publicUpgrade:null},4500000],
  [{gitlabUpgradeAcceptance:true,guidedPreviewAcceptance:true,publicUpgrade:{}},360*60000]]) {
  const bounded=new Candidate({...spec,...options},{now:()=>123});
  assert.equal(bounded.deadline,123+budget);
}
for(const quote of ['',"'",'"'])assert.deepEqual(configurationValues(`export SYNC_USER=${quote}fixture${quote}\nSYNC_PASS=${quote}password${quote}`,['SYNC_USER','SYNC_PASS']),{SYNC_USER:'fixture',SYNC_PASS:'password'});
const literalConfig="VALUE='literal=one=two $HOME'\nOTHER=\"escaped\\$HOME \\\"quote\\\" \\`tick\\`\"\nMULTILINE='first\nSYNC_USER=fake\nlast'\nSYNC_USER=actual\n";
const parsed=configurationValues(literalConfig,['VALUE','OTHER','MULTILINE','SYNC_USER']);
assert.equal(parsed.VALUE,'literal=one=two $HOME');assert.equal(parsed.SYNC_USER,'actual');
const native=require('child_process').execFileSync('bash',['-s'],{input:literalConfig+"printf '%s\\0' \"$VALUE\" \"$OTHER\" \"$MULTILINE\" \"$SYNC_USER\"\n",encoding:'utf8',timeout:2000}).split('\0').slice(0,-1);
assert.deepEqual(Object.values(parsed),native);
for(const text of ['VALUE=$(touch /should-not-run)','VALUE=$HOME','VALUE=$[1+2]','VALUE="$[1+2]"','VALUE=$','VALUE=`id`','VALUE="unterminated','VALUE=first\nVALUE=second','OTHER=missing'])assert.throws(()=>configurationValues(text,['VALUE']));

function fixture(overrides={}) {
  const commands=[]; const records=new Map(); let instance; let clock=0; let failRemoval=false; let offline=false;
  const run=(args,options)=>{
    commands.push({args,options});
    if(offline) throw new Error('secret-daemon-message');
    const [kind,verb]=args;
    if(['network','volume'].includes(kind) && verb==='create' || kind==='create') {
      const actualKind=kind==='create'?'container':kind;
      const name=actualKind==='container'?args[args.indexOf('--name')+1]:args.at(-1);
      const id=actualKind==='volume'?name: (actualKind==='network'?'b':'c').repeat(64);
      records.set(id,{kind:actualKind,Id:id,Name:actualKind==='container'?'/'+name:name,Labels:{[LABEL]:args[args.indexOf('--label')+1].slice(LABEL.length+1)}}); return id;
    }
    if(verb==='ls') return [...records.values()].filter(x=>x.kind===kind).map(x=>JSON.stringify(kind==='volume'?{Name:x.Name}:{ID:x.Id.slice(0,12),Name:x.Name,Names:x.Name.replace(/^\//,'')})).join('\n');
    if(verb==='inspect') return JSON.stringify([[...records.values()].find(x=>x.kind===kind && (x.Id===args[2] || x.Name===args[2] || x.Name==='/'+args[2]))]);
    if(verb==='rm') {if(failRemoval) throw new Error('remove failed'); records.delete(args.at(-1));return '';}
    if(kind==='inspect') return JSON.stringify({'80/tcp':[{HostIp:'127.0.0.1',HostPort:'49152'}]});
    if(kind==='exec' && args.includes('inspect') && args.includes('{{.Id}}')) return args.at(-1);
    return '';
  };
  instance=new Candidate({...spec,...overrides},{docker:run,now:()=>clock,sleep:async ms=>{clock+=ms;},request:async(url,options)=>{
    if(url.endsWith('/login')) {assert.equal(JSON.parse(options.body).password,instance.secrets.password);return {status:200,body:'{"accessToken":"private-token"}'};}
    if(url.endsWith('/config/main')) {assert.equal(options.headers.Authorization,'Bearer private-token');return {status:200,body:JSON.stringify({data:configuration(example,instance.secrets)})};}
    return {status:200,body:'<html>candidate</html>'};
  }});
  return {instance,commands,records,failRemoval:()=>{failRemoval=true;},offline:()=>{offline=true;}};
}

function freshDiagnosticFixture(source, stopAt, failure, cleanupFailure) {
  const images=Object.fromEntries(Object.entries(spec.images).map(([role,image],index)=>
    [role,{...image,id:'sha256:'+String(index+1).repeat(64),configDigest:'sha256:'+hash}]));
  const {instance}=fixture({...freshSpec,images,sourceRevision:freshProof.sourceRevision,
    sourceTree:freshProof.sourceTree,wizardSourceTree:freshProof.wizardSourceTree,
    ciIdentity:{projectId:1,pipelineId:freshProof.pipelineId,candidateJobId:freshProof.candidateJobId},
    publicUpgrade:{source,metadata:{source:{repository:'fixture'}}},
    prebuiltPackage:{archive:source.archive,receipt:{pipelineId:freshProof.pipelineId,packageJobId:freshProof.packageJobId,
      version:freshProof.version,sha256:freshProof.packageSha256}},buildMetadata:{wizard:{}},
  });
  const selected=instance.spec;
  const owned=fresh.paths(instance.id);
  instance.daemon='c'.repeat(64);
  instance.resources=[{kind:'container',id:instance.daemon,name:instance.name}];
  const imageIds=Object.values(images).map(image=>image.id);
  const rows=[images.candidate.id,images.wizard.id].map(Id=>({
    Id,Os:'linux',Architecture:'amd64',Config:{Labels:{
      'org.opencontainers.image.revision':selected.sourceRevision,
      'org.system-bootstrapper.source-revision':selected.sourceRevision,
      'org.system-bootstrapper.test-job':String(selected.ciIdentity.candidateJobId),
    }},
  }));
  const observed=[];
  let media=false, cleanupStarted=false, carrierArgs;
  const step=(phase,value='')=>{
    observed.push(phase);
    if(phase===stopAt)throw failure;
    return value;
  };
  instance.exec=args=>{
    if(args[0]==='inspect') {
      const row=JSON.stringify([{Id:instance.daemon,Name:'/'+instance.name,State:{Running:true},
        Config:{Labels:{[LABEL]:instance.id}}}]);
      if(instance.cleanupDeadline!==undefined) {
        cleanupStarted=true;
        if(cleanupFailure)throw cleanupFailure;
        return row;
      }
      return step('owner-validation',row);
    }
    if(args[3]==='docker') {
      const inner=args.slice(4);
      const [kind,verb]=inner;
      if(kind==='info')return step('setup-inputs',JSON.stringify([fresh.mirror]));
      if(verb==='ls')return kind==='image'&&!inner.includes('--digests')?imageIds.join('\n'):'';
      if(kind==='image'&&verb==='inspect')return inner.length===4?step('image-inspection',JSON.stringify(rows))
        :JSON.stringify([{Id:inner[2]}]);
      if(kind==='image'&&verb==='tag')return '';
      if(kind==='image'&&verb==='push')return step(inner.at(-1).includes('/controller:')?'controller-push':'wizard-push',
        'digest: sha256:'+hash+' size: 42');
      if(kind==='run') {
        if(inner.at(-2)==='prepare')return step('runtime-preparation');
        if(inner.includes('serve'))return step('registry-start');
        if(inner.includes('private-fresh-quickstart')){
          carrierArgs=args;
          return step('carrier-invocation',stopAt==='final-evidence'?'private-fresh-fixture-output':JSON.stringify({
            freshFirstAccess:true,version:freshProof.version,packageSha256:freshProof.packageSha256,
          }));
        }
        assert(cleanupStarted&&inner.includes('-e'));
        return '';
      }
      assert.deepEqual(inner,['system','df','--format','{{json .}}']);
      return step('pre-carrier-cache',JSON.stringify({Type:'Build Cache',TotalCount:0,Active:0,Size:'0B'}));
    }
    if(args[2]==='mkdir')return step('workspace-setup');
    if(args[3]==='tar')return step('source-extraction');
    if(args[2]==='wget') {
      observed.push('registry-readiness');
      return stopAt==='registry-readiness'?'not-ready':'{}';
    }
    if(args[2]==='mount') {
      step('media-mount');
      media=true;
      return '';
    }
    if(args[2]==='umount') {
      assert(media);
      media=false;
      return '';
    }
    if(args[2]==='cat')return media?'19 7 0:43 / '+owned.media+' rw - tmpfs tmpfs rw,size=2097152k':'';
    if(args[2]==='sh')return args[4].includes('printf verified')?'verified':args[4].includes('printf absent')?'absent':'';
    assert(args[1]==='-i'&&args[3]==='sh');
    if(args.at(-1).endsWith('/accepted-release.json'))return step('release-metadata');
    return '';
  };
  return {instance,observed,cleanupStarted:()=>cleanupStarted,carrierArgs:()=>carrierArgs};
}

(async()=>{
  const freshOwnership=fresh.paths(freshRunId);
  const freshBaseline={containers:[],networks:[],volumes:['foreign-volume'],images:[],imageReferences:[]};
  for(const effect of ['foreign-device','unsettled-removal','lost-reply','success']) {
    const removed=[];
    const mountLine='19 7 0:43 / '+freshOwnership.media+' rw - tmpfs tmpfs rw,size=2097152k';
    let media=true;
    const candidate={id:freshRunId,daemon:'private-daemon',spec,
      async call(args) {
        if(args[2]==='cat') return media?mountLine:'';
        if(args[2]==='umount') {
          assert.equal(args[3],freshOwnership.media);media=false;removed.push('umount');return '';
        }
        assert.equal(args[2],'sh');assert.equal(args[6],freshOwnership.fixture);
        if(args[4].includes('rmdir')) {removed.push('rmdir');return '';}
        return args[4].includes('printf verified')?'verified':'absent';
      },
      async inner(args) {
        if(args[0]==='volume'&&args[1]==='ls') return 'foreign-volume'+(removed.includes('system_configuration')?'':'\nsystem_configuration');
        if(args[0]==='volume'&&args[1]==='inspect') {
          assert.equal(args[2],'system_configuration');
          return JSON.stringify([{Name:args[2],Driver:'local',Labels:{'com.docker.compose.project':'system'},
            Options:{device:effect==='foreign-device'?'/foreign/configuration':freshOwnership.live+'/configuration'}}]);
        }
        if(args[0]==='volume'&&args[1]==='rm') {
          if(effect==='unsettled-removal') throw Error('removal-denied');
          removed.push(args[2]);
          if(effect==='lost-reply') throw Error('removal-reply-lost');
          return '';
        }
        if(args[0]==='run') {assert(args.includes('type=bind,src='+freshOwnership.fixture+',dst='+freshOwnership.fixture));return '';}
        assert.equal(args[1],'ls');return '';
      }};
    if(effect==='success'||effect==='lost-reply') {
      await fresh.cleanup(candidate,freshBaseline,freshOwnership,[],true);
      assert.deepEqual(removed,['system_configuration','umount','rmdir']);
    } else {
      await assert.rejects(fresh.cleanup(candidate,freshBaseline,freshOwnership,[],true));
      assert.deepEqual(removed,[]);
    }
  }
  const image='sha256:'+hash, pushed='sha256:'+'d'.repeat(64);
  const pushRepo='127.0.0.1:15678/'+freshOwnership.repository+'/controller';
  const createdTag=pushRepo+':candidate', createdDigest=pushRepo+'@'+pushed;
  const onlyBaseline={...freshBaseline,images:[image],imageReferences:['safe/original stable <none> '+image]};
  const references=new Set(['safe/original:stable']);
  const mutations=[], aliasJournal=[];
  const tagCandidate={id:freshRunId,daemon:'private-daemon',spec,
    async call(args) {
      if(args[2]==='cat') return '';
      assert.equal(args[2],'sh');
      return args[4].includes('printf verified')?'verified':args[4].includes('printf absent')?'absent':'';
    },
    async inner(args) {
      if(args[0]==='image'&&args[1]==='tag') {
        assert.deepEqual(aliasJournal,[{ref:createdTag,id:image,pushRepository:pushRepo}]);
        assert.equal(args[3],createdTag);references.add(createdTag);references.add(createdDigest);
        throw Error('tag-reply-lost');
      }
      if(args[0]==='image'&&args[1]==='inspect') return JSON.stringify([{Id:image,
        RepoTags:[...references].filter(ref=>!ref.includes('@')),RepoDigests:[...references].filter(ref=>ref.includes('@'))}]);
      if(args[0]==='image'&&args[1]==='rm') {mutations.push(args[2]);references.delete(args[2]);return '';}
      if(args[0]==='volume'&&args[1]==='ls') return 'foreign-volume';
      if(args[0]==='image'&&args.includes('--digests')) return [...references].map(ref=>{
        if(ref===createdTag) return pushRepo+' candidate <none> '+image;
        if(ref===createdDigest) return pushRepo+' <none> '+pushed+' '+image;
        return onlyBaseline.imageReferences[0];
      }).join('\n');
      if(args[0]==='image'&&args[1]==='ls') return image;
      return '';
    }};
  await assert.rejects(fresh.tagOwned(tagCandidate,aliasJournal,createdTag,image,pushRepo),/tag-reply-lost/);
  await fresh.cleanup(tagCandidate,onlyBaseline,freshOwnership,aliasJournal,false);
  assert.deepEqual(mutations,[createdTag,createdDigest]);
  assert.deepEqual([...references],['safe/original:stable']);
  const primary=Object.assign(Error('fresh-quickstart-http-failed'),{exitCode:7});
  const dual=fresh.stageFailure(primary,Error('private-transport-input'));
  assert.equal(dual.cause,primary);
  assert.equal(dual.message,'fresh-quickstart-http-failed');
  const stageFixture=fixture(),freshStage='fresh-quickstart-prebuilt-first-access';
  await assert.rejects(stageFixture.instance.stage(freshStage,async()=>{throw dual;}),error=>error===dual);
  const persisted=recover({runId:freshRunId,resources:[],results:stageFixture.instance.results});
  assert.deepEqual(persisted.results,[{name:freshStage,status:'failed',milliseconds:0,
    reason:'fresh-quickstart-http-failed',exitCode:7,fixtureCleanup:'unverified'}]);
  assert(!JSON.stringify(persisted.results).includes('private-transport-input'));
  assert.deepEqual(recover({runId:freshRunId,resources:[],evidence:{freshQuickstart:freshProof}}).evidence.freshQuickstart,freshProof);
  assert.equal(recover({runId:'d'.repeat(24),resources:[],evidence:{freshQuickstart:freshProof}}).evidence?.freshQuickstart,undefined);
  const quickstartInputs=fs.mkdtempSync(path.join(os.tmpdir(),'fresh-quickstart-diagnostics-'));
  try {
    const archive=path.join(quickstartInputs,'source.tar');
    fs.writeFileSync(archive,'fixture source');
    const source={archive,sha256:require('../e2e/recovery').hashFile(archive)};
    for(const [operation,reason,details,failCleanup=false] of [
      ['source-extraction','fresh-quickstart-source-extraction-failed',{exitCode:7}],
      ['owner-validation','fresh-quickstart-owner-validation-failed',{exitCode:7}],
      ['setup-inputs','fresh-quickstart-setup-inputs-failed',{exitCode:7}],
      ['workspace-setup','fresh-quickstart-workspace-setup-failed',{exitCode:7}],
      ['runtime-preparation','fresh-quickstart-runtime-preparation-failed',{exitCode:7}],
      ['image-inspection','fresh-quickstart-image-inspection-failed',{exitCode:7}],
      ['registry-start','fresh-quickstart-registry-start-failed',{exitCode:7}],
      ['registry-readiness','fresh-quickstart-registry-readiness-failed',{}],
      ['controller-push','fresh-quickstart-controller-push-failed',{exitCode:7},true],
      ['wizard-push','fresh-quickstart-wizard-push-failed',{exitCode:7}],
      ['release-metadata','fresh-quickstart-release-metadata-failed',{exitCode:7}],
      ['media-mount','fresh-quickstart-media-mount-failed',{systemCode:'ETIMEDOUT'}],
      ['pre-carrier-cache','fresh-quickstart-pre-carrier-cache-failed',{exitCode:7}],
      ['runtime-preparation','candidate-overall-timeout',{systemCode:'ETIMEDOUT'}],
      ['carrier-invocation','fresh-quickstart-carrier-invocation-failed',{exitCode:7}],
      ['carrier-invocation','fresh-quickstart-http-failed',{exitCode:7}],
      ['carrier-invocation','fresh-quickstart-install-artifact-verification-failed',{exitCode:1},true],
      ['final-evidence','fresh-quickstart-final-evidence-failed',{}],
    ]) {
      const failure=Object.assign(Error(operation==='carrier-invocation'&&Object.values(fresh.failureCodes).includes(reason)?reason:'private-fresh-fixture-output'),
        details,{stderr:'private-fresh-fixture-output',args:['private-fresh-fixture-output']});
      const {instance,observed,cleanupStarted}=freshDiagnosticFixture(source,operation,failure,
        failCleanup?Error('private-fresh-cleanup-output'):undefined);
      await assert.rejects(instance.stage(freshStage,()=>fresh.run(instance)));
      assert.equal(cleanupStarted(),!['owner-validation','setup-inputs','workspace-setup'].includes(operation));
      assert.equal(instance.cleanupDeadline,undefined);
      if(operation==='registry-readiness')assert(observed.includes(operation));
      else if(operation==='final-evidence')assert(observed.includes('carrier-invocation'));
      else assert.equal(observed.filter(phase=>phase===operation).length,1);
      const output=path.join(quickstartInputs,'report');
      instance.report(output);
      const raw=fs.readFileSync(path.join(output,'results.json'),'utf8');
      assert(!raw.includes('private-fresh-'));
      const report=JSON.parse(raw);
      const expected={name:freshStage,status:'failed',milliseconds:operation==='registry-readiness'?30000:0,
        reason,...details,...(failCleanup?{fixtureCleanup:'unverified'}:{})};
      assert.deepEqual(report.results,[expected]);
      assert.deepEqual(recover(report).results,[expected]);
    }
    const completed=freshDiagnosticFixture(source);
    const proof=await fresh.run(completed.instance);
    assert.equal(completed.cleanupStarted(),true);
    assert.equal(fresh.sanitize(proof)?.cleanupVerified,true);
    const argv=completed.carrierArgs();
    const {fixture:workspace,media}=fresh.paths(completed.instance.id);
    assert.deepEqual(argv.slice(0,5),['exec','-i',completed.instance.daemon,'docker','run']);
    const mounts=argv.flatMap((flag,index)=>['--mount','--volume'].includes(flag)?[[flag,argv[index+1]]]:[]);
    const destination=([flag,value])=>flag==='--mount'?/(?:^|,)dst=([^,]+)/.exec(value)?.[1]:value.split(':')[1];
    assert.deepEqual(mounts.filter(mount=>[workspace,media].includes(destination(mount))),[
      ['--mount','type=bind,src='+workspace+',dst='+workspace+',bind-recursive=disabled'],
      ['--mount','type=bind,src='+media+',dst='+media],
    ],'The daemon must mount the media exactly once');
  } finally {
    fs.rmSync(quickstartInputs,{recursive:true,force:true});
  }
  for(const quoted of [false,true]) {
    const serialized=fixture();const previous=serialized.instance.request;
    serialized.instance.request=async(url,options)=>{
      if(url.endsWith('/config/main')) {
        let text=configuration(example,serialized.instance.secrets);
        if(quoted)for(const [key,value]of [['SYNC_USER',serialized.instance.secrets.user],['SYNC_PASS',serialized.instance.secrets.password]])text=text.replace(key+'='+value,key+'="'+value+'"');
        return {status:200,body:JSON.stringify({data:text})};
      }
      return previous(url,options);
    };
    await serialized.instance.smoke();
  }
  const wrong=fixture(),originalRequest=wrong.instance.request;
  wrong.instance.request=async(url,options)=>url.endsWith('/config/main')?
    {status:200,body:JSON.stringify({data:configuration(example,wrong.instance.secrets).replace('SYNC_PASS='+wrong.instance.secrets.password,'SYNC_PASS='+wrong.instance.secrets.password+'suffix')})}:
    originalRequest(url,options);
  await assert.rejects(wrong.instance.smoke(),/configuration-round-trip-mismatch/);
  for(const key of Object.keys(baselineImages)){
    const wrongImage=fixture(),request=wrongImage.instance.request;
    wrongImage.instance.request=async(url,options)=>url.endsWith('/config/main')?
      {status:200,body:JSON.stringify({data:configuration(example,wrongImage.instance.secrets).replace(key+'='+baselineImages[key],key+'=public-image:unexpected')})}:
      request(url,options);
    await assert.rejects(wrongImage.instance.smoke(),/configuration-round-trip-mismatch/,
      'authenticated Fetch must prove the saved baseline image selection');
  }
  const streams=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-stream-'));
  const previousPath=process.env.PATH;
  try {
    fs.writeFileSync(path.join(streams,'docker'),'#!/bin/sh\ncat\n',{mode:0o755});
    const bytes=Buffer.from([0,255,13,10,128,0,1]);
    const input=path.join(streams,'input'),output=path.join(streams,'output');fs.writeFileSync(input,bytes);
    process.env.PATH=streams+path.delimiter+previousPath;
    const streamed=new Candidate(spec);
    assert.equal(streamed.exec(['fake-stream'],{inputFile:input,outputFile:output,timeout:2000}),'');
    assert(fs.readFileSync(output).equals(bytes),'Streaming preserves binary bytes without buffering stdout.');
    assert.equal(fs.statSync(output).mode&0o777,0o600);
    assert.throws(()=>streamed.exec(['fake-stream'],{inputFile:input,outputFile:output}),/EEXIST/);
    fs.writeFileSync(path.join(streams,'docker'),'#!/bin/sh\nprintf "%s\\n" "Fixed fixture failure" "secret-fixture-token" >&2\nexit 7\n',{mode:0o755});
    assert.throws(()=>streamed.exec(['exec'],{failureCodes:{'Fixed fixture failure':'configuration-round-trip-mismatch'},timeout:2000}),error=>{
      assert.equal(error.message,'configuration-round-trip-mismatch');assert.equal(error.exitCode,7);
      assert(!JSON.stringify(error).includes('secret-fixture-token'));return true;
    });
    for(const failureCodes of [{'Fixed fixture failure':'secret-fixture-token'},{'fixture failure':'configuration-round-trip-mismatch'}]) {
      assert.throws(()=>streamed.exec(['exec'],{failureCodes,timeout:2000}),error=>error.message==='docker-exec-failed'&&error.exitCode===7);
    }
    fs.writeFileSync(path.join(streams,'docker'),
      '#!/bin/sh\nprintf "%s\\n" "'+installArtifact+'" "'+privateInstall+'" >&2\nexit 7\n',{mode:0o755});
    assert.throws(()=>streamed.exec(['exec'],{failureCodes:fresh.failureCodes,timeout:2000}),error=>{
      assert.equal(error.message,'fresh-quickstart-install-artifact-verification-failed');
      assert.equal(error.exitCode,7);
      assert(!String(error.stack).includes(privateInstall));
      assert(!JSON.stringify(error).includes(privateInstall));
      return true;
    });
    fs.writeFileSync(path.join(streams,'docker'),
      '#!/bin/sh\nprintf "%s\\n" "'+installArtifact+' '+privateInstall+'" >&2\nexit 7\n',{mode:0o755});
    assert.throws(()=>streamed.exec(['exec'],{failureCodes:fresh.failureCodes,timeout:2000}),
      error=>error.message==='docker-exec-failed'&&error.exitCode===7);
    fs.writeFileSync(path.join(streams,'docker'),'#!/bin/sh\nprintf "%s\\n" "Seed operation failed: storage-operation-busy." >&2\nexec sleep 2\n',{mode:0o755});
    assert.throws(()=>streamed.exec(['exec'],{timeout:100,failureCodes:{'Seed operation failed: storage-operation-busy.':'storage-operation-busy'}}),
      error=>error.message==='docker-exec-failed'&&error.systemCode==='ETIMEDOUT'&&error.exitCode===undefined);
    fs.writeFileSync(path.join(streams,'docker'),'#!/bin/sh\nexec sleep 2\n',{mode:0o755});
    await assert.rejects(streamed.stage('recovery-completed-cold-seed',async()=>streamed.exec(['exec'],{timeout:30})));
    assert.equal(streamed.results.at(-1).systemCode,'ETIMEDOUT');
    assert.equal(streamed.results.at(-1).exitCode,undefined);
    fs.writeFileSync(path.join(streams,'docker'),'#!/bin/sh\ntrap \'exit 0\' TERM\nwhile :; do :; done\n',{mode:0o755});
    await assert.rejects(streamed.stage('recovery-completed-cold-seed',async()=>streamed.exec(['exec'],{timeout:100})));
    assert.equal(streamed.results.at(-1).systemCode,'ETIMEDOUT');
    assert.equal(streamed.results.at(-1).exitCode,undefined,
      'a timed-out client exiting cleanly during termination must not report successful completion');
  } finally {process.env.PATH=previousPath;fs.rmSync(streams,{recursive:true,force:true});}
  for(const [requested,cleanup,reason]of [[100,false,'docker-exec-failed'],[500,false,'candidate-overall-timeout'],[500,true,'candidate-cleanup-timeout']]) {
    const failure=Object.assign(Error('docker-exec-failed'),{systemCode:'ETIMEDOUT'});
    const bounded=new Candidate(spec,{now:()=>0,docker:(_args,options)=>{
      assert.equal(options.timeout,Math.min(requested,250));throw failure;
    }});
    bounded.deadline=250;if(cleanup)bounded.cleanupDeadline=250;
    await assert.rejects(bounded.stage('authenticated-fetch',()=>bounded.call(['exec'],{timeout:requested})),
      error=>error.message===reason&&error.systemCode==='ETIMEDOUT');
    assert.equal(bounded.results[0].reason,reason);
    assert.equal(bounded.results[0].exitCode,undefined);
    assert.deepEqual(recover({runId:bounded.id,resources:[],results:bounded.results}).results,bounded.results);
  }
  const processFailure=Object.assign(Error('docker-exec-failed'),{exitCode:23});
  const immediatelyFailed=new Candidate(spec,{now:()=>0,docker:()=>{throw processFailure;}});
  immediatelyFailed.deadline=250;
  await assert.rejects(immediatelyFailed.call(['exec'],{timeout:500}),error=>error===processFailure);
  const routed=fixture();
  routed.instance.inner=async(args,options)=>{
    if(args[0]==='inspect'){assert(args.includes('{{json .NetworkSettings.Networks}}'));return JSON.stringify({bridge:{Gateway:'172.17.0.1'}});}
    const input=JSON.parse(options.input);
    assert.equal(input.url,'http://172.17.0.1/api/v4/pipelines?ref=main');
    return JSON.stringify({status:200,body:'[]'});
  };
  assert.equal((await routed.instance.httpFromCandidate('http://candidate.invalid/api/v4/pipelines?ref=main')).status,200);
  const http=require('http');
  const server=http.createServer((request,response)=>{
    response.statusCode=request.headers.host==='wizard.candidate.test' && request.url==='/probe?ref=main'?200:421;
    response.end('<html>private transport probe</html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const actual=fixture();
    actual.instance.inner=async(args,options)=>{
      if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
      const input=JSON.parse(options.input);input.url=input.url.replace('127.0.0.1','127.0.0.1:'+server.address().port);
      return await new Promise((resolve,reject)=>{
        const child=require('child_process').spawn(process.execPath,['-e',args.at(-1)],{stdio:['pipe','pipe','ignore']});
        let output='';child.stdout.on('data',chunk=>output+=chunk);child.once('error',reject);
        child.once('exit',code=>code===0?resolve(output):reject(Error('private-http-transport-failed')));
        child.stdin.end(JSON.stringify(input));
      });
    };
    assert.equal((await actual.instance.httpFromCandidate('http://candidate.invalid/probe?ref=main',{headers:{Host:'wizard.candidate.test'}})).status,200,
      'The actual Node transport must preserve the NGINX virtual Host header.');
  } finally {await new Promise(resolve=>server.close(resolve));}
  const diagnostic=require('./job-diagnostics');
  const trace='$ docker build --network none -t private-image .\n$ printf secret-fixture-token | docker login registry.test --password-stdin\nhttp: server gave HTTP response to HTTPS client\nERROR: Job failed: exit code 1\n';
  const classified=diagnostic.classify(trace);
  assert.deepEqual(classified,{commands:['build','login'],codes:['registry-protocol'],exitCode:1});
  assert(!JSON.stringify(classified).includes('secret-fixture-token'));
  assert.deepEqual(diagnostic.sanitize({...classified,private:'secret-fixture-token',codes:['registry-protocol','secret-fixture-token']}),classified);
  assert.deepEqual(diagnostic.classify('x'.repeat(524289)),{codes:['trace-unavailable']});
  assert.deepEqual(diagnostic.classify('ERROR: Job failed (system failure): the configured PullPolicies ([never]) are not allowed by AllowedPullPolicies ([always])'),{commands:[],codes:['runner-pull-policy']});
  assert.equal(diagnostic.failureReason('runner_configuration_error'),'runner_configuration_error');
  assert.equal(diagnostic.failureReason('secret-fixture-token'),undefined);
  const originalGuided=fixture({guidedPreviewAcceptance:true});
  await originalGuided.instance.prepareRunnerTransport();
  assert(!originalGuided.commands.some(call=>call.args.includes('cat')&&call.args.includes('/etc/gitlab-runner/config.toml')),
    'The original HTTP phase must not bind a test CA before guided TLS preparation creates it.');
  const failing=fixture().instance;
  const policyDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-runner-policy-'));
  const policyFile=path.join(policyDirectory,'runners/runner/1/config/config.toml');
  fs.mkdirSync(path.dirname(policyFile),{recursive:true});
  const originalPolicy='[[runners]]\r\n  id = 56\r\n  token = "secret-fixture-token"\r\n  url = "https://gitlab.candidate.test"\r\n  clone_url = "https://gitlab.candidate.test"\r\n  [runners.docker]\r\n    image = "alpine"\r\n  [runners.cache]\r\n    Type = "s3"\r\n';
  fs.writeFileSync(policyFile,originalPolicy);
  failing.spec={...spec,supportImages:{helper:{}},restore:{base:policyDirectory}};
  const policyTransport=failing.inner.bind(failing);
  failing.inner=async(args,options)=>{
    if(args.includes('node')&&args.includes('-e'))return require('child_process').execFileSync(process.execPath,['-e',args.at(-1)],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    return policyTransport(args,options);
  };
  failing.rails=async()=>({token:'secret-fixture-token',pools:1,active_setup:0});
  failing.stage=async(name,action)=>{if(name==='gitlab-and-runner-ready')return;return action();};
  failing.wait=async action=>{if(!await action())throw Error('fixture-wait-failed');};
  let createdProjects=0;
  failing.api=async(route)=>{
    if(route==='/projects'){createdProjects++;return {id:2,default_branch:'main'};}
    if(route.endsWith('/pipelines'))return [{id:3,status:'failed'}];
    if(route.endsWith('/jobs'))return [{id:4,name:'registry-round-trip',status:'failed',runner:{id:1},failure_reason:'runner_configuration_error'}];
    if(route.endsWith('/trace'))return trace;
    return null;
  };
  failing.request=async()=>({status:401});
  try {
    await assert.rejects(failing.platform(),/candidate-pipeline-failed/);
    assert(fs.readFileSync(policyFile,'utf8').includes('allowed_pull_policies = ["never", "if-not-present"]'));
    assert.deepEqual(failing.evidence.jobs[0].diagnostics,classified);
    assert.equal(failing.evidence.jobs[0].failureReason,'runner_configuration_error');
    const configured=fs.readFileSync(policyFile,'utf8');
    assert(configured.startsWith(originalPolicy.slice(0,originalPolicy.indexOf('  [runners.docker]'))));
    assert(configured.endsWith('  [runners.cache]\r\n    Type = "s3"\r\n'));
    await failing.prepareRunnerTransport();assert.equal(fs.readFileSync(policyFile,'utf8'),configured,'Transport preparation is idempotent.');
    for(const invalid of ['[[runners]]\n  token = "secret-fixture-token"\n',originalPolicy+'  [runners.docker]\n',originalPolicy+'[[runners]]\n']){
      fs.writeFileSync(policyFile,invalid);await assert.rejects(failing.platform());
      assert.equal(fs.readFileSync(policyFile,'utf8'),invalid,'Ambiguous TOML remains untouched.');
    }
    assert.equal(createdProjects,1,'Missing or ambiguous real Docker TOML sections must fail before creating any CI project.');
  } finally {fs.rmSync(policyDirectory,{recursive:true,force:true});}
  const recoveryModule=require('../e2e/recovery'),oldRestore=recoveryModule.bootstrapRestore;
  const wizardId='sha256:'+'f'.repeat(64),sourceRevision='e'.repeat(40),imageDigest='sha256:'+'d'.repeat(64);
  const privateWizard={kind:'shared-candidate-registry-v2',projectId:12,projectPath:'root/wizard',registryHost:'registry.candidate.test:5050',sourceCommit:sourceRevision,imageId:wizardId,imageDigest,imageRef:'registry.candidate.test:5050/root/wizard/successor-wizard@'+imageDigest};
  const restored=fixture({sourceRevision,images:{...spec.images,wizard:{id:wizardId,archive:path.resolve('wizard-only.tar')}},restore:{expected:{privateWizard}}});
  recoveryModule.bootstrapRestore=async()=>{};
  try {await restored.instance.start();}finally{recoveryModule.bootstrapRestore=oldRestore;}
  const loaded=restored.commands.filter(call=>call.args.includes('load')).map(call=>call.options.inputFile);
  assert(!loaded.includes(path.resolve('wizard-only.tar')),'shared Wizard candidate must be absent before registry recovery');
  assert.equal(loaded.length,4,'all other declared service images remain available');
  const upgrades=fixture({gitlabUpgradeAcceptance:true,supportImages:Object.fromEntries(
    ['helper','previousGitlab','previousRunner','previousHelper'].map((role,index)=>[role,{id:'sha256:'+String(index+1).repeat(64),archive:path.resolve(role+'.tar')}]))});
  await upgrades.instance.start();
  const tags=upgrades.commands.filter(call=>call.args.includes('tag')).map(call=>call.args.slice(-2));
  for(const [id,alias]of [[spec.images.gitlab.id,'candidate-gitlab:target'],[spec.images.runner.id,'candidate-runner:target'],
    [upgrades.instance.spec.supportImages.helper.id,'candidate-helper:target'],
    [upgrades.instance.spec.supportImages.previousGitlab.id,'candidate-gitlab:under-test'],
    [upgrades.instance.spec.supportImages.previousRunner.id,'candidate-runner:under-test'],
    [upgrades.instance.spec.supportImages.previousHelper.id,'candidate-helper:under-test']]) {
    assert(tags.some(tag=>tag[0]===id&&tag[1]===alias),'the declared baseline and target aliases must remain exact');
  }
  assert(upgrades.commands.some(call=>call.args.includes('GITLAB_RUNNER_HELPER_IMAGE=candidate-helper:under-test')));
  upgrades.instance.now=()=>upgrades.instance.deadline-1000;
  await upgrades.instance.inner(['info'],{timeout:1200000});
  assert.equal(upgrades.commands.at(-1).options.timeout,1000,
    'a late upgrade/rollback call is bounded by the remaining shared deadline');
  upgrades.instance.now=()=>upgrades.instance.deadline+1;
  const beforeDeadlineRefusal=upgrades.commands.length;
  await assert.rejects(()=>upgrades.instance.inner(['info'],{timeout:1200000}),/canceled-or-overall-timeout/);
  assert.equal(upgrades.commands.length,beforeDeadlineRefusal,'expired operations never contact Docker');
  assert.equal(upgrades.instance.cleanup(),true);
  assert.equal(upgrades.records.size,0,'owned cleanup still runs after the shared operation deadline');
  const test=fixture(); await test.instance.start(); await test.instance.smoke();
  const creation=test.commands.find(x=>x.args[0]==='create').args;
  assert(creation.includes('--privileged')); assert(!creation.includes('--publish'));
  assert.equal(creation[creation.indexOf('--memory')+1],'12g');
  assert.equal(creation[creation.indexOf('--cpus')+1],'4');
  assert(creation.some((value,index)=>value==='--insecure-registry'&&creation[index+1]==='registry.candidate.test'));
  assert(creation.some((value,index)=>value==='--insecure-registry'&&creation[index+1]==='registry.candidate.test:5050'));
  assert.equal(test.instance.url,'http://candidate.invalid');
  assert(!creation.some(x=>x.includes('docker.sock:') || x.includes('source=/var/run'))); assert(!creation.includes('--network=host'));
  assert(test.commands.find(x=>x.args[0]==='network' && x.args[1]==='create').args.includes('--internal'));
  assert.equal(test.commands.filter(x=>x.args.includes('load')).length,5);
  assert(test.commands.filter(x=>x.args.includes('load')).every(x=>path.isAbsolute(x.options.inputFile)));
  assert(test.commands.some(x=>x.args.includes('COMPOSE_COMPATIBILITY=1')));
  const bootstrap=test.commands.find(x=>x.args.includes('SYSTEM_CONFIG_DIR=/state')).args;
  assert(bootstrap.includes('PERSISTENT_DIR=/candidate-data/platform'));
  assert(bootstrap.includes('PERSISTENCE_MODE=local'));
  assert(bootstrap.some((value,index)=>value==='--env'&&bootstrap[index+1]==="GITLAB_OMNIBUS_CONFIG=puma['worker_processes'] = 2"),
    'the disposable GitLab receives an explicit Puma bound independent of outer-host resource detection');
  assert(!bootstrap.includes('/candidate-data/seed:/seed'));
  assert(test.commands.some(x=>x.args.at(-1)==='prepare-local'),'native source-owned local preflight runs before startup');
  assert(bootstrap.includes('system_configuration:/state'));
  assert(bootstrap.includes('system_wizardPublic:/wizard-public'));
  assert(bootstrap.includes('/candidate-data/platform/runners:/candidate-data/platform/runners'));
  assert(test.commands.some(x=>x.args.includes('device=/candidate-data/platform/gitlab/data')));
  assert(test.commands.some(x=>x.args.includes('device=/candidate-data/platform/wizard-public')));
  assert.equal(test.instance.cleanup(),true); assert.equal(test.records.size,0);
  assert(test.commands.some(x=>x.args[0]==='container' && x.args[1]==='ls' && x.args.includes('--all')));
  assert.equal(test.instance.cleanup(),true); // confirmed absent resources
  const output=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-report-'));
  try {
    test.instance.report(output);
    const report=fs.readFileSync(path.join(output,'results.json'),'utf8');
    for(const secret of [...Object.values(test.instance.secrets),'private-token','secret-daemon-message']) assert(!report.includes(secret));
    assert(fs.readFileSync(path.join(output,'junit.xml'),'utf8').includes('authenticated-fetch'));
  } finally {fs.rmSync(output,{recursive:true,force:true});}
  const foreign=fixture(); await foreign.instance.start();
  foreign.records.get(foreign.instance.daemon).Labels[LABEL]='another-run';
  assert.equal(foreign.instance.cleanup(),false); assert.equal(foreign.records.size,3);
  assert.throws(()=>recover({runId:'bad',resources:[]}));
  const recovered=recover({runId:test.instance.id,resources:test.instance.resources,results:[{name:'authenticated-fetch',status:'failed',private:'must-not-copy'}]},()=>{throw new Error('offline');});
  assert.equal(recovered.cleanup(),false);
  assert.deepEqual(recovered.results[0],{name:'authenticated-fetch',status:'failed'});
  const errors=fixture();
  await assert.rejects(errors.instance.stage('recovery-acme-tls-and-config',async()=>{throw Error('restored-runtime-configuration-mismatch');}));
  await assert.rejects(errors.instance.stage('authenticated-fetch',async()=>{throw Error('secret-fixture-token');}));
  const sanitized=recover({runId:errors.instance.id,resources:[],results:errors.instance.results});
  assert.deepEqual(sanitized.results.map(item=>item.reason),['restored-runtime-configuration-mismatch','stage-error']);
  const twice=recover({runId:errors.instance.id,resources:[],results:sanitized.results});
  assert.deepEqual(twice.results,sanitized.results); // Independent after_script retries retain diagnostic identity.
  assert(!JSON.stringify(twice.results).includes('secret-fixture-token'));
  assert.equal(recover({runId:errors.instance.id,resources:[],results:[{name:'authenticated-fetch',status:'failed',reason:'secret-fixture-token'}]}).results[0].reason,'stage-error');
  const status=fixture();
  await assert.rejects(status.instance.stage('recovery-completed-cold-seed',async()=>{throw Object.assign(Error('docker-exec-failed'),{exitCode:7,systemCode:'ETIMEDOUT',private:'secret-fixture-token'});}));
  assert.equal(status.instance.results[0].exitCode,7);assert.equal(status.instance.results[0].systemCode,'ETIMEDOUT');
  const resumedStatus=recover({runId:status.instance.id,resources:[],results:status.instance.results});
  const repeatedStatus=recover({runId:status.instance.id,resources:[],results:resumedStatus.results});
  assert.deepEqual(repeatedStatus.results,status.instance.results);
  assert(!JSON.stringify(repeatedStatus.results).includes('secret-fixture-token'));
  for(const exitCode of [-1,0,256,'secret-fixture-token']) {
    const unsafeStatus=recover({runId:status.instance.id,resources:[],results:[{name:'cleanup',status:'failed',exitCode,systemCode:'secret-fixture-token'}]});
    assert.deepEqual(unsafeStatus.results,[{name:'cleanup',status:'failed'}]);
  }
  const fullReceipt={runId:test.instance.id,resources:test.instance.resources,startedAt:'2026-10-18T00:00:00Z',
    images:{candidate:'sha256:'+hash},daemonImage:spec.daemonImage,fullAcceptance:true,
    results:[{name:'registry-build-push-pull-run',status:'passed',milliseconds:123,private:'never retain'}],
    evidence:{projectId:1,pipelineId:2,private:'never retain',jobs:[{id:3,name:'registry-round-trip',status:'success',runnerId:4,duration:5,private:'never retain'}]}};
  const fullRecovery=recover(fullReceipt,()=>{throw Error('offline');});
  assert.equal(fullRecovery.spec.fullAcceptance,true);
  assert.equal(fullRecovery.spec.images.candidate.id,'sha256:'+hash);
  assert.equal(fullRecovery.results[0].name,'registry-build-push-pull-run');
  assert.equal(fullRecovery.results[0].milliseconds,123);
  const durable=recover({...fullReceipt,evidence:{backupObserverDisconnectVerified:true,jobs:[{id:3,name:'registry-round-trip',status:'failed',diagnostics:{...classified,private:'secret-fixture-token'}}],
    recovery:{runId:'a'.repeat(24),backupOnly:true,originalHostRemoved:true,syntheticTlsVerified:true,acmeRenewalVerified:false,privateWizardPinVerified:false,mergeRequestRecoveryVerified:true,private:'secret-fixture-token'}}});
  assert.deepEqual(durable.evidence.jobs[0].diagnostics,classified);
  assert.equal(durable.evidence.backupObserverDisconnectVerified,true);
  assert.deepEqual(durable.evidence.recovery,{runId:'a'.repeat(24),backupOnly:true,originalHostRemoved:true,syntheticTlsVerified:true,acmeRenewalVerified:false,privateWizardPinVerified:false,mergeRequestRecoveryVerified:true});
  assert(!JSON.stringify(durable.evidence).includes('secret-fixture-token'));
  assert.deepEqual(fullRecovery.evidence,{projectId:1,pipelineId:2,jobs:[{id:3,name:'registry-round-trip',status:'success',runnerId:4,duration:5}]});
  assert(!JSON.stringify(fullRecovery).includes('never retain'));

  const failure=fixture(); await failure.instance.start(); failure.failRemoval(); assert.equal(failure.instance.cleanup(),false);
  const broken=fixture(); await broken.instance.start(); broken.offline(); assert.equal(broken.instance.cleanup(),false);
  const pending=fixture(); await pending.instance.start();
  pending.instance.resources.at(-1).id=null; // server created it, response/receipt ID was interrupted
  assert.equal(pending.instance.cleanup(),true); assert.equal(pending.records.size,0);
  const foreignPending=fixture(); await foreignPending.instance.start();
  foreignPending.instance.resources.at(-1).id=null;
  foreignPending.records.get(foreignPending.instance.daemon).Labels[LABEL]='foreign';
  assert.equal(foreignPending.instance.cleanup(),false); assert.equal(foreignPending.records.size,3);
  const badImage=fixture();
  const base=badImage.instance.exec;
  badImage.instance.exec=(args,options)=>args.includes('{{.Id}}')?'sha256:'+'d'.repeat(64):base(args,options);
  await assert.rejects(()=>badImage.instance.start(),/image-identity-mismatch/);
  assert.equal(badImage.instance.cleanup(),true);
  const denied=fixture(); await denied.instance.start(); denied.instance.spec={...spec,readinessMilliseconds:1000};
  denied.instance.request=async()=>({status:403,body:'private-error'});
  await assert.rejects(()=>denied.instance.smoke(),/readiness-timeout/); assert.equal(denied.instance.cleanup(),true);
  const badFetch=fixture(); await badFetch.instance.start(); const request=badFetch.instance.request;
  badFetch.instance.request=async(url,options)=>url.endsWith('/config/main')?{status:200,body:'{"data":"wrong Cube"}'}:request(url,options);
  await assert.rejects(()=>badFetch.instance.smoke(),/invalid-cube-signature/); assert.equal(badFetch.instance.cleanup(),true);
  const timed=fixture(); await assert.rejects(()=>timed.instance.wait(()=>false,2000),/readiness-timeout/);
  const canceled=fixture(); canceled.instance.canceled=true; await assert.rejects(()=>canceled.instance.start());

  // Actual child exit during a partial write must leave the old receipt intact.
  // process.exit bypasses finally, unlike an ordinary injected JS exception.
  const journal=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-journal-'));
  try {
    test.instance.report(journal);
    const filename=path.join(journal,'results.json');
    const previous=fs.readFileSync(filename,'utf8');
    const child="const fs=require('fs');const {atomicReplace}=require(process.argv[1]);atomicReplace(process.argv[2],'new receipt',{...fs,writeFileSync(fd){fs.writeFileSync(fd,'{');process.exit(23);}});";
    assert.throws(()=>require('child_process').execFileSync(process.execPath,['-e',child,require.resolve('./disposable-candidate'),filename],{stdio:'pipe'}),error=>error.status===23);
    assert.equal(fs.readFileSync(filename,'utf8'),previous);
    assert.equal(JSON.parse(fs.readFileSync(filename,'utf8')).runId,test.instance.id);
    assert(fs.readdirSync(journal).some(name=>name.endsWith('.tmp')));

    // The server has created the daemon but persisting its full ID fails.
    // The previous complete checkpoint still contains its unique pending name.
    const interrupted=fixture(); let failedCheckpoint=false;
    interrupted.instance.checkpoint=instance=>{
      const shouldFail=instance.resources.some(item=>item.kind==='container' && item.id!==null);
      const io=shouldFail ? {...fs,writeFileSync(fd){failedCheckpoint=true;fs.writeFileSync(fd,'{');throw new Error('disk-full');}} : fs;
      instance.report(journal,io);
    };
    await assert.rejects(()=>interrupted.instance.start(),/disk-full/);
    assert(failedCheckpoint); assert.equal(interrupted.records.size,3);
    const receipt=JSON.parse(fs.readFileSync(filename,'utf8'));
    assert.equal(receipt.runId,interrupted.instance.id);
    assert.equal(receipt.resources.at(-1).kind,'container'); assert.equal(receipt.resources.at(-1).id,null);
    const resumed=recover(receipt,interrupted.instance.exec);
    assert.equal(resumed.cleanup(),true); assert.equal(interrupted.records.size,0);
  } finally {fs.rmSync(journal,{recursive:true,force:true});}

  // Linux persistence order includes the entire report-directory ancestry,
  // including existing parents, plus each renamed receipt.
  // Injected IO keeps this deterministic on Windows without filesystem writes.
  const durableRoot=path.resolve(os.tmpdir(),'candidate-virtual-root');
  const firstDirectory=path.join(durableRoot,'new');
  const reportDirectory=path.join(firstDirectory,'e2e','run');
  const events=[]; let nextDescriptor=0;
  const handles=new Map();
  const orderedIo={
    mkdirSync(directory){events.push(['mkdir',directory]);return firstDirectory;},
    openSync(filename,flags){const fd=++nextDescriptor;handles.set(fd,{filename,flags});events.push(['open',filename,flags]);return fd;},
    writeFileSync(fd){events.push(['write',handles.get(fd).filename]);},
    fsyncSync(fd){events.push(['sync',handles.get(fd).filename]);},
    closeSync(fd){events.push(['close',handles.get(fd).filename]);},
    renameSync(from,to){events.push(['rename',from,to]);},
    unlinkSync(){throw Object.assign(new Error('absent'),{code:'ENOENT'});}
  };
  test.instance.report(reportDirectory,orderedIo,'linux');
  const directories=[];
  for(let current=reportDirectory;;current=path.dirname(current)) {
    directories.push(current); if(current===path.dirname(current)) break;
  }
  const expectedFirstFile=1+directories.length*3;
  assert.deepEqual(events.slice(1,expectedFirstFile),directories.flatMap(directory=>[
    ['open',directory,'r'],['sync',directory],['close',directory]
  ]));
  // Explicitly assert each complete atomic replacement, independent of random
  // temporary names: data -> file fsync/close -> rename -> directory fsync/close.
  const firstFile=events.findIndex(event=>event[0]==='open' && event[2]==='wx');
  assert.equal(firstFile,expectedFirstFile);
  for(const offset of [firstFile,firstFile+8]) {
    const filename=events[offset][1];
    const target=events[offset+4][2];
    assert.deepEqual(events.slice(offset,offset+8),[
      ['open',filename,'wx'],['write',filename],['sync',filename],['close',filename],
      ['rename',filename,target],['open',reportDirectory,'r'],['sync',reportDirectory],['close',reportDirectory]
    ]);
  }
  assert.equal(events[firstFile+4][2],path.join(reportDirectory,'results.json'));
  assert.equal(events[firstFile+12][2],path.join(reportDirectory,'junit.xml'));
  const failedSync=fixture(); let dockerActions=0;
  failedSync.instance.exec=()=>{dockerActions++;throw new Error('must-not-create');};
  failedSync.instance.checkpoint=instance=>instance.report(reportDirectory,
    {...orderedIo,fsyncSync(){throw new Error('directory-sync-failed');}},'linux');
  await assert.rejects(()=>failedSync.instance.start(),/directory-sync-failed/);
  assert.equal(dockerActions,0,'An undurable directory checkpoint must precede no Docker creation');
  const failedRenameSync=fixture();
  failedRenameSync.instance.exec=()=>{dockerActions++;throw new Error('must-not-create');};
  failedRenameSync.instance.checkpoint=instance=>instance.report(reportDirectory,
    {...orderedIo,mkdirSync(){return undefined;},fsyncSync(fd){
      if(handles.get(fd).flags==='r' && events.at(-2)?.[0]==='rename') throw new Error('rename-directory-sync-failed');
    }},'linux');
  await assert.rejects(()=>failedRenameSync.instance.start(),/rename-directory-sync-failed/);
  assert.equal(dockerActions,0,'A failed post-rename directory sync must block Docker creation');
  const retryOffset=events.length;
  test.instance.report(reportDirectory,{...orderedIo,mkdirSync(){events.push(['mkdir-existing']);return undefined;}},'linux');
  assert.deepEqual(events.slice(retryOffset+1,retryOffset+expectedFirstFile),directories.flatMap(directory=>[
    ['open',directory,'r'],['sync',directory],['close',directory]
  ]),'Retry must synchronize existing ancestors left by an interrupted directory creation');
  const windowsEvents=[];
  test.instance.report(reportDirectory,{...orderedIo,openSync(filename,flags){
    windowsEvents.push(flags); return orderedIo.openSync(filename,flags);
  }},'win32');
  assert.deepEqual(windowsEvents,['wx','wx'],'Windows must not pretend to fsync directory entries');

  // A macrotask-delivered signal after a successful synchronous copy must be
  // processed BEFORE the following load, not after all five image operations.
  const signaled=fixture(); const transport=signaled.instance.exec;
  const signalHandler=()=>{signaled.instance.canceled=true;};
  process.once('SIGTERM',signalHandler);
  signaled.instance.exec=(args,options)=>{
    const result=transport(args,options);
    if(args.includes('load')) setImmediate(()=>process.emit('SIGTERM'));
    return result;
  };
  try {
    await assert.rejects(()=>signaled.instance.start(),/canceled-or-overall-timeout/);
    assert.equal(signaled.instance.canceled,true);
    assert.equal(signaled.commands.filter(item=>item.args[0]==='cp').length,0);
    assert.equal(signaled.commands.filter(item=>item.args.includes('load')).length,1);
    assert.equal(signaled.instance.cleanup(),true); assert.equal(signaled.records.size,0);
  } finally {process.removeListener('SIGTERM',signalHandler);}
  console.log('Disposable candidate offline contracts passed; no Docker or live HTTP used.');
})().catch(error=>{console.error(error);process.exitCode=1;});
