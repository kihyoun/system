'use strict';
const assert=require('assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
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

test('native cleanup handoff saves exact OCI descriptors and removes only its temporary tag',t=>{
  const native=require('../e2e/cleanup-native');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'cleanup-handoff-contract-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const id='sha256:'+'f'.repeat(64),calls=[],tags=new Map();
  const execute=(args)=>{
    const [,operation]=args;calls.push(args);
    if(operation==='pull')return '';
    if(operation==='tag'){tags.set(args[3],args[2]);return '';}
    if(operation==='ls')return tags.has(args[4].slice('reference='.length))?id:'';
    if(operation==='inspect')return args[3]==='{{.Id}}'?id:(tags.get(args[4])||args[4]).split('@')[1];
    if(operation==='save'){fs.writeFileSync(args[3],'fixture');return '';}
    assert.equal(operation,'rm');assert.equal(args[2],'--no-prune');assert(tags.delete(args[3]));return '';
  };
  native.validate(native.prepare(directory,execute));
  assert.equal(tags.size,0);
  assert.equal(calls.filter(args=>args[1]==='save').length,2);
  assert.throws(()=>native.prepare(directory,args=>args[1]==='inspect'&&args[3].includes('.Descriptor')?'':execute(args)),
    /cleanup-native-oci-image-handoff-required/);
  assert.equal(tags.size,0);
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
  const inspect={Id:daemon,Name:'/'+name,Config:{Image:daemonImage,Labels:{[label]:id},Cmd:[
    '--host=unix:///var/run/docker.sock','--label='+native.marker+'='+id]},State:{Running:true},
    HostConfig:{Privileged:true},NetworkSettings:{Networks:{[name]:{NetworkID:network}}},
    Mounts:[{Type:'volume',Name:name,Destination:'/var/lib/docker'}]};
  let internal=false;
  const candidate={id,name,daemon,cleanupOnly:true,resources:[{kind:'container',id:daemon,name},{kind:'volume',id:name,name},{kind:'network',id:network,name}],
    spec:{daemonImage,images:{candidate:{id:image}},cleanupImages:{node:{id:image,archive},buildkit:{id:image,archive}}},
    call:async args=>JSON.stringify([args[0]==='container'?inspect:{Id:network,Labels:{[label]:id},Internal:internal}]),
    inner:async(args,options)=>{
      calls.push(args);
      if(args[0]==='load'){assert.equal(options.inputFile,archive);return '';}
      if(args[0]==='image'){assert(Object.values(native.references()).includes(args.at(-1)));return image;}
      if(args[0]==='info')return daemon;
      assert.equal(args[0],'run');assert(args.includes('--pull')&&args.includes('never')&&args.includes('none'));
      assert.equal(args.at(-1),daemon);assert.equal(args.at(-2),id);
      assert.deepEqual(args.filter(value=>value.startsWith('type=')),['type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock']);
      return JSON.stringify({...evidence,private:'fixture-token'});
    }};
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-network-required/);
  assert.equal(calls.length,0);
  internal=true;inspect.Mounts.push({Type:'bind',Destination:'/outside'});
  await assert.rejects(()=>native.run(candidate),/cleanup-native-private-owner-required/);
  assert.equal(calls.length,0);
  inspect.Mounts.pop();
  await native.run(candidate);
  assert.deepEqual(calls.map(args=>args[0]),['load','image','load','image','info','run']);
  assert.deepEqual(candidate.evidence.cleanupNative,evidence);
  assert.equal(native.sanitize({...evidence,repeatedSweeps:2}),undefined);
});
