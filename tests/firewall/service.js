'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const source='../../apps/bootstrapper/dist/modules/firewall/';
const {FirewallService}=require(source+'firewall.service');
const {defaultFirewallState}=require(source+'state');
const {defaultPolicy}=require(source+'policy');
const {parseFail2Ban}=require(source+'layers');

function fixture() {
  let stored=defaultFirewallState(), present=false, failed=false;
  const applied=[],banMap=new Map(),jails=new Map(),removed=[];
  let milliseconds=Date.parse('2026-11-01T00:00:00.000Z');
  let self=['192.0.2.11','2001:db8::11'];
  const store={
    state:'/fictional/private-state',
    locked(callback){return callback();},
    read(){return structuredClone(stored);},
    write(state){stored=structuredClone(state);},
  };
  const view=()=>({present,packets:3,blocked:['192.0.2.40','192.0.2.42'],bans:[...banMap.values()]});
  const kernel={
    inspect:view,
    apply(transaction){applied.push(transaction);present=true;},
    ban(address,seconds){banMap.set(address,{address,createdAt:new Date(milliseconds).toISOString(),
      expiresAt:new Date(milliseconds+seconds*1000).toISOString()});},
    unban(address){removed.push(address);banMap.delete(address);},
  };
  const layers={
    status(){return {ufw:'active',fail2ban:'active'};},
    verifyCompatible(){},
    apply(){if(failed){failed=false;throw Error('fixture-layer-failure');}},
    syncJails(){},
    bans(){return [...jails.values()];},
    unban(address){jails.delete(address);},
  };
  const discovery={discover(){return {network:{interfaces:['edge0'],self},resolved:[]};}};
  const journal={read(){return {events:[]};}};
  const service=new FirewallService(store,kernel,discovery,layers,journal,()=>milliseconds);
  return {service,store,kernel,applied,jails,removed,time:()=>milliseconds,
    run(operation,input,origin){return service.execute(operation,input,origin);},
    delay(by){milliseconds+=by;},
    failLayer(){failed=true;},
    setSelf(addresses){self=addresses;},
    reboot(){present=false;banMap.clear();},
  };
}

test('configuration stages offline and rolls back a failed supporting layer without resetting saved bans',()=>{
  const f=fixture();
  assert.equal(f.run('verify').policy.banSeconds,604800);
  assert.equal(f.applied.length,0);
  f.run('apply');
  const original=f.run('ban',{address:'192.0.2.20'});
  const before=f.applied.length;
  f.run('set',{banSeconds:3600});
  assert.equal(f.applied.length,before);
  f.failLayer();
  assert.throws(()=>f.run('apply'),/fixture-layer-failure/);
  assert.equal(f.run('show').active.banSeconds,604800);
  assert.equal(f.run('show').desired.banSeconds,3600);
  assert.equal(f.run('banned')[0].expiresAt,original.expiresAt);
  f.run('apply');
  f.delay(60000);
  f.reboot();
  f.service.refresh();
  assert(f.applied.at(-1).includes('192.0.2.20 timeout 604740s'));
});

test('an authoritative whitelist or new self identity reconciles all active ban sources',()=>{
  const f=fixture();
  f.run('apply');
  const iso=(ms)=>new Date(ms).toISOString();
  f.kernel.ban('198.51.100.1',7200);
  f.jails.set('198.51.100.1',{address:'198.51.100.1',createdAt:iso(f.time()),
    expiresAt:iso(f.time()+7200000),source:'fail2ban',reason:'ssh-authentication'});
  f.service.refresh();
  assert.equal(f.run('banned').length,1,'distinct layers should report one IP');
  assert.equal(f.run('stats').historicalBanEvents,1);
  f.run('allow',{network:'198.51.100.0/24',description:'office'},{web:true});
  assert.equal(f.run('banned').length,0);
  assert.equal(f.jails.size,0);
  assert.deepEqual(f.removed,['198.51.100.1']);
  assert.throws(()=>f.run('ban',{address:'198.51.100.99'}),/firewall-address-is-exempt/);
  f.run('ban',{address:'192.0.2.20'});
  f.setSelf(['192.0.2.20','2001:db8::11']);
  f.service.refresh();
  assert.equal(f.run('banned').length,0);
  assert.throws(()=>f.run('ban',{address:'192.0.2.20'}),/firewall-address-is-exempt/);
  assert.equal(f.run('logs',{kind:'manual-ban',address:'192.0.2.20'}).length,1);
});

test('native Fail2Ban rows bind an absolute, original expiry',()=>{
  const bans=parseFail2Ban('192.0.2.47 \t2026-11-01 15:00:00 + 604800 = 2026-11-08 15:00:00');
  assert.equal(bans[0].expiresAt,'2026-11-08T15:00:00.000Z');
  assert.throws(()=>parseFail2Ban('192.0.2.47'),/expiry-unknown/);
});

test('real CLI verification validates candidate policy without selecting any live host',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'firewall-verify-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'firewall.json');
  fs.writeFileSync(file,JSON.stringify(defaultPolicy()));
  const cli=path.resolve(__dirname,'../../apps/bootstrapper/dist/cli/main.js');
  const value=JSON.parse(execFileSync(process.execPath,[cli,'firewall','verify','--file',file],
    {encoding:'utf8',env:{PATH:'/nonexistent'}}));
  assert.equal(value.valid,true);
  assert.match(value.sha256,/^[a-f0-9]{64}$/);
});
