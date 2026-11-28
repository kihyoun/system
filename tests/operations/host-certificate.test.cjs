const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {HostCertificateService,rebindRenewal}=require('../../apps/bootstrapper/dist/modules/host-bootstrap/certificate.service');
const {ManagedChildFailure}=require('../../apps/bootstrapper/dist/common/runtime/managedChild');
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'host-cert-'));const data=path.join(root,'data');fs.mkdirSync(path.join(data,'host/letsencrypt'),{recursive:true});fs.mkdirSync(path.join(data,'ssl'),{recursive:true});fs.writeFileSync(path.join(data,'.system-bootstrapper-volume'),'system-bootstrapper-persistence-v1\n');const env={PERSISTENCE_MODE:'local',PERSISTENT_MOUNT:'/',PERSISTENT_DIR:data};fs.mkdirSync(path.join(root,'etc/system-bootstrapper'),{recursive:true});fs.writeFileSync(path.join(root,'etc/system-bootstrapper/persistence.env'),Object.entries(env).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o600});return {root,data,env};}
function runner(env,callback){return {async run(binary,args,options){assert.notEqual(binary,'bash');return callback(binary,args,options);}};}
test('renewal holds shared lease during child, refuses concurrent owner and releases on failure',async()=>{
 const f=fixture(),lock=path.join(f.data,'host/letsencrypt/.system-bootstrapper-certificate-lock');
 try{
  const service=new HostCertificateService(runner(f.env,async binary=>{assert.equal(binary,'/usr/bin/certbot');assert(fs.existsSync(lock));throw Error('renewal failed');}),f.root);
  await assert.rejects(service.renew(f.root,['renew'],f.env),/renewal failed/);assert(!fs.existsSync(lock));
  fs.mkdirSync(lock);await assert.rejects(service.renew(f.root,['renew'],f.env),/EEXIST/);assert(fs.existsSync(lock));
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('renewal retains its lease until native Certbot termination is confirmed',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lock=path.join(f.data,'host/letsencrypt/.system-bootstrapper-certificate-lock');
 const unconfirmed=new ManagedChildFailure('/usr/bin/certbot',null,null,true,undefined,'timeout',
   ['leader-exit-unconfirmed'],undefined,true);
 assert.equal(unconfirmed.terminationConfirmed(),false);
 let acquired,calls=0;
 const service=new HostCertificateService(runner(f.env,async binary=>{
  assert.equal(binary,'/usr/bin/certbot');
  acquired=fs.lstatSync(lock,{bigint:true});
  calls++;
  throw unconfirmed;
 }),f.root);

 await assert.rejects(service.renew(f.root,['renew'],f.env),error=>error===unconfirmed);
 const retained=fs.lstatSync(lock,{bigint:true});
 assert.equal(retained.ino,acquired.ino);
 assert.equal(retained.dev,acquired.dev);
 await assert.rejects(service.renew(f.root,['renew'],f.env),{code:'EEXIST'});
 assert.equal(calls,1);
});

test('renewal releases its original lease after success or a confirmed native failure',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lock=path.join(f.data,'host/letsencrypt/.system-bootstrapper-certificate-lock');
 for(const [status,kind,uncertain] of [[0,undefined,false],[7,'nonzero-exit',false],[null,'timeout',true]]){
  const failure=kind&&new ManagedChildFailure('/usr/bin/certbot',status,null,uncertain,undefined,kind,[],undefined,true);
  const service=new HostCertificateService(runner(f.env,async binary=>{
   assert.equal(binary,'/usr/bin/certbot');
   assert.equal(fs.lstatSync(lock).mode&0o777,0o700);
   if(failure)throw failure;
   return 'fixture-renewed';
  }),f.root);

  if(failure){
   assert.equal(failure.terminationConfirmed(),true);
   await assert.rejects(service.renew(f.root,['renew'],f.env),error=>error===failure);
  }else{
   assert.equal(await service.renew(f.root,['renew'],f.env),'fixture-renewed');
  }
  assert.equal(fs.lstatSync(lock,{throwIfNoEntry:false}),undefined);
 }
});

test('renewal preserves the Certbot primary and safe cleanup evidence for a nonempty lease',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lock=path.join(f.data,'host/letsencrypt/.system-bootstrapper-certificate-lock');
 const owner=path.join(lock,'unexpected-holder-file');
 const primary=new ManagedChildFailure('/usr/bin/certbot',7,null,false,undefined,'nonzero-exit',[],undefined,true);
 const service=new HostCertificateService(runner(f.env,async()=>{
  fs.writeFileSync(owner,'fixture-owner',{mode:0o600});
  throw primary;
 }),f.root);

 await assert.rejects(service.renew(f.root,['renew'],f.env),error=>
  error instanceof AggregateError&&error.cause===primary&&error.errors[0]===primary&&
  error.message==='certificate-renewal-and-lease-cleanup-failed'&&
  error.errors[1].message==='certificate-lease-cleanup-failed'&&
  !String(error.errors[1]).includes(lock));
 assert.equal(fs.readFileSync(owner,'utf8'),'fixture-owner');
 await assert.rejects(service.renew(f.root,['renew'],f.env),{code:'EEXIST'});
});

test('system-certbot reports the confirmed primary exit when lease cleanup also fails',
 {skip:process.geteuid?.()!==0&&'the installed host entry point requires root'},t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'certificate-cli-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const alias=path.join(root,'system-certbot'),preload=path.join(root,'failure.cjs');
 const entry=require.resolve('../../apps/bootstrapper/dist/modules/host-bootstrap/entry');
 const service=require.resolve('../../apps/bootstrapper/dist/modules/host-bootstrap/certificate.service');
 const processModule=require.resolve('../../apps/bootstrapper/dist/common/runtime/process');
 fs.symlinkSync(entry,alias);
 fs.writeFileSync(preload,`
  const {HostCertificateService}=require(${JSON.stringify(service)});
  const {ProcessFailure}=require(${JSON.stringify(processModule)});
  HostCertificateService.prototype.renew=async()=>{
   const primary=new ProcessFailure('/usr/bin/certbot',7,null,false);
   throw new AggregateError([primary, Error('synthetic-private-cleanup-detail')],
    'certificate-renewal-and-lease-cleanup-failed',{cause:primary});
  };
 `);
 const result=spawnSync(process.execPath,['--require',preload,alias,'renew'],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,1);
 const [message,detail]=result.stderr.trim().split('\n');
 assert.equal(message,'certificate-renewal-and-lease-cleanup-failed');
 const report=JSON.parse(detail);
 assert.equal(report.stage,'certificate-renewal');
 assert.equal(report.status,7);
 assert.equal(report.reason,'nonzero-exit');
 assert(!result.stderr.includes('synthetic-private-cleanup-detail'));
});

test('renewal does not release another holder at the original lease path',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lock=path.join(f.data,'host/letsencrypt/.system-bootstrapper-certificate-lock');
 const renamed=lock+'.acquired';
 let original,replacement;
 const service=new HostCertificateService(runner(f.env,async()=>{
  original=fs.lstatSync(lock,{bigint:true}).ino;
  fs.renameSync(lock,renamed);
  fs.mkdirSync(lock,{mode:0o700});
  replacement=fs.lstatSync(lock,{bigint:true}).ino;
  assert.notEqual(replacement,original);
  return 'fixture-renewed';
 }),f.root);

 await assert.rejects(service.renew(f.root,['renew'],f.env),{message:'certificate-lease-owner-changed'});
 assert.equal(fs.lstatSync(lock,{bigint:true}).ino,replacement);
 assert.equal(fs.lstatSync(renamed,{bigint:true}).ino,original);
});

test('certificate publication retains private key mode and refuses destination escape before writes',async()=>{
 const f=fixture();try{
  const lineage=path.join(f.root,'etc/letsencrypt/live/example.test');fs.mkdirSync(lineage,{recursive:true});fs.writeFileSync(path.join(lineage,'fullchain.pem'),'cert');fs.writeFileSync(path.join(lineage,'privkey.pem'),'private');f.env.RENEWED_LINEAGE=lineage;
  const service=new HostCertificateService(runner(f.env,async()=> 'false'),f.root);
  await service.publish(f.root,f.env);const target=path.join(f.data,'ssl/live/example.test');assert.equal(fs.statSync(path.join(target,'privkey.pem')).mode&0o777,0o600);
  fs.rmSync(path.join(f.data,'ssl/live'),{recursive:true});const outside=path.join(f.root,'outside');fs.mkdirSync(outside);fs.symlinkSync(outside,path.join(f.data,'ssl/live'));
  await assert.rejects(service.publish(f.root,f.env),/escape/);assert.deepEqual(fs.readdirSync(outside),[]);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('publication copies the certificate before proxy startup and reloads only a running proxy',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lineage=path.join(f.root,'etc/letsencrypt/live/example.test');
 fs.mkdirSync(lineage,{recursive:true});
 fs.writeFileSync(path.join(lineage,'fullchain.pem'),'synthetic certificate');
 fs.writeFileSync(path.join(lineage,'privkey.pem'),'synthetic private file');
 f.env.RENEWED_LINEAGE=lineage;
 const target=path.join(f.data,'ssl/live/example.test');
 const missing=new ManagedChildFailure('docker',1,null,false,undefined,'nonzero-exit',[],undefined,true);
 const inspect=['--host=unix:///var/run/docker.sock','inspect','--type=container','--format','{{with index . "State"}}{{json (index . "Running")}}{{else}}null{{end}}','system_web_1'];
 const list=['--host=unix:///var/run/docker.sock','container','ls','--all','--filter',
  'name=^/system_web_1$','--format','{{.ID}}'];
 for(const state of ['true','false','absent']){
  const actions=[];
  const service=new HostCertificateService(runner(f.env,async(binary,args)=>{
   assert.equal(binary,'docker');actions.push(args);
   assert.equal(fs.readFileSync(path.join(target,'fullchain.pem'),'utf8'),'synthetic certificate');
   if(args[1]==='inspect'){
    if(state==='absent')throw missing;
    return state+'\n';
   }
   return '';
  }),f.root);
  await service.publish(f.root,f.env);
  assert.equal(fs.statSync(path.join(target,'privkey.pem')).mode&0o777,0o600);
  assert.deepEqual(actions,state==='true'?[
   inspect,
   ['--host=unix:///var/run/docker.sock','exec','system_web_1','nginx','-t'],
   ['--host=unix:///var/run/docker.sock','exec','system_web_1','nginx','-s','reload'],
  ]:state==='absent'?[inspect,list]:[inspect]);
 }
});

test('publication reports an unknown Docker observation or cancellation without claiming reload',async t=>{
 const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
 const lineage=path.join(f.root,'etc/letsencrypt/live/example.test');
 fs.mkdirSync(lineage,{recursive:true});
 fs.writeFileSync(path.join(lineage,'fullchain.pem'),'synthetic certificate');
 fs.writeFileSync(path.join(lineage,'privkey.pem'),'synthetic private file');
 f.env.RENEWED_LINEAGE=lineage;
 const settled=new ManagedChildFailure('docker',1,null,false,undefined,'nonzero-exit',[],undefined,true);
 const uncertain=new ManagedChildFailure('docker',null,null,true,undefined,'timeout',
  ['leader-exit-unconfirmed'],undefined,true);
 const canceled=new ManagedChildFailure('docker',null,'SIGTERM',true,undefined,'cancelled',[],undefined,true);
 const invalid='synthetic-private-output';
 const invalidInspection={message:'certificate-proxy-inspection-invalid'};
 const cases=[
  {inspect:invalid,expected:invalidInspection},
  {inspect:'',expected:invalidInspection},
  {inspect:settled,list:settled,expected:settled,usesList:true},
  {inspect:settled,list:invalid,expected:settled,usesList:true},
  {inspect:settled,list:'  \n',expected:settled,usesList:true},
  {inspect:settled,list:'a'.repeat(64),expected:settled,usesList:true},
  {inspect:settled,list:uncertain,expected:uncertain,usesList:true},
  {inspect:uncertain,expected:uncertain},
  {inspect:canceled,expected:canceled},
  {inspect:settled,list:canceled,expected:canceled,usesList:true},
 ];
 for(const item of cases){
  const abort=new AbortController(),actions=[];
  const service=new HostCertificateService(runner(f.env,async(binary,args,options)=>{
   assert.equal(binary,'docker');assert.equal(options.signal,abort.signal);
   const operation=args[1];
   actions.push(operation);
   const result=operation==='inspect'?item.inspect:item.list;
   if(result===canceled)abort.abort();
   if(result instanceof Error)throw result;
   return result;
  }),f.root);
  await assert.rejects(service.publish(f.root,f.env,abort.signal),error=>
   item.expected instanceof Error?error===item.expected:error.message===item.expected.message);
  assert.deepEqual(actions,item.usesList?['inspect','container']:['inspect']);
 }
});

test('renewal rebind changes only webroot authenticator mappings and leaves other sections',t=>{
 const input='authenticator = webroot\nwebroot_path = /old,\n[[webroot_map]]\nexample.test = /old\n[other]\noption = /retain\n';
 assert.equal(rebindRenewal(input,'/new'),input.replaceAll('/old','/new'));
 assert.equal(rebindRenewal(input.replace('authenticator = webroot','authenticator = dns'),' /bad'.trim()),input.replace('authenticator = webroot','authenticator = dns'));
 assert.throws(()=>rebindRenewal(input,'/bad\npath'),/Invalid/);
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'renewal-files-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 fs.writeFileSync(path.join(directory,'web.conf'),input,{mode:0o600});
 fs.writeFileSync(path.join(directory,'dns.conf'),input.replace('authenticator = webroot','authenticator = dns'));
 fs.writeFileSync(path.join(directory,'ignore.txt'),input);
 new HostCertificateService().rebind(directory,'/recovered/ssl/acme-http01');
 assert.equal(fs.readFileSync(path.join(directory,'web.conf'),'utf8'),input.replaceAll('/old','/recovered/ssl/acme-http01'));
 assert.equal(fs.statSync(path.join(directory,'web.conf')).mode&0o777,0o600);
 assert.equal(fs.readFileSync(path.join(directory,'dns.conf'),'utf8'),input.replace('authenticator = webroot','authenticator = dns'));
 assert.equal(fs.readFileSync(path.join(directory,'ignore.txt'),'utf8'),input);
});
