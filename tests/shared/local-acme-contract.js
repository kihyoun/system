'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {spawnSync,spawn}=require('node:child_process');
const {test}=require('node:test');
const acme=require('../e2e/local-acme');
const {Candidate,LABEL}=require('./disposable-candidate');
const {failureReason}=require('./stage-diagnostics');
function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'local-acme-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const archive=path.join(directory,'client.tar');fs.writeFileSync(archive,Buffer.from([0,255,128,10]));
  const images=Object.fromEntries(['pebble','dns','certbot'].map((role,n)=>[role,{reference:acme.PINNED[role],id:'sha256:'+String(n+1).repeat(64)}]));
  Object.assign(images.certbot,{archive,sha256:crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')});
  const spec={acmeImages:images,images:{wizard:{id:'sha256:'+'5'.repeat(64)},candidate:{id:'sha256:'+'6'.repeat(64)}}};
  return {directory,archive,spec};
}
function owners(f,options={}){
  const calls=[],instances=[];
  const original={id:'a'.repeat(24),name:'system-candidate-'+'a'.repeat(24),daemon:'a'.repeat(64),spec:f.spec,deadline:12345,canceled:false,
    stage:async(name,action)=>{calls.push({stage:name});return action();},wait:async action=>{assert(await action());},
    inner:async(args,input)=>{calls.push({inner:args,input});return JSON.stringify({status:200,body:'{}'});}};
  class Owner{
    constructor(spec){this.spec=spec;this.id=String(instances.length+1).repeat(24);this.name='system-candidate-'+this.id;this.resources=[];instances.push(this);}

    report(){calls.push({report:this.id});}

    async create(kind,args){calls.push({create:kind,args});const id=kind==='volume'?this.name:this.id.repeat(2)+'0'.repeat(16);this.resources.push({kind,id,name:this.name});return id;}

    async start(){throw Error('heavy Candidate.start must never be used');}

    async call(args,input){calls.push({args,input});return this.exec(args);}

    exec(args){
      if(args[0]==='image'&&args.at(-1)===f.spec.images.candidate.id)return JSON.stringify({Id:args.at(-1),Config:{}});
      if(args[0]==='image'){const item=Object.values(f.spec.acmeImages).find(image=>image.reference===args.at(-1));return JSON.stringify({Id:item.id,RepoDigests:[item.reference],Config:{Volumes:options.imageVolumes}});}
      if(args[0]==='wait')return '0';
      if(args[0]==='inspect')return JSON.stringify({[instances[0].name]:{IPAddress:'172.29.0.'+(instances.indexOf(this)+2)}});
      if(args[0]==='container'&&args[1]==='ls')return original.daemon;
      if(args[0]==='container'&&args[1]==='inspect')return JSON.stringify([{Id:original.daemon,Name:'/'+original.name,Config:{Labels:{[LABEL]:options.foreign?'foreign':original.id}},NetworkSettings:{Networks:{[instances[0].name]:{}}}}]);
      return '';
    }

    cleanup(){calls.push({cleanup:this.id});return !options.cleanupFailure;}
  }
  const instance=new acme.LocalAcme(original,()=>f.directory,{Owner});
  return {original,instance,calls,instances};
}
test('ACME inputs require exact public pins, a regular verified client archive and the exact fixture trust',t=>{
  const f=fixture(t);assert.equal(acme.validate(f.spec).images.certbot.archive,f.archive);
  for(const role of ['pebble','dns','certbot']){
    const images={...f.spec.acmeImages,[role]:{...f.spec.acmeImages[role],reference:'unreviewed:latest'}};
    assert.throws(()=>acme.validate({...f.spec,acmeImages:images}),/pinned-image/);
  }
  fs.appendFileSync(f.archive,'tampered');assert.throws(()=>acme.validate(f.spec),/archive-identity/);
});
test('ACME client archive symlinks and altered trust certificates are rejected',t=>{
  const f=fixture(t),link=path.join(f.directory,'link.tar');fs.symlinkSync(f.archive,link);
  const images={...f.spec.acmeImages,certbot:{...f.spec.acmeImages.certbot,archive:link}};
  assert.throws(()=>acme.validate({...f.spec,acmeImages:images}),/archive-identity/);
  const trust=path.join(f.directory,'untrusted.pem');fs.writeFileSync(trust,'foreign trust');
  assert.throws(()=>acme.validate(f.spec,trust),/trust-identity/);
});
test('image preparation pulls only declared pinned public inputs and hashes only the explicit client archive',t=>{
  const f=fixture(t),calls=[];
  const images=require('../e2e/prepare-acme-images').prepare(f.directory,{run(args){calls.push(args);if(args[0]==='image')fs.writeFileSync(args[3],Buffer.from([0,255,129]));},
    inspect(reference){return {Id:Object.values(f.spec.acmeImages).find(image=>image.reference===reference).id,RepoDigests:[reference]};}});
  assert.deepEqual(calls.filter(args=>args[0]==='pull').map(args=>args[1]),Object.values(acme.PINNED));
  assert.equal(calls.filter(args=>args[0]==='image').length,1);assert.equal(fs.statSync(images.certbot.archive).mode&0o777,0o600);
  assert.equal(images.certbot.sha256,acme.hashFile(images.certbot.archive));assert(!images.pebble.archive);assert(!images.dns.archive);
});
test('independent CA/DNS owners journal only bounded tiny resources with no public ports, socket or validation bypass',async t=>{
  const f=fixture(t),x=owners(f);await x.instance.start();
  const containers=x.calls.filter(call=>call.create==='container');assert.equal(containers.length,3);
  for(const {args}of containers){
    assert(!args.includes('--privileged'));assert(!args.includes('-p'));assert(!args.includes('--publish'));assert(!args.some(arg=>arg.includes('docker.sock')));
    assert(args.includes('--memory'));assert(args.includes('--pull')&&args.includes('never'));
    assert(!args.some(arg=>arg.includes('PEBBLE_VA_ALWAYS_VALID')));
  }
  const ca=containers.find(call=>call.args.includes(acme.PINNED.pebble)).args;
  const dns=containers.find(call=>call.args.includes(acme.PINNED.dns)).args;
  assert.equal(Number(ca[ca.indexOf('--memory')+1].slice(0,-1))+Number(dns[dns.indexOf('--memory')+1].slice(0,-1)),256);
  assert(ca.includes('PEBBLE_AUTHZREUSE=0'));assert(ca.includes('-dnsserver'));
  const init=containers.find(call=>call.args.includes(f.spec.images.candidate.id)).args;
  assert(init.includes('node'));assert(!init.includes('python'));assert(init.includes('--read-only'));
  assert(init.includes('none'));
  assert.equal(acme.pebbleConfiguration().pebble.httpPort,80);
  assert.equal(acme.pebbleConfiguration().pebble.tlsPort,443);
  assert(x.instances.every(owner=>owner.deadline===x.original.deadline&&owner.spec.fullAcceptance===false));
  x.original.canceled=true;assert(x.instances.every(owner=>owner.canceled));
});
test('bridge attachment proves exact candidate identity before mutation',async t=>{
  const f=fixture(t),x=owners(f,{foreign:true});await x.instance.start();
  await assert.rejects(()=>x.instance.attach(x.original),/foreign-candidate/);
  assert(!x.calls.some(call=>call.args?.[0]==='network'&&call.args?.[1]==='connect'));
});
test('unowned image-declared outer volumes fail before any resource creation',async t=>{
  const f=fixture(t),x=owners(f,{imageVolumes:{'/unexpected-anonymous-volume':{}}});
  await assert.rejects(()=>x.instance.start(),/unowned-image-volume/);
  assert(!x.calls.some(call=>call.create));
});
test('owned bridge attaches both sequential hosts to one retained authority',async t=>{
  const f=fixture(t),x=owners(f);await x.instance.start();
  await x.instance.attach(x.original);
  assert.equal(x.instance.attachments[0],x.original);
  const connection=x.calls.find(call=>call.args?.[0]==='network'&&call.args?.[1]==='connect');
  assert.equal(connection.args[2],x.instances[0].name);assert.equal(connection.args[3],x.original.daemon);
  assert(x.calls.filter(call=>call.create==='network').every(call=>call.args.includes('--internal')));
});
test('cleanup works after cancellation but refuses to detach a foreign daemon',async t=>{
  const f=fixture(t),x=owners(f,{foreign:true});x.instance.attachments.push(x.original);x.original.canceled=true;
  assert.equal(x.instance.cleanup(),false);assert(!x.calls.some(call=>call.cleanup));
  const clean=owners(f);clean.instance.attachments.push(clean.original);clean.original.canceled=true;
  assert.equal(clean.instance.cleanup(),true);
  assert.deepEqual(clean.calls.filter(call=>call.cleanup).map(call=>call.cleanup),clean.instances.map(owner=>owner.id).reverse());
});
test('fixture cleanup failure retains the authority dependencies for targeted recovery',t=>{
  const f=fixture(t),x=owners(f,{cleanupFailure:true});
  assert.equal(x.instance.cleanup(),false);
  assert.equal(x.calls.filter(call=>call.cleanup).length,1);
});
test('native host integration holds the real lease through Certbot hook, private publication and proxy reload',async t=>{
  const f=fixture(t),root=path.join(f.directory,'host'),data=path.join(root,'data'),state=path.join(data,'host/letsencrypt');
  const paths={base:data,parent:root,state,tools:path.join(data,'tools'),webroot:path.join(data,'ssl/acme-http01')};
  for(const directory of [state,paths.tools,paths.webroot,path.join(root,'etc/letsencrypt/live/recovery-fixture')])fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(data,'.system-bootstrapper-volume'),'system-bootstrapper-persistence-v1\n');
  const lineage=path.join(root,'etc/letsencrypt/live/recovery-fixture');
  fs.writeFileSync(path.join(lineage,'fullchain.pem'),'actual-certbot-output');fs.writeFileSync(path.join(lineage,'privkey.pem'),'actual-private-key');
  const lock=path.join(state,'.system-bootstrapper-certificate-lock'),marker=path.join(state,'.fixture-deploy-fired');
  const calls=[];let fail=false,fire=true,obstructRelease=false,certbotError,publishError;
  const native={async run(binary,args,options){
    assert.equal(binary,'docker');assert(fs.existsSync(lock),'native service lease must protect Certbot and deploy hook');calls.push(args);
    assert(options.signal instanceof AbortSignal);
    if(args.includes('run')){
      assert(args.includes('acme-certbot:under-test'));assert(args.includes('REQUESTS_CA_BUNDLE=/fixture-tools/pebble.minica.pem'));
      assert(args.includes(paths.webroot+':'+paths.webroot));assert(args.includes('--deploy-hook'));
      assert(!args.includes('--no-verify-ssl'));assert(!args.includes('--dry-run'));
      if(obstructRelease)fs.writeFileSync(path.join(lock,'retained-owner'),'fixture');
      if(fail)throw certbotError||Error('real-validation-failed');
      if(fire)fs.writeFileSync(marker,'');return 'Certbot completed';
    }
    if(args.includes('inspect'))return 'true';
    assert(args.includes('system_web_1'));if(publishError)throw publishError;return '';
  }};
  const input={base:'/recovered-data/platform',caAddress:'172.29.0.2',certbotReference:'acme-certbot:under-test',args:['renew','--server',acme.DIRECTORY,'--force-renewal']};
  const dependencies={native,systemRoot:root,paths,selector:path.join(f.directory,'selector.env'),checkout:f.directory};
  const {run,runCommand,failureCodes}=require('../e2e/acme-host-runtime');
  await run(input,dependencies);
  const published=path.join(data,'ssl/live/recovery-fixture');assert.equal(fs.readFileSync(path.join(published,'fullchain.pem'),'utf8'),'actual-certbot-output');
  assert.equal(fs.statSync(path.join(published,'privkey.pem')).mode&0o777,0o600);
  assert.deepEqual(calls.slice(-2).map(args=>args.slice(-2)),[['nginx','-t'],['-s','reload']]);
  assert(!fs.existsSync(lock));assert(!fs.existsSync(dependencies.selector));
  fs.writeFileSync(path.join(lineage,'fullchain.pem'),'should-not-publish');fail=true;calls.length=0;
  await assert.rejects(run(input,dependencies),/real-validation-failed/);assert.equal(calls.length,1);assert(!fs.existsSync(lock));assert(!fs.existsSync(marker));
  assert.equal(fs.readFileSync(path.join(published,'fullchain.pem'),'utf8'),'actual-certbot-output');
  fail=false;fire=false;await assert.rejects(run(input,dependencies),/deploy hook did not fire/);assert(!fs.existsSync(lock));
  await assert.rejects(run({...input,base:'/srv/production'},dependencies),/owned-data-root/);
  const x=owners(f);x.instance.caAddress=input.caAddress;let observed;
  x.original.inner=async(args,options)=>{observed={args,options};};
  await x.instance.certbot(x.original,input.base,input.args);
  assert(observed.args.includes('system-candidate:under-test'));assert(observed.args.includes('/system/tests/e2e/acme-host-runtime.js'));assert(!observed.args.includes('/bin/bash'));
  assert.deepEqual(JSON.parse(observed.options.input),input);
  const token='private-synthetic-credential';
  const {ManagedChildFailure}=require('../../apps/bootstrapper/dist/common/runtime/managedChild');
  const managed=(status,kind='nonzero-exit',uncertain=false)=>
    new ManagedChildFailure('docker',status,null,uncertain,undefined,kind,[],undefined,true);
  const diagnose=async(code,status,raw=JSON.stringify(input))=>{
    const result=await runCommand(raw,dependencies);
    assert.equal(result.exitCode,status);
    assert.equal(failureCodes[result.line],code);
    assert.equal(failureReason(code),code);
    assert(!JSON.stringify(result).includes(token));
  };
  assert.deepEqual(observed.options.failureCodes,failureCodes);
  await diagnose('acme-native-input-runtime-failed',1,'{'+token);
  await diagnose('acme-native-deploy-marker-failed',1);
  fs.writeFileSync(path.join(lineage,'fullchain.pem'),'actual-certbot-output');
  fire=true;fail=true;certbotError=managed(1);
  await diagnose('acme-native-certbot-refused',1);
  certbotError=managed(125);
  await diagnose('acme-native-certbot-invocation-failed',125);
  certbotError=managed(1,'timeout',true);
  await diagnose('acme-native-outcome-unconfirmed',1);
  certbotError=managed(1,'cancelled',true);
  await diagnose('canceled-or-overall-timeout',1);
  certbotError=Error(token);
  await diagnose('acme-native-certbot-invocation-failed',1);
  fail=false;publishError=Error(token);
  await diagnose('acme-native-publish-reload-failed',1);
  publishError=undefined;
  assert.equal(await runCommand(JSON.stringify(input),dependencies),undefined);
  assert(!fs.existsSync(lock));assert(!fs.existsSync(dependencies.selector));
  obstructRelease=true;
  for(const [fault,diagnostic,exit] of [
    [managed(1),'acme-native-outcome-unconfirmed',1],
    [managed(125),'acme-native-outcome-unconfirmed',125],
    [managed(1,'cancelled',true),'canceled-or-overall-timeout',1],
    [undefined,'acme-native-outcome-unconfirmed',1],
  ]){
    certbotError=fault;fail=Boolean(fault);
    await diagnose(diagnostic,exit);
    assert.equal(fs.readFileSync(path.join(lock,'retained-owner'),'utf8'),'fixture');
    fs.unlinkSync(path.join(lock,'retained-owner'));
    fs.rmdirSync(lock);
  }
});
test('candidate ACME transport accepts only a complete fixed marker on confirmed process failure',async t=>{
  const f=fixture(t),x=owners(f),bin=path.join(f.directory,'bin');
  fs.mkdirSync(bin);
  const executable=path.join(bin,'docker');
  const originalPath=process.env.PATH;
  process.env.PATH=bin+path.delimiter+originalPath;
  t.after(()=>{process.env.PATH=originalPath;});
  const candidate=new Candidate({
    example:fs.readFileSync(path.join(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8'),
    daemonImage:'docker:fixture@sha256:'+'b'.repeat(64),
    images:Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map((role,index)=>
      [role,{id:'sha256:'+String(index+1).repeat(64),archive:f.archive}])),
  });
  candidate.daemon='a'.repeat(64);
  x.instance.caAddress='172.29.0.2';
  const call=()=>x.instance.certbot(candidate,'/candidate-data/platform',['certonly']);
  const marker='Native ACME host integration failure acme-native-input-runtime-failed';
  const privateOutput='private-synthetic-certificate-output';
  const install=(line,command)=>fs.writeFileSync(executable,
    '#!/bin/sh\nprintf "%s\\n" "'+privateOutput+'" >&2\nprintf "%s\\n" "'+line+'" >&2\n'+command+'\n',{mode:0o700});
  install(marker,'exit 125');
  await assert.rejects(call,error=>error.message==='acme-native-input-runtime-failed'&&error.exitCode===125&&
    !String(error).includes(privateOutput)&&!JSON.stringify(error).includes(privateOutput));
  install(marker+' '+privateOutput,'exit 1');
  await assert.rejects(call,error=>error.message==='docker-exec-failed'&&error.exitCode===1);
  const execute=candidate.exec;
  candidate.exec=(args,options)=>execute(args,{...options,timeout:100});
  install(marker,'while :; do :; done');
  await assert.rejects(call,error=>error.message==='docker-exec-failed'&&error.systemCode==='ETIMEDOUT'&&
    error.exitCode===undefined);
});

test('negative HTTP validation must fail before real renewal can establish evidence',async t=>{
  const f=fixture(t),x=owners(f),events=[];
  const expected={account:'pebble/dir/account',keyHash:'private-key-fingerprint',serial:'AA',certificateHash:'before'};
  x.instance.attach=async()=> '172.29.0.4';x.instance.prepareClient=async()=>{};
  let identities=0;x.instance.identity=async()=>++identities===1?expected:{...expected,serial:'BB',certificateHash:'after'};
  x.instance.certbot=async(_candidate,base,args)=>{
    assert.equal(base,'/recovered-data/platform');
    assert.deepEqual(args,['renew','--server','https://pebble:14000/dir','--non-interactive','--force-renewal','--no-random-sleep-on-renew','--cert-name','recovery-fixture']);
    events.push('renew');if(events.length===1)throw Object.assign(Error('acme-native-certbot-refused'),{exitCode:1});
  };
  const candidate={stage:async(_name,action)=>action(),wait:async action=>{assert(await action());},evidence:{recovery:{acmeRenewalVerified:false}},inner:async(args,input)=>{
    if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
    return JSON.stringify({status:200,body:'<html>renewed</html>',serial:'BB'});
  }};
  let aliasChecks=0;
  x.instance.verifyAliases=async(actual,connection)=>{
    assert.equal(actual,candidate);assert.deepEqual(connection,{certificate:acme.ISSUANCE_CA,serial:'BB'});aliasChecks++;
  };
  await x.instance.renew(candidate,expected);assert.equal(events.length,2);assert(candidate.acmeRenewalVerified);assert(candidate.evidence.recovery.acmeRenewalVerified);
  assert.equal(aliasChecks,1,'the freshly served alias certificate and redirects are required renewal evidence');
  for(const reason of ['docker-exec-failed','acme-native-input-runtime-failed','acme-native-deploy-marker-failed',
    'acme-native-publish-reload-failed','acme-native-outcome-unconfirmed','canceled-or-overall-timeout']){
    const failed=Object.assign(Error(reason),{exitCode:1});let attempts=0;
    x.instance.certbot=async()=>{attempts++;throw failed;};
    identities=0;candidate.acmeRenewalVerified=false;
    await assert.rejects(()=>x.instance.renew(candidate,expected),error=>error===failed);
    assert.equal(attempts,1);
    assert.equal(candidate.acmeRenewalVerified,false);
  }
  const originalFailure=Object.assign(Error('candidate-overall-timeout'),{systemCode:'ETIMEDOUT',noRetry:true});
  const originalInner=candidate.inner;
  let restoreAttempted=false;identities=0;
  x.instance.certbot=async()=>{throw originalFailure;};
  const restoreFailed={...candidate,inner:async(args,options)=>{
    if(JSON.parse(options?.input||'{}').body?.ip==='172.29.0.4'){
      restoreAttempted=true;return JSON.stringify({status:503});
    }
    return originalInner(args,options);
  }};
  await assert.rejects(()=>x.instance.renew(restoreFailed,expected),error=>
    error instanceof AggregateError&&error.cause===originalFailure&&error.message===originalFailure.message&&
    error.systemCode==='ETIMEDOUT'&&error.noRetry===true&&
    error.errors[1].message==='acme-validation-target-restore-failed');
  assert(restoreAttempted);
  x.instance.certbot=async()=>{};identities=0;candidate.acmeRenewalVerified=false;
  await assert.rejects(()=>x.instance.renew(candidate,expected),/validation-bypass/);assert.equal(candidate.acmeRenewalVerified,false);
  identities=0;let attempt=0;
  x.instance.certbot=async()=>{if(++attempt===1)throw Object.assign(Error('acme-native-certbot-refused'),{exitCode:1});};
  const stale={...candidate,acmeRenewalVerified:false,wait:async action=>{if(!await action())throw Error('fresh-certificate-not-served');},inner:async(args,input)=>{
    if(args[0]==='inspect')return JSON.stringify({bridge:{Gateway:'127.0.0.1'}});
    return JSON.stringify({status:200,body:'<html>old certificate</html>',serial:'AA'});
  }};
  await assert.rejects(()=>x.instance.renew(stale,expected),/fresh-certificate-not-served/);assert.equal(stale.acmeRenewalVerified,false);
  assert.equal(aliasChecks,1,'a stale Wizard certificate cannot reach alias acceptance');
  attempt=0;identities=0;candidate.acmeRenewalVerified=false;candidate.evidence.recovery.acmeRenewalVerified=false;
  x.instance.verifyAliases=async()=>{throw Error('canonical-alias-redirect-failed');};
  await assert.rejects(()=>x.instance.renew(candidate,expected),/canonical-alias-redirect-failed/);
  assert.equal(candidate.acmeRenewalVerified,false);assert.equal(candidate.evidence.recovery.acmeRenewalVerified,false);
});
test('initial issuance exposes fixed subphases and stops at the exact failing operation',async t=>{
  const phases=['acme-initial-authority-attach','acme-initial-client-prepare','acme-initial-proxy-reload',
    'acme-initial-certbot-issuance','acme-initial-root-certificate','acme-initial-issued-identity'];
  for(const failed of [undefined,...phases]){
    const f=fixture(t),x=owners(f),started=[],failures=[];
    const fault=phase=>{if(failed===phase)throw Object.assign(Error('docker-exec-failed'),{exitCode:1});};
    x.original.stage=async(name,action)=>{
      started.push(name);
      try{return await action();}catch(error){failures.push(name);throw error;}
    };
    x.instance.attach=async()=>fault(phases[0]);x.instance.prepareClient=async()=>fault(phases[1]);
    x.instance.certbot=async(_candidate,base,args)=>{
      assert.equal(base,'/candidate-data/platform');
      const domains=args.flatMap((arg,index)=>arg==='-d'?[args[index+1]]:[]);
      assert.deepEqual(domains,['wizard.candidate.test','sync.candidate.test',require('../e2e/recovery').WIZARD_ALIAS,...require('../e2e/application-routing').certificateHosts]);
      fault(phases[3]);
    };
    x.instance.identity=async()=>{fault(phases[5]);return {serial:'fixture-issued'};};
    x.original.inner=async args=>{
      if(args[1]==='-w'){fault(phases[2]);return '';}
      fault(phases[4]);
      return JSON.stringify({status:200,body:'-----BEGIN CERTIFICATE-----\nfixture-public-root\n-----END CERTIFICATE-----'});
    };
    if(failed){
      await assert.rejects(()=>x.instance.issue(x.original),error=>error.message==='docker-exec-failed'&&error.exitCode===1);
      assert.deepEqual(started,['acme-initial-webroot-issuance',...phases.slice(0,phases.indexOf(failed)+1)]);
      assert.deepEqual(failures,[failed,'acme-initial-webroot-issuance']);
    }else{
      assert.deepEqual(await x.instance.issue(x.original),{serial:'fixture-issued'});
      assert.deepEqual(started,['acme-initial-webroot-issuance',...phases]);assert.deepEqual(failures,[]);
    }
  }
});
test('the independent authority HTTPS client validates its trust and SNI without a bypass',async t=>{
  const f=fixture(t),https=require('node:https'),cert=path.join(f.directory,'cert.pem'),key=path.join(f.directory,'key.pem');
  const wrong=path.join(f.directory,'wrong.pem'),wrongKey=path.join(f.directory,'wrong.key');
  for(const [certificate,privateKey]of [[cert,key],[wrong,wrongKey]]){
    const result=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=pebble','-addext','subjectAltName=DNS:pebble','-keyout',privateKey,'-out',certificate],{stdio:'ignore'});assert.equal(result.status,0);
  }
  const server=https.createServer({cert:fs.readFileSync(cert),key:fs.readFileSync(key)},(req,res)=>{assert.equal(req.socket.servername,'pebble');assert.equal(req.headers['user-agent'],'system-bootstrapper-local-acme-test');res.end('{}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const candidate={inner:async(args,options)=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['-e',args.at(-1)],{stdio:['pipe','pipe','pipe']});let output='';child.stdout.on('data',part=>output+=part);child.stderr.resume();
    child.on('error',reject);child.on('close',code=>code===0?resolve(output):reject(Error('authority-TLS-rejected')));child.stdin.end(options.input);
  })};
  const url='https://pebble:'+server.address().port+'/dir';
  assert.equal((await acme.request(candidate,url,{trust:fs.readFileSync(cert,'utf8'),address:'127.0.0.1'})).status,200);
  await assert.rejects(()=>acme.request(candidate,url,{trust:fs.readFileSync(wrong,'utf8'),address:'127.0.0.1'}),/TLS-rejected/);
});
