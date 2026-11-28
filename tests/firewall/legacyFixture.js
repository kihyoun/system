'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const installed=path.join(__dirname,'../../dist/modules/firewall');
const native=fs.existsSync(path.join(installed,'kernel.js'))?installed+'/':'../../apps/bootstrapper/dist/modules/firewall/';
const {FirewallLegacyMigration}=require(native+'legacyMigration');
const {FirewallStore}=require(native+'state');
const {firewallTable}=require(native+'rules');

const clockStart=Date.parse('2026-01-01T00:00:00.000Z');
const timedBan='192.0.2.22', shortBan='192.0.2.23';
const timedExpiries={[timedBan]:60,[shortBan]:10};

function migrationFixture({kernel,network,rules,legacyJail=false,timing}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'firewall-migration-'));
  const source=path.join(root,'etc/nftables.d/portguard.conf');
  const unit=path.join(root,'etc/systemd/system/portguard.service');
  const jail=path.join(root,'etc/fail2ban/jail.d/zzz-portguard.local');
  const parent=path.join(root,'state');
  fs.mkdirSync(parent);
  const unitBytes=kernel?
    '[Unit]\nDescription=Legacy Portguard\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/sbin/nft -f /etc/nftables.d/portguard.conf\n':
    'fixture reviewed unit';
  for(const [filename,bytes] of [[source,rules??'fixture nft rules'],[unit,unitBytes],[jail,'[portguard]\n']]) {
    fs.mkdirSync(path.dirname(filename),{recursive:true});
    fs.writeFileSync(filename,bytes,{mode:0o600});
  }
  const methods={old:true,own:false,enabled:true,active:true,jailActive:legacyJail,fail:undefined};
  let listener;
  const socket=path.join(root,'run/fail2ban/fail2ban.sock');
  if(legacyJail){
    fs.mkdirSync(path.dirname(socket),{recursive:true});
    listener=net.createServer().listen(socket);
  }
  const transactions=[], writeTimes=[], tableReads=[];
  let clock=clockStart;
  const record=(input)=>{
    transactions.push(input);
    writeTimes.push(clock);
  };
  const family='inet', table='portguard';
  const row=(name,contents)=>({[name]:{family,table,...contents}});
  const firewall={nftables:[
    {table:{family,name:table,handle:2}},
    row('chain',{name:'ingress',type:'filter',hook:'prerouting',prio:-151,policy:'accept'}),
    row('chain',{name:'inspect'}),row('chain',{name:'ban'}),
    row('set',{name:'whitelist4',type:'ipv4_addr',flags:['interval'],elem:[{prefix:{addr:'198.51.100.0',len:24}}]}),
    row('set',{name:'whitelist6',type:'ipv6_addr',flags:['interval']}),
    row('set',{name:'banned4',type:'ipv4_addr',flags:['dynamic','timeout'],elem:[
      {elem:{val:'192.0.2.22',timeout:1000,expires:600}},
      {elem:{val:'192.0.2.44',timeout:1000,expires:600}},
    ]}),
    row('set',{name:'banned6',type:'ipv6_addr',flags:['dynamic','timeout']}),
  ]};
  const fake=(binary,args,options={})=>{
    let stdout='';
    if(binary==='nft'&&kernel) {
      return kernel.process.run(binary,args,options);
    } else if(binary==='nft'&&args.includes('tables')) {
      if(timing&&methods.old)clock+=timing.inventory.shift()??0;
      stdout=JSON.stringify({nftables:['fixture_foreign',methods.old&&table,methods.own&&firewallTable]
        .filter(Boolean).map((name)=>({table:{family,name,handle:({fixture_foreign:1,[table]:2,[firewallTable]:5})[name]}}))});
    } else if(binary==='nft'&&args[0]==='-j'&&args[1]==='-f') {
      const {nftables}=JSON.parse(options.input);
      assert.deepEqual(nftables[0],{delete:{table:{family:'inet',handle:5}}});
      assert.deepEqual(nftables[1],{create:{table:{family:'inet',name:table,handle:2}}});
      assert(nftables.slice(2).every(row=>row.add));
      record(options.input);
      methods.own=false;methods.old=true;
    } else if(binary==='nft'&&args[0]==='-j') {
      assert.equal(args.at(-1),table);
      if(timing) {
        // The table is sampled after inventory. The kernel reports remaining
        // seconds at that instant and drops expired entries before readback.
        tableReads.push(clock);
        const observed=structuredClone(firewall);
        const bans=observed.nftables.find(row=>row.set?.name==='banned4').set;
        bans.elem=Object.entries(timedExpiries).flatMap(([val,seconds])=>{
          const expires=Math.floor((clockStart+seconds*1000-clock)/1000);
          return expires>0?[{elem:{val,timeout:1000,expires}}]:[];
        });
        stdout=JSON.stringify(observed);
      } else {
        stdout=JSON.stringify(firewall);
      }
    } else if(binary==='nft') {
      assert.equal(args.at(-1),'-');
      assert(!options.input.includes('flush ruleset'));
      assert(!options.input.includes('delete table inet fixture_foreign'));
      assert.deepEqual(options.input.match(/^delete table .*$/gm),['delete table inet handle 2']);
      if(args[0]!=='-c') {
        record(options.input);
        methods.own=true;methods.old=false;
        if(methods.lostActivation)throw methods.lostActivation;
      } else if(timing) {
        clock+=timing.syntaxCheck;
      }
    } else if(binary==='systemctl'&&args[0]==='show'&&args.at(-1)==='--value') {
      assert.deepEqual(args,['show','portguard.service','--property=ExecStop,ExecStopPost','--value']);
      stdout=methods.stopHook??'';
    } else if(binary==='systemctl'&&args[0]==='show') {
      assert.equal(args[1],'portguard.service');
      assert.equal(args[2],'--all');
      const fields={FragmentPath:'/etc/systemd/system/portguard.service',
        Type:'oneshot',SubState:methods.active?'exited':'dead',MainPID:methods.mainPid??'0',ControlPID:'0',
        ActiveState:methods.active?'active':'inactive',UnitFileState:methods.enabled?'enabled':'disabled'};
      stdout=Object.entries(fields).map(([key,value])=>key+'='+value).join('\n');
    } else if(binary==='systemctl') {
      assert.equal(args[1],'portguard.service');
      const instruction=({enable:['enabled',true],disable:['enabled',false],stop:['active',false]})[args[0]];
      assert(instruction);
      if(methods.refuseStop&&args[0]==='stop')throw Error('fixture-stop-refused');
      methods[instruction[0]]=instruction[1];
      if(methods.lostCommand===args[0])throw Error('fixture-lost-'+args[0]);
    } else if(binary==='fail2ban-client'&&legacyJail) {
      assert.deepEqual(args.slice(0,2),['-s',socket]);
      if(args[2]==='status'){
        stdout='Status\n`- Jail list: '+(methods.jailActive?'portguard, ':'')+'unrelated';
      } else if(args[2]==='get'){
        assert.deepEqual(args.slice(2),['get','portguard','banip','--with-time']);
        stdout='[]';
      } else if(args[2]==='stop') {
        assert.deepEqual(args.slice(2),['stop','portguard']);
        methods.jailActive=false;
        if(methods.lostCommand==='stop-jail')throw Error('fixture-lost-stop-jail');
      } else {
        assert.deepEqual(args.slice(2),['reload','--if-exists','portguard']);
        methods.jailActive=!methods.reloadWithoutJail;
      }
    } else {
      throw Error('Unsupported fixture command');
    }
    return {stdout,status:0,stderr:''};
  };
  const adapter=new FirewallLegacyMigration({run:fake},root);
  const now=kernel?Date.now:()=>clock;
  const service={store:new FirewallStore(parent),
    now,kernel:kernel??{inspect:()=>({present:methods.own}),apply:(input)=>fake('nft',['-f','-'],{input})},
    discovery:{discover:()=>({network:network??{interfaces:['edge0'],self:['192.0.2.44']},resolved:[]})},
    layers:{verifyCompatible(){},checkpoint(){return {};},restore(){},apply(){if(methods.fail)throw methods.fail;}},
  };
  return {root,source,unit,jail,adapter,service,methods,transactions,listener,writeTimes,tableReads,advance:ms=>{clock+=ms;}};
}

function run() {
  for(const outcome of ['changed','resident','stop-hook','rollback','lost-activation','disable','stop','stop-refused','stop-jail','jail-readback','competing-owner','post-provision','uncertain-provision','success']){
    const fixture=migrationFixture({legacyJail:['stop-jail','jail-readback'].includes(outcome)});
    try {
      const {source,adapter,service,methods,transactions}=fixture;
      const plan=adapter.plan(service.now());
      assert.equal(plan.tables.length,1);
      if(outcome==='changed'){
        fs.appendFileSync(source,'\nchanged');
        assert.throws(()=>adapter.apply(plan,service,{}),/review-changed/);
        assert.equal(transactions.length,0);
      } else if(['resident','stop-hook'].includes(outcome)){
        if(outcome==='resident')methods.mainPid='12';
        else methods.stopHook='{ path=/usr/bin/true ; argv[]=/usr/bin/true ; }';
        assert.throws(()=>adapter.apply(plan,service,{}),/legacy-firewall-service-ownership-unknown/);
        assert.equal(transactions.length,0);
      } else if(outcome==='rollback'){
        methods.fail=Error('fixture-layer-failure');
        assert.throws(()=>adapter.apply(plan,service,{}),/fixture-layer-failure/);
        assert(methods.old&&!methods.own&&methods.enabled&&methods.active);
        assert(fs.existsSync(source));
        assert.equal(transactions.length,2);
      } else if(outcome==='lost-activation'){
        const lost=Error('fixture-activation-reply-lost');
        methods.lostActivation=lost;
        assert.throws(()=>adapter.apply(plan,service,{}),error=>error===lost);
        assert(methods.old&&!methods.own&&methods.enabled&&methods.active);
        assert(fs.existsSync(source));
        assert.equal(transactions.length,2);
      } else if(['disable','stop-jail'].includes(outcome)){
        methods.lostCommand=outcome;
        assert.throws(()=>adapter.apply(plan,service,{}),error=>error.message==='fixture-lost-'+outcome);
        assert(methods.old&&!methods.own&&methods.enabled&&methods.active);
        assert.equal(methods.jailActive,outcome==='stop-jail');
        assert(fs.existsSync(source));
        assert.equal(transactions.length,2);
      } else if(outcome==='stop'){
        methods.lostCommand=outcome;
        adapter.apply(plan,service,{},()=>assert(methods.active&&!methods.enabled));
        assert(!methods.active&&!methods.enabled&&methods.own&&!methods.old);
        assert.equal(transactions.length,1);
      } else if(outcome==='stop-refused'){
        methods.refuseStop=true;
        assert.throws(()=>adapter.apply(plan,service,{}),error=>error instanceof AggregateError&&
          error.cause.message==='fixture-stop-refused'&&error.message==='legacy-firewall-retirement-unconfirmed');
        assert(methods.active&&!methods.enabled&&methods.own&&!methods.old);
        assert.equal(transactions.length,1);
      } else if(outcome==='jail-readback'){
        methods.lostCommand='stop-jail';
        methods.reloadWithoutJail=true;
        assert.throws(()=>adapter.apply(plan,service,{}),error=>error instanceof AggregateError&&
          error.cause.message==='fixture-lost-stop-jail'&&
          error.errors.some(item=>item.message==='legacy-firewall-jail-restore-unconfirmed'));
        assert(!methods.jailActive);
      } else if(outcome==='competing-owner'){
        const refused=Error('fixture-provision-failed');
        assert.throws(()=>adapter.apply(plan,service,{},()=>{
          methods.old=true;
          throw refused;
        }),error=>error instanceof AggregateError&&error.cause===refused&&
          error.errors.some(item=>item.message==='firewall-legacy-rollback-state-uncertain'));
        assert(methods.old&&methods.own&&!methods.enabled&&methods.active);
        assert(!fs.existsSync(source));
        assert.equal(transactions.length,1);
      } else if(outcome==='post-provision'){
        assert.throws(()=>adapter.apply(plan,service,{},()=>{throw Error('fixture-boot-failure');}),/fixture-boot-failure/);
        assert(methods.old&&!methods.own&&methods.enabled&&methods.active);
        assert(fs.existsSync(source));
        assert.equal(transactions.length,2);
      } else if(outcome==='uncertain-provision') {
        const original=Error('fixture-boot-rollback-failed');
        assert.throws(()=>adapter.apply(plan,service,{},()=>{
          fs.writeFileSync(path.join(service.store.directory,'provision-recovery.json'),'{}',{mode:0o600});
          throw original;
        }),(error)=>error instanceof AggregateError&&error.cause===original&&
          /legacy-rollback-state-uncertain/.test(error.message));
        assert(!methods.old&&methods.own&&!methods.enabled&&methods.active);
        assert(!fs.existsSync(source));
        assert.equal(transactions.length,1);
      } else {
        adapter.apply(plan,service,{sshConnection:'198.51.100.2 50003 192.0.2.44 2222'});
        assert(!methods.old&&methods.own&&!methods.enabled&&!methods.active);
        assert(!fs.existsSync(source));
        assert(transactions[0].includes('192.0.2.22 timeout 600s'));
        assert(!transactions[0].includes('192.0.2.44 timeout 600s'));
        assert.equal(service.store.read().active.whitelist[0].network,'198.51.100.0/24');
        assert(fs.existsSync(path.join(path.dirname(source),'.system-bootstrapper-retired-portguard')));
      }
    } finally {
      fixture.listener?.close();
      fs.rmSync(fixture.root,{recursive:true,force:true});
    }
  }
  runTiming();
  runFractionalTiming();
}

function textTtlMs(input,address) {
  const match=new RegExp(address.replaceAll('.','\\.')+
    ' timeout ([0-9ms]+)(?: expires ([0-9ms]+))?').exec(input);
  if(!match)return undefined;
  const duration=/^(?:(\d+)s)?(?:(\d+)ms)?$/.exec(match[2]??match[1]);
  assert(duration&&(duration[1]||duration[2]),'expected a native seconds/milliseconds duration');
  return Number(duration[1]??0)*1000+Number(duration[2]??0);
}

function restoredTtlMs(input,address) {
  const restored=JSON.parse(input).nftables.find(row=>row.add?.set?.name==='banned4').add.set.elem;
  const expires=restored.find(row=>row.elem.val===address)?.elem.expires;
  return expires===undefined?undefined:expires*1000;
}

function deadlineFromWrite(ttlMs,writeAt) {
  return ttlMs===undefined?undefined:writeAt-clockStart+ttlMs;
}

function runTiming() {
  // Separate inventory and review delay so a stale read timestamp cannot
  // cancel a stale transaction TTL and hide both errors.
  const scenarios=[
    {name:'slow inventory',inventory:[0,8000,0],syntaxCheck:0,activationAt:8000,settle:0},
    {name:'slow syntax check and review',inventory:[0,0,5000],syntaxCheck:8000,activationAt:13000,settle:0},
    {name:'delayed rollback',inventory:[0,8000,5000],syntaxCheck:8000,activationAt:21000,settle:9000},
  ];
  const actual={}, expected={};
  for(const {name,inventory,syntaxCheck,activationAt,settle} of scenarios) {
    const fixture=migrationFixture({timing:{inventory:[...inventory],syntaxCheck}});
    const {adapter,service,transactions,writeTimes,tableReads,advance}=fixture;
    try {
      const plan=adapter.plan(service.now());
      const refused=Error('fixture-delayed-provision-refused');
      if(settle) {
        assert.throws(()=>adapter.apply(plan,service,{},()=>{
          advance(settle);
          throw refused;
        }),error=>error===refused);
      } else {
        adapter.apply(plan,service,{});
      }

      assert.deepEqual(tableReads.slice(0,3).map(at=>at-clockStart),[0,inventory[1],activationAt],name);
      assert.deepEqual(writeTimes.map(at=>at-clockStart),settle?[activationAt,activationAt+settle]:[activationAt],name);
      actual[name]={
        activation:deadlineFromWrite(textTtlMs(transactions[0],timedBan),writeTimes[0]),
        shortActivation:deadlineFromWrite(textTtlMs(transactions[0],shortBan),writeTimes[0]),
      };
      expected[name]={
        activation:timedExpiries[timedBan]*1000,
        shortActivation:activationAt<timedExpiries[shortBan]*1000?timedExpiries[shortBan]*1000:undefined,
      };
      if(settle) {
        actual[name].rollback=deadlineFromWrite(restoredTtlMs(transactions[1],timedBan),writeTimes[1]);
        actual[name].shortRollback=deadlineFromWrite(restoredTtlMs(transactions[1],shortBan),writeTimes[1]);
        expected[name].rollback=timedExpiries[timedBan]*1000;
        expected[name].shortRollback=undefined;
      } else {
        const saved=service.store.read().bans.find(ban=>ban.address===timedBan);
        actual[name].persisted=saved?Date.parse(saved.expiresAt)-clockStart:undefined;
        expected[name].persisted=timedExpiries[timedBan]*1000;
      }
    } finally {
      fs.rmSync(fixture.root,{recursive:true,force:true});
    }
  }
  assert.deepEqual(actual,expected,'transaction and persisted deadlines must match kernel timers in milliseconds from clock start');
}

function runFractionalTiming() {
  const fixture=migrationFixture({timing:{inventory:[0,0,0],syntaxCheck:0}});
  const {adapter,service,transactions,writeTimes,tableReads,advance}=fixture;
  const write=service.store.write.bind(service.store);
  service.store.write=(state)=>{
    write(state);
    // The final sampled ban lifetime is integral. Only the pre-dispatch
    // state write and failed provisioning add fractional time afterwards.
    if(state.applying)advance(17);
  };
  try {
    const plan=adapter.plan(service.now());
    const refused=Error('fixture-fractional-provision-refused');
    assert.throws(()=>adapter.apply(plan,service,{},()=>{
      advance(19);
      throw refused;
    }),error=>error===refused);

    assert.deepEqual(tableReads.map(at=>at-clockStart),[0,0,0]);
    assert.deepEqual(writeTimes.map(at=>at-clockStart),[17,36]);
    const actual={},expected={};
    for(const [address,lifetimeSeconds] of Object.entries(timedExpiries)){
      const original=lifetimeSeconds*1000;
      const restored=deadlineFromWrite(restoredTtlMs(transactions[1],address),writeTimes[1]);
      const drift=restored-original;
      assert(drift<=0&&drift>-1000,
        'legacy JSON rollback deadline for '+address+' drifted '+drift+' ms (must be within one second without extension)');
      actual[address]=deadlineFromWrite(textTtlMs(transactions[0],address),writeTimes[0]);
      expected[address]=original;
    }
    assert.deepEqual(actual,expected,'activation must retain the sampled ban deadlines at millisecond precision');
  } finally {
    fs.rmSync(fixture.root,{recursive:true,force:true});
  }
}

// Only called by the guarded private namespace after its packet tests.
function runNative(kernel,network) {
  const legacy='portguard',foreign='fixture_legacy_foreign',dnat='fixture_dnat';
  const banned='192.0.2.22',expiring='192.0.2.23';
  const trusted='198.51.100.0/24',trusted6='2001:db8:42::/64';
  const expiryTolerance=2500;
  const rules=[
    'table inet '+legacy+' {',
    '  set whitelist4 { type ipv4_addr; flags interval; elements = { '+trusted+' }; }',
    '  set whitelist6 { type ipv6_addr; flags interval; elements = { '+trusted6+' }; }',
    '  set banned4 { type ipv4_addr; flags dynamic,timeout; timeout 15m; size 1024;',
    '    elements = { '+banned+' timeout 15m expires 12m, '+expiring+' timeout 15m expires 4s }; }',
    '  set banned6 { type ipv6_addr; flags dynamic,timeout; timeout 15m; size 1024; }',
    '  chain ingress { type filter hook prerouting priority -151; policy accept; jump inspect; }',
    '  chain inspect { ip saddr @whitelist4 return; ip6 saddr @whitelist6 return;',
    '    ip saddr @banned4 jump ban; ip6 saddr @banned6 jump ban; }',
    '  chain ban { drop; }',
    '}',
    '',
  ].join('\n');
  const nft=(...args)=>JSON.parse(kernel.process.run('nft',['-j',...args],{
    timeout:5000,maxBuffer:262144,
  }).stdout).nftables;
  const has=(family,name)=>nft('list','tables').some(row=>row.table?.family===family&&row.table.name===name);
  const set=(table,name)=>{
    const result=nft('list','set','inet',table,name).find(row=>row.set?.name===name)?.set;
    assert(result&&result.family==='inet'&&result.table===table);
    return result.elem??[];
  };
  const containsBan=(table,address)=>set(table,'banned4').some(row=>row.elem?.val===address);
  const bansExpire=(table)=>{
    const now=Date.now();
    const elem=set(table,'banned4').find(row=>row.elem?.val===banned)?.elem;
    assert(elem,'the long-lived ban is present in the kernel set');
    assert(Number.isSafeInteger(elem.expires)&&elem.expires>0&&elem.expires<=720);
    return now+elem.expires*1000;
  };
  const allow4=[{prefix:{addr:'198.51.100.0',len:24}}];
  const allow6=[{prefix:{addr:'2001:db8:42::',len:64}}];
  assert(!has('inet',legacy)&&!has('inet',foreign)&&kernel.inspect().present&&has('ip',dnat));
  const dnatBefore=nft('list','table','ip',dnat);
  const fixture=migrationFixture({kernel,network,rules});
  const {root,source,unit,jail,adapter,service,methods}=fixture;
  const retired=path.join(path.dirname(source),'.system-bootstrapper-retired-portguard');
  const ownerBytes=[source,unit,jail].map(file=>fs.readFileSync(file));
  const initialState=service.store.read();
  try {
    // Remove only the modern table created and verified by this namespace test.
    kernel.apply('delete table inet '+firewallTable+'\n'+
      'add table inet '+foreign+' { comment "Private migration fixture"; }\n'+
      'add counter inet '+foreign+' observed\n'+fs.readFileSync(source,'utf8'));
    const foreignBefore=nft('list','table','inet',foreign);
    const assertForeign=()=>{
      assert.deepEqual(nft('list','table','inet',foreign),foreignBefore);
      assert.deepEqual(nft('list','table','ip',dnat),dnatBefore);
    };
    const originalExpiry=bansExpire(legacy);
    const assertExpiry=(boundary,actual)=>{
      const drift=actual-originalExpiry;
      assert(Math.abs(drift)<=expiryTolerance,
        boundary+' ban deadline drifted '+drift+' ms (tolerance '+expiryTolerance+' ms)');
    };
    const plan=adapter.plan();
    assert.deepEqual(plan.tables.map(table=>table.name),[legacy]);
    assert.equal(plan.files.length,3);
    const refused=Error('fixture-native-provision-refused');
    const origin={sshConnection:'198.51.100.2 50003 192.0.2.1 2222'};
    assert.throws(()=>adapter.apply(plan,service,origin,()=>{
      assert(kernel.inspect().present&&!has('inet',legacy));
      assert(containsBan(firewallTable,expiring),'the short-lived ban was adopted before it expired');
      assert(!fs.existsSync(source)&&fs.readFileSync(retired).equals(ownerBytes[0]));
      assertForeign();
      // Provisioning can fail after the temporary replacement has been active.
      // The settle callback is synchronous. Elapse real kernel time here.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5500);
      assert(!containsBan(firewallTable,expiring),'the short-lived ban expired before rollback');
      throw refused;
    }),error=>error===refused);

    assert(has('inet',legacy)&&!kernel.inspect().present);
    assert.deepEqual(set(legacy,'whitelist4'),allow4);
    assert.deepEqual(set(legacy,'whitelist6'),allow6);
    const rollbackDrift=bansExpire(legacy)-originalExpiry;
    assert.deepEqual({
      deadlineRetained:Math.abs(rollbackDrift)<=expiryTolerance,
      expiredBanAbsent:!containsBan(legacy,expiring),
    },{deadlineRetained:true,expiredBanAbsent:true},
    'rollback kernel must not extend or revive a timed ban (deadline drift '+rollbackDrift+' ms)');
    assert.deepEqual([source,unit,jail].map(file=>fs.readFileSync(file)),ownerBytes);
    assert(!fs.existsSync(retired));
    assert.deepEqual(JSON.parse(fs.readFileSync(service.store.filename,'utf8')),initialState);
    assert(methods.enabled&&methods.active);
    assertForeign();

    const freshPlan=adapter.plan();
    assert.deepEqual(adapter.apply(freshPlan,service,origin),freshPlan);
    assert(kernel.inspect().present&&!has('inet',legacy));
    assert.deepEqual(set(firewallTable,'trusted4'),allow4);
    assert.deepEqual(set(firewallTable,'trusted6'),allow6);
    assertExpiry('activation kernel',bansExpire(firewallTable));
    assert(!containsBan(firewallTable,expiring));
    const state=service.store.read();
    assert.deepEqual(state.active.whitelist.map(entry=>entry.network).sort(),[trusted,trusted6].sort());
    assertExpiry('activation state',Date.parse(state.bans.find(ban=>ban.address===banned).expiresAt));
    assert(!fs.existsSync(source)&&fs.readFileSync(retired).equals(ownerBytes[0]));
    assert.deepEqual([unit,jail].map(file=>fs.readFileSync(file)),ownerBytes.slice(1));
    assert(!methods.enabled&&!methods.active);
    assertForeign();
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
}
module.exports={run,runNative};
