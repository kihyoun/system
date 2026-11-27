'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const installed=path.join(__dirname,'../../dist/modules/firewall');
const native=fs.existsSync(path.join(installed,'kernel.js'))?installed+'/':'../../apps/bootstrapper/dist/modules/firewall/';
const {FirewallLegacyMigration}=require(native+'legacyMigration');
const {FirewallStore}=require(native+'state');
const {firewallTable}=require(native+'rules');

function migrationFixture() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'firewall-migration-'));
  const source=path.join(root,'etc/nftables.d/portguard.conf');
  const unit=path.join(root,'etc/systemd/system/portguard.service');
  const jail=path.join(root,'etc/fail2ban/jail.d/zzz-portguard.local');
  const parent=path.join(root,'state');
  fs.mkdirSync(parent);
  for(const [filename,bytes] of [[source,'fixture nft rules'],[unit,'fixture reviewed unit'],[jail,'[portguard]\n']]) {
    fs.mkdirSync(path.dirname(filename),{recursive:true});
    fs.writeFileSync(filename,bytes,{mode:0o600});
  }
  let methods={old:true,own:false,enabled:true,active:true,fail:undefined};
  const transactions=[];
  const family='inet', table='portguard';
  const row=(name,contents)=>({[name]:{family,table,...contents}});
  const firewall={nftables:[
    {table:{family,name:table}},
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
    if(binary==='nft'&&args.includes('tables')) {
      stdout=JSON.stringify({nftables:['fixture_foreign',methods.old&&table,methods.own&&firewallTable]
        .filter(Boolean).map((name)=>({table:{family,name}}))});
    } else if(binary==='nft'&&args[0]==='-j') {
      assert.equal(args.at(-1),table);
      stdout=JSON.stringify(firewall);
    } else if(binary==='nft'&&args[0]==='list') {
      stdout='table inet portguard { }';
    } else if(binary==='nft') {
      assert.equal(args.at(-1),'-');
      assert(!options.input.includes('flush ruleset'));
      assert(!options.input.includes('delete table inet fixture_foreign'));
      if(args[0]!=='-c') {
        transactions.push(options.input);
        if(options.input.startsWith('delete table inet '+firewallTable)) {
          methods.own=false;methods.old=true;
        } else {
          methods.own=true;methods.old=false;
        }
      }
    } else if(binary==='systemctl'&&args[0]==='show') {
      const lookup={
        '--property=FragmentPath':'/etc/systemd/system/portguard.service',
        '--property=ExecStop':'',
        '--property=ActiveState':methods.active?'active':'inactive',
        '--property=UnitFileState':methods.enabled?'enabled':'disabled',
      };
      stdout=lookup[args[2]];
    } else if(binary==='systemctl') {
      assert.equal(args[1],'portguard.service');
      const instruction=({enable:['enabled',true],disable:['enabled',false],start:['active',true],stop:['active',false]})[args[0]];
      assert(instruction);
      methods[instruction[0]]=instruction[1];
    } else {
      throw Error('Unsupported fixture command');
    }
    return {stdout,status:0,stderr:''};
  };
  const adapter=new FirewallLegacyMigration({run:fake},root);
  const now=()=>Date.parse('2026-01-01T00:00:00.000Z');
  const service={store:new FirewallStore(parent),
    now,kernel:{inspect:()=>({present:methods.own}),apply:(input)=>fake('nft',['-f','-'],{input})},
    discovery:{discover:()=>({network:{interfaces:['edge0'],self:['192.0.2.44']},resolved:[]})},
    layers:{verifyCompatible(){},checkpoint(){return {};},restore(){},apply(){if(methods.fail)throw methods.fail;}},
  };
  return {root,source,adapter,service,methods,transactions};
}

function run() {
  for(const outcome of ['changed','rollback','post-provision','uncertain-provision','success']){
    const fixture=migrationFixture();
    try {
      const {source,adapter,service,methods,transactions}=fixture;
      const plan=adapter.plan(service.now());
      assert.equal(plan.tables.length,1);
      if(outcome==='changed'){
        fs.appendFileSync(source,'\nchanged');
        assert.throws(()=>adapter.apply(plan,service,{}),/review-changed/);
        assert.equal(transactions.length,0);
      } else if(outcome==='rollback'){
        methods.fail=Error('fixture-layer-failure');
        assert.throws(()=>adapter.apply(plan,service,{}),/fixture-layer-failure/);
        assert(methods.old&&!methods.own&&methods.enabled&&methods.active);
        assert(fs.existsSync(source));
        assert.equal(transactions.length,2);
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
        assert(!methods.old&&methods.own&&!methods.enabled&&!methods.active);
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
      fs.rmSync(fixture.root,{recursive:true,force:true});
    }
  }
}
module.exports={run};
