'use strict';
const assert=require('assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {spawnSync}=require('node:child_process');
const {test}=require('node:test');
const {cleanupAll}=require('../e2e/candidate');
const {acmeAcceptance}=require('../e2e/prepare-images');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-cleanup-order-'));
const authority='a'.repeat(24),dns='b'.repeat(24),initializer='c'.repeat(24),heavy='f'.repeat(24);
function receipt(id,fullAcceptance,resources) {
  const target=path.join(directory,id);fs.mkdirSync(target,{recursive:true});
  fs.writeFileSync(path.join(target,'results.json'),JSON.stringify({runId:id,fullAcceptance,resources}));
}
try {
  const host=['src/modules/host-bootstrap/certificate.service.ts','src/modules/host-lifecycle/lifecycle.service.ts','tests/e2e/acme-host-runtime.js'];
  assert.equal(acmeAcceptance(host,()=>false),false);
  assert.equal(acmeAcceptance(host,()=>true),true);
  assert.throws(()=>acmeAcceptance(host.slice(0,2),()=>true),/complete pinned authority/);
  assert.throws(()=>acmeAcceptance(host,name=>!name.endsWith('pebble.minica.pem')),/complete pinned authority/);
  receipt(authority,false,[{kind:'network'},{kind:'volume'},{kind:'container'}]);
  receipt(dns,false,[{kind:'container'}]);receipt(initializer,false,[{kind:'container'}]);
  receipt(heavy,true,[{kind:'network'},{kind:'volume'},{kind:'container'}]);
  let order=[],fail;
  const recover=report=>({cleanup(){order.push(report.runId);return report.runId!==fail;},report(target){assert.equal(path.basename(target),report.runId);}});
  assert(cleanupAll(directory,{recover}));
  assert.deepEqual(order,[heavy,dns,initializer,authority],'Lexically first authority must outlive every client and daemon.');
  order=[];fail=heavy;assert.equal(cleanupAll(directory,{recover}),false);assert.deepEqual(order,[heavy]);
  order=[];fail=dns;assert.equal(cleanupAll(directory,{recover}),false);assert.deepEqual(order,[heavy,dns,initializer]);
  order=[];fail=undefined;
  fs.writeFileSync(path.join(directory,initializer,'results.json'),'{malformed');
  assert.equal(cleanupAll(directory,{recover}),false);assert.deepEqual(order,[heavy],'Malformed ownership input preserves fixture dependencies.');
  fs.rmSync(path.join(directory,initializer),{recursive:true});
  fs.symlinkSync(path.join(directory,heavy),path.join(directory,initializer),'dir');order=[];
  assert.equal(cleanupAll(directory,{recover}),false);assert.deepEqual(order,[heavy]);
  assert(cleanupAll(path.join(directory,'absent'),{recover}));
  console.log('PASS candidate cleanup order, failure dependencies, malformed receipts and symlink refusal');
}finally {fs.rmSync(directory,{recursive:true,force:true});}

test('the flattened Controller adapter passes preflight and reaches Certbot for both host roots',async t=>{
  const image=fs.mkdtempSync(path.join(os.tmpdir(),'acme-packaged-runtime-'));
  t.after(()=>fs.rmSync(image,{recursive:true,force:true}));
  const checkout=path.resolve(__dirname,'../../');
  for(const name of ['dist','node_modules']){
    fs.cpSync(fs.realpathSync(path.join(checkout,'apps/bootstrapper',name)),path.join(image,name),
      {recursive:true,mode:fs.constants.COPYFILE_FICLONE});
  }
  const adapter='tests/e2e/acme-host-runtime.js',entry=path.join(image,adapter);
  fs.mkdirSync(path.dirname(entry),{recursive:true});
  fs.copyFileSync(path.join(checkout,adapter),entry);
  assert(!fs.existsSync(path.join(image,'apps')));
  const {run}=require(entry);
  for(const [name,base,command] of [
    ['original','/candidate-data/platform','certonly'],
    ['restored','/recovered-data/platform','renew']
  ]){
    const data=path.join(image,name),state=path.join(data,'host/letsencrypt');
    const paths={base:data,state,tools:path.join(data,'tools'),webroot:path.join(data,'ssl/acme-http01')};
    const selector=path.join(data,'selector.env');
    const lock=path.join(state,'.system-bootstrapper-certificate-lock');
    fs.mkdirSync(state,{recursive:true});
    fs.writeFileSync(path.join(data,'.system-bootstrapper-volume'),'system-bootstrapper-persistence-v1\n');
    const boundary=Error('native Certbot transport reached');
    let calls=0;
    const native={async run(binary,args,{signal}){
      calls++;
      assert.equal(binary,'docker');
      assert.deepEqual(args.slice(0,5),['--host=unix:///var/run/docker.sock','run','--rm','--pull','never']);
      assert(args.includes(command));
      assert(signal instanceof AbortSignal);
      assert(fs.existsSync(lock));
      throw boundary;
    }};
    await assert.rejects(run({base,caAddress:'192.0.2.3',certbotReference:'acme-certbot:under-test',args:[command]},
      {runtimeLayout:'controller',checkout:image,systemRoot:image,paths,selector,native}),error=>error===boundary);
    assert.equal(calls,1);
    assert(!fs.existsSync(selector));
    assert(!fs.existsSync(lock));
  }
  const probe=()=>spawnSync(process.execPath,[entry,'--check-runtime'],{cwd:os.tmpdir(),encoding:'utf8',timeout:10000});
  const ready=probe();
  assert.equal(ready.status,0,ready.error?.message || ready.stderr);
  assert.equal(ready.stdout+ready.stderr,'');
  fs.renameSync(path.join(image,'node_modules/@nestjs/core'),path.join(image,'missing-core'));
  const missing=probe();
  assert.equal(missing.status,1,missing.error?.message);
  assert.equal(missing.stdout,'');
  assert.equal(missing.stderr,'Native ACME host integration failure acme-native-input-runtime-failed\n');
});

test('native cleanup preparation exports exact descriptors directly from the source daemon',t=>{
  const native=require('../e2e/cleanup-native');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cleanup-handoff-contract-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const id='sha256:'+'f'.repeat(64),calls=[];
  const execute=(args)=>{
    const [,operation]=args;calls.push(args);
    if(operation==='pull')return '';
    if(operation==='inspect')return JSON.stringify([{Id:id,Descriptor:{digest:args.at(-1).split('@')[1]}}]);
    if(operation==='save'){fs.writeFileSync(args[3],'fixture');return '';}
    assert.fail('unexpected source-daemon operation '+operation);
  };
  native.validate(native.prepare(directory,execute));
  assert.deepEqual(calls.map(args=>args[1]),['pull','inspect','save','pull','inspect','save']);
  assert.deepEqual(calls.filter(args=>args[1]==='save').map(args=>args.at(-1)),Object.values(native.references()));
  assert.throws(()=>native.prepare(directory,args=>args[1]==='inspect'?JSON.stringify([{Id:id}]):execute(args)),
    /cleanup-native-oci-image-handoff-required/);
});

test('native cleanup verifies the exact owned daemon and socket before loading or running fixtures',async t=>{
  const native=require('../e2e/cleanup-native');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cleanup-driver-contract-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const archive=path.join(directory,'fixture.tar');fs.writeFileSync(archive,'fixture');
  const id='a'.repeat(24),name='system-candidate-'+id,daemon='b'.repeat(64),network='c'.repeat(64),image='sha256:'+'d'.repeat(64);
  const label='com.system-bootstrapper.test-run',daemonImage='docker:dind@sha256:'+'e'.repeat(64),calls=[];
  const evidence={format:'system-cleanup-native-v1',jobEvidence:'isolated-job-state-fixture',repeatedSweeps:3,
    protectedResourcesVerified:true,killedOwnerVerified:true,capacityVerified:true,cliVerified:true,buildCacheVerified:true,postCleanupVerified:true,
    volumeAvailableBytesChange:[-4096,0,4096]};
  const postScratchStorage={scratchRemoved:true,unverifiedScratchRetained:true,
    volume:{before:4096,after:8192,change:4096},snapshot:{before:8192,after:4096,change:-4096}};
  const inspect={Id:daemon,Name:'/'+name,Config:{Image:daemonImage,Labels:{[label]:id},Cmd:[
    '--host=unix:///var/run/docker.sock','--label='+native.marker+'='+id]},State:{Running:true},
    HostConfig:{Privileged:true},NetworkSettings:{Networks:{[name]:{NetworkID:network}}},
    Mounts:[{Type:'volume',Name:name,Destination:'/var/lib/docker'}]};
  const references=Object.values(native.references()),aliases=new Set();
  let internal=false,conflict,wrongDescriptor=false,includePostScratch=false;
  const candidate={id,name,daemon,cleanupOnly:true,resources:[{kind:'container',id:daemon,name},{kind:'volume',id:name,name},{kind:'network',id:network,name}],
    spec:{daemonImage,images:{candidate:{id:image}},cleanupImages:{node:{id:image,archive},buildkit:{id:image,archive}}},
    call:async args=>JSON.stringify([args[0]==='container'?inspect:{Id:network,Labels:{[label]:id},Internal:internal}]),
    inner:async(args,options)=>{
      calls.push(args);
      if(args[0]==='load'){assert.equal(options.inputFile,archive);return '';}
      if(args[0]==='image'){
        if(args[1]==='ls'){
          const alias=args.find(value=>value.startsWith('reference=')).slice('reference='.length);
          if(conflict==='existing')return alias;
          return aliases.has(alias)?alias+(conflict==='duplicate'?'\n'+alias:''):'';
        }
        if(args[1]==='tag'){
          const [,,digest,alias]=args;
          assert(references.some(reference=>reference.endsWith('@'+digest)&&alias===reference.split(':')[0]+':system-cleanup-handoff-'+id));
          aliases.add(alias);return '';
        }
        assert.equal(args[1],'inspect');
        const target=args.at(-1),reference=references.find(reference=>reference===target||reference.endsWith('@'+target));
        assert(reference);
        const digest=reference.split('@')[1];
        return JSON.stringify([{Id:image,Descriptor:{digest:wrongDescriptor?'sha256:'+'0'.repeat(64):digest}}]);
      }
      if(args[0]==='info')return daemon;
      assert.equal(args[0],'run');assert(args.includes('--pull')&&args.includes('never')&&args.includes('none'));
      assert.equal(args.at(-1),daemon);assert.equal(args.at(-2),id);
      assert.deepEqual(args.filter(value=>value.startsWith('type=')),['type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock']);
      return JSON.stringify({...evidence,private:'fixture-token',
        ...(includePostScratch?{postScratchStorage:{...postScratchStorage,private:'fixture-scratch-path',
          volume:{...postScratchStorage.volume,private:'fixture-volume-path'}}}:{})});
    }};
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-network-required/);
  assert.equal(calls.length,0);
  internal=true;inspect.Mounts.push({Type:'bind',Destination:'/outside'});
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-owner-required/);
  assert.equal(calls.length,0);
  inspect.Mounts.pop();
  conflict='existing';
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-image-tag-conflict/);
  assert.deepEqual(calls.map(args=>args[1]),['ls']);
  calls.length=0;conflict=undefined;wrongDescriptor=true;
  await assert.rejects(()=>native.run(candidate),/cleanup-native-exact-image-unavailable/);
  assert(!calls.some(args=>args[1]==='tag'));
  calls.length=0;wrongDescriptor=false;conflict='duplicate';
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-image-tag-conflict/);
  assert(!calls.some(args=>args[0]==='run'));
  calls.length=0;aliases.clear();conflict=undefined;
  await assert.rejects(()=>native.run(candidate),/cleanup-native-evidence-invalid/);
  assert.equal(candidate.evidence,undefined);
  calls.length=0;aliases.clear();includePostScratch=true;
  await native.run(candidate);
  const handoff=['image:ls','load','image:inspect','image:ls','image:tag','image:ls','image:inspect'];
  assert.deepEqual(calls.map(args=>args[0]==='image'?args.slice(0,2).join(':'):args[0]),[...handoff,...handoff,'info','run']);
  assert.deepEqual(candidate.evidence.cleanupNative,{...evidence,postScratchStorage});
  assert.deepEqual(native.sanitize(evidence),evidence,'retained legacy receipts still sanitize');
  assert.equal(native.sanitize({...evidence,repeatedSweeps:2}),undefined);
  for(const invalid of [
    {...postScratchStorage,scratchRemoved:false},
    {...postScratchStorage,unverifiedScratchRetained:false},
    {...postScratchStorage,snapshot:undefined},
    {...postScratchStorage,volume:{...postScratchStorage.volume,after:undefined}},
    {...postScratchStorage,volume:{before:-1,after:0,change:1}},
    {...postScratchStorage,snapshot:{...postScratchStorage.snapshot,change:0}},
  ]){
    assert.equal(native.sanitize({...evidence,postScratchStorage:invalid}),undefined);
  }
});

test('native fixture failure phases publish only fixed diagnostic codes',()=>{
  const {failureCodes}=require('../e2e/cleanup-native');
  const {failureReason}=require('./stage-diagnostics');
  const fixture=fs.readFileSync(path.join(__dirname,'../e2e/cleanup-native-fixture.js'),'utf8');
  const phases=[...fixture.matchAll(/\bphase='([a-z-]+)'/g)].map(([,phase])=>phase);
  assert(phases.includes('create-active-container')&&phases.includes('protected-inventory')&&phases.includes('retain-active-container'));
  for(const phase of phases){
    const code='cleanup-native-proof-'+phase;
    assert.equal(failureCodes[code],code);
    assert.equal(failureReason(code),code);
  }
  assert.notEqual(failureReason('cleanup-native-proof-private-fixture-token'),'cleanup-native-proof-private-fixture-token');
});
