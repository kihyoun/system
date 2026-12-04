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
    apply(transaction){applied.push(typeof transaction==='function'?transaction():transaction);present=true;},
    ban(address,seconds,clock=()=>milliseconds){
      const now=clock();
      banMap.set(address,{address,createdAt:new Date(now).toISOString(),expiresAt:new Date(now+seconds*1000).toISOString()});
      return now;
    },
    banUntil({address,expiresAt},now){
      const at=now();
      if(Date.parse(expiresAt)<=at)return false;
      banMap.set(address,{address,createdAt:new Date(at).toISOString(),expiresAt});
      return true;
    },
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

test('namespace fixture imports without launching and validates the launcher ancestry through PID 1', t => {
  const open = fs.openSync;
  const openMock = t.mock.method(fs, 'openSync', (filename, ...options) => {
    assert(!String(filename).startsWith('/proc/self/ns/'), 'import opened a namespace handle');
    return open(filename, ...options);
  });
  const spawn = t.mock.method(require('node:child_process'), 'spawn', () => {
    assert.fail('import launched a subprocess');
  });
  let launcherAncestor;
  try {
    ({ launcherAncestor } = require('./namespace'));
  } finally {
    spawn.mock.restore();
    openMock.mock.restore();
  }
  const cases = [
    { name: 'launcher is PID 1', target: 1, parent: 24, chain: { 24: 1 }, result: true, reads: [24] },
    { name: 'direct PID 1 parent', target: 1, parent: 1, chain: {}, result: true, reads: [] },
    { name: 'launcher is a non-root ancestor', target: 19, parent: 24, chain: { 24: 19 }, result: true, reads: [24] },
    { name: 'foreign PID', target: 30, parent: 24, chain: { 24: 19, 19: 1 }, result: false, reads: [24, 19] },
    { name: 'zero is not a launcher', target: 0, parent: 24, chain: {}, result: false, reads: [] },
    { name: 'zero ends ancestry', target: 19, parent: 0, chain: {}, result: false, reads: [] },
    { name: 'cyclic ancestry', target: 1, parent: 24, chain: { 24: 19, 19: 24 }, result: false, reads: [24, 19] },
  ];
  for (const { name, target, parent, chain, result, reads } of cases) {
    const observed = [];
    const readParent = pid => {
      assert(Object.hasOwn(chain, pid), name + ' read an unexpected PID ' + pid);
      observed.push(pid);
      return chain[pid];
    };
    assert.equal(launcherAncestor(target, parent, readParent), result, name);
    assert.deepEqual(observed, reads, name);
  }
});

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

test('rebuilding the managed table restores only bans live at native write time', () => {
  const { FirewallKernel } = require(source + 'kernel');
  const f = fixture();
  const start = f.time();
  const ticket = (address, duration) => ({
    address, createdAt: new Date(start).toISOString(), expiresAt: new Date(start + duration).toISOString(),
    source: 'operator', reason: 'operator',
  });
  const expired = ticket('192.0.2.58', 1250);
  const live = ticket('2001:db8::59', 10_000);
  const saved = f.store.read();
  f.store.write({ ...saved, active: saved.desired, bans: [expired, live] });

  let present = false;
  const installed = new Map();
  const transactions = [];
  const kernel = new FirewallKernel({
    run(binary, args, { input }) {
      assert.equal(binary, 'nft');
      const result = stdout => ({ stdout, stderr: '', status: 0 });
      if (args[0] === '-j') {
        assert.deepEqual(args, ['-j', 'list', 'tables']);
        return result('{"nftables":[]}');
      }
      transactions.push([args, input]);
      if (args[0] === '-c') {
        f.delay(1750);
        return result('');
      }
      assert.deepEqual(args, ['-f', '-']);
      if (!present) {
        assert.match(input, /^create table inet system_bootstrapper_firewall \{ comment "system-bootstrapper: firewall-v1"; \}/m);
        present = true;
      }
      const elements = /^add element inet system_bootstrapper_firewall banned[46] \{ (\S+) timeout (\d+)s(?: expires (\d+)s(\d+)ms)? \}$/gm;
      for (const [, address, timeout, seconds, fraction] of input.matchAll(elements)) {
        const remaining = Number(seconds ?? timeout) * 1000 + Number(fraction ?? 0);
        installed.set(address, {
          address, createdAt: new Date(start).toISOString(), expiresAt: new Date(f.time() + remaining).toISOString(),
        });
      }
      return result('');
    },
  });
  kernel.inspect = () => ({ present, packets: 0, blocked: [], bans: [...installed.values()] });
  f.service.kernel = kernel;
  f.service.refresh();
  assert.deepEqual(transactions.map(([args]) => args), [['-c', '-f', '-'], ['-f', '-']]);
  const checked = transactions[0][1];
  assert.match(checked, /banned4 \{ 192\.0\.2\.58 timeout 2s expires 1s250ms \}/);
  assert.match(checked, /banned6 \{ 2001:db8::59 timeout 10s \}/);
  assert.deepEqual([...installed].map(([address, ban]) => [address, ban.expiresAt]), [[live.address, live.expiresAt]]);
  assert.deepEqual(f.store.read().bans, [live]);

  f.run('set', { banSeconds: 3600 });
  f.run('apply');
  assert.equal(transactions.length, 4);
  const [reconfigureCheck, reconfigureWrite] = transactions.slice(2);
  assert.deepEqual(reconfigureCheck[0], ['-c', '-f', '-']);
  assert.deepEqual(reconfigureWrite[0], ['-f', '-']);
  assert.equal(reconfigureWrite[1], reconfigureCheck[1]);
  assert.doesNotMatch(reconfigureWrite[1],
    /^(?:flush ruleset|(?:create|delete|flush) table|(?:add|delete|flush) (?:set|element) inet \S+ (?:banned|seen|attempt)[46]\b)/m);
  assert.deepEqual(f.store.read().bans, [live]);
});

test('manual bans report and save the full duration from successful native dispatch', () => {
  const { FirewallKernel } = require(source + 'kernel');
  const f = fixture();
  f.run('apply');
  const start = f.time();
  const native = [];
  const refused = Error('native write refused');
  let failWrite = false;
  const kernel = new FirewallKernel({
    run(binary, args, { input }) {
      assert.equal(binary, 'nft');
      native.push([args, input]);
      if (args[0] === '-c') {
        f.delay(1750);
      } else {
        assert.deepEqual(args, ['-f', '-']);
        if (failWrite) throw refused;
        const match = /^add element inet system_bootstrapper_firewall banned4 \{ (\S+) timeout (\d+)s \}\n$/.exec(input);
        assert(match, input);
        f.kernel.ban(match[1], Number(match[2]));
        f.delay(200);
      }
      return { stdout: '', stderr: '', status: 0 };
    },
  });
  kernel.inspect = f.kernel.inspect;
  f.service.kernel = kernel;
  const address = '192.0.2.60';
  const reported = f.run('ban', { address });
  const [actual] = f.kernel.inspect().bans;
  assert.equal(Date.parse(actual.createdAt), start + 1750);
  assert.equal(reported.createdAt, actual.createdAt);
  assert.equal(reported.expiresAt, actual.expiresAt);
  assert.equal(Date.parse(reported.expiresAt) - Date.parse(reported.createdAt), defaultPolicy().banSeconds * 1000);
  assert.deepEqual(f.store.read().bans, [reported]);
  assert.equal(f.run('logs', { kind: 'manual-ban', address })[0].at, reported.createdAt);
  assert.deepEqual(native.map(([args]) => args), [['-c', '-f', '-'], ['-f', '-']]);
  assert.equal(native[0][1], native[1][1]);
  assert.deepEqual(f.run('ban', { address }), reported);
  assert.equal(native.length, 2);

  failWrite = true;
  assert.throws(() => f.run('ban', { address: '192.0.2.61' }), error => error === refused);
  assert.deepEqual(f.store.read().bans, [reported]);
  assert.equal(f.run('logs', { kind: 'manual-ban' }).length, 1);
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

for (const version of ['2.1.1', '2.2.0']) test(version + ' release gate binds the proof to the exact committed source and accepted original run', (t) => {
  const { requireFirewallCandidate, firewallStage, firewallHostStage, firewallWebStages } = require(source + 'proof');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'firewall-proof-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  const execute=(binary,args)=>{assert.equal(binary,'git');return execFileSync(binary,args,{encoding:'utf8'});};
  git('init','--quiet');
  git('config','user.name','Fixture');
  git('config','user.email','fixture@example.test');
  fs.writeFileSync(path.join(root,'README.md'),'historical source\n');
  git('add','README.md');git('commit','--quiet','-m','Historical source');
  const prefeature=git('rev-parse','HEAD');
  const marker=path.join(root,'apps/bootstrapper/src/modules/firewall/rules.ts');
  fs.mkdirSync(path.dirname(marker),{recursive:true});fs.writeFileSync(marker,'tracked feature');
  const sourceIdentity={sourceRevision:prefeature,sourceTree:'b'.repeat(40),
    sourceLayout:'system-monorepo-v2',wizardSourceTree:'c'.repeat(40)};
  const ci={projectId:2,pipelineId:5,candidateJobId:3,sourceRevision:prefeature};
  requireFirewallCandidate(root,sourceIdentity,ci,{},execute); // An uncommitted file cannot require a historical gate.
  assert.throws(()=>requireFirewallCandidate(root,sourceIdentity,ci,{},execute,version),
    /firewall-candidate-source-marker-required/);
  git('add',marker);git('commit','--quiet','-m','Committed feature');
  sourceIdentity.sourceRevision=git('rev-parse','HEAD');
  ci.sourceRevision=sourceIdentity.sourceRevision;
  fs.unlinkSync(marker); // A missing worktree file cannot waive a committed gate.

  const origin='a'.repeat(24),restored='b'.repeat(24),other='c'.repeat(24);
  const fixture={
    ...sourceIdentity,runId:origin,fullAcceptance:true,
    ciIdentity:{projectId:2,pipelineId:5,candidateJobId:3},images:{candidate:'sha256:'+'e'.repeat(64)},
    results:[{name:firewallStage,status:'passed'}],
    evidence:{gitlabUpgrade:{},recovery:{runId:restored},firewallNative:{format:'system-firewall-native-v1',
      dualStack:true,preDnat:true,repliesAndDhcp:true,selfExemption:true,originalBanExpiry:true,
      whitelistIsolation:true,localOriginBlocked:true,migrationRollback:true}},
  };
  const save=(directory,record)=>{
    const base=path.join(root,'test-results/e2e',directory);
    fs.mkdirSync(base,{recursive:true});
    fs.writeFileSync(path.join(base,'results.json'),JSON.stringify(record));
  };
  const choice={...fixture,runId:restored,guidedPreviewReceipt:fixture};
  const check=(proof=choice)=>requireFirewallCandidate(root,sourceIdentity,ci,proof,execute);
  save(other,{...fixture,runId:other});
  assert.throws(()=>check(),/required-proof-unavailable/,'unrelated same-job proof is insufficient');
  save(origin,{...fixture,runId:other});
  assert.throws(()=>check(),/required-proof-unavailable/);
  save(origin,{...fixture,ciIdentity:{...fixture.ciIdentity,pipelineId:6}});
  assert.throws(()=>check(),/required-proof-unavailable/);
  save(origin,{...fixture,ciIdentity:{...fixture.ciIdentity,candidateJobId:4}});
  assert.throws(()=>check(),/required-proof-unavailable/);
  save(origin,{...fixture,results:[...fixture.results,{name:'unrelated',status:'failed'}]});
  assert.throws(()=>check(),/required-proof-unavailable/);
  save(origin,{...fixture,results:[...fixture.results,...fixture.results]});
  assert.throws(()=>check(),/required-proof-unavailable/);
  save(origin,fixture);
  assert.doesNotThrow(()=>check());
  assert.doesNotThrow(()=>check(fixture));
  const current=(proof=choice)=>requireFirewallCandidate(root,sourceIdentity,ci,proof,execute,version);
  assert.throws(()=>current(),/required-proof-unavailable/,
    'the release requires the completed host and web stages even without fixture markers');
  assert.throws(()=>requireFirewallCandidate(root,sourceIdentity,ci,choice,execute,'2.1.0'),/required-proof-unavailable/);

  const webMarker=path.join(root,'tests/e2e/firewall-web.js');
  const hostMarker=path.join(root,'tests/firewall/systemd-guest.js');
  for (const stageMarker of [webMarker,hostMarker]) {
    fs.mkdirSync(path.dirname(stageMarker),{recursive:true});fs.writeFileSync(stageMarker,'tracked fixture');
  }
  git('add',webMarker,hostMarker);git('commit','--quiet','-m','Committed host and web fixtures');
  const refresh=()=>{
    sourceIdentity.sourceRevision=git('rev-parse','HEAD');
    ci.sourceRevision=sourceIdentity.sourceRevision;
    Object.assign(fixture,sourceIdentity);
    Object.assign(choice,sourceIdentity);
  };
  refresh();
  const stages=[firewallHostStage,...Object.values(firewallWebStages)].map(name=>({name,status:'passed'}));
  const firewallHost={format:'system-firewall-host-reboot-v1',freshSshGuard:true,nativeUfw:true,nativeFail2Ban:true,
    successorRuntime:true,rejectedRuntimeRolledBack:true,restarted:true,rebooted:true,originalBanExpiry:true,
    whitelistPreserved:true,permittedHealth:true,timerContention:true};
  const complete={...fixture,results:[...fixture.results,...stages],evidence:{...fixture.evidence,firewallHost}};
  save(origin,{...complete,evidence:fixture.evidence});
  assert.throws(()=>check(),/required-proof-unavailable/,'the native reboot stage requires its verified readback');
  save(origin,{...complete,evidence:{...complete.evidence,firewallHost:{...firewallHost,rebooted:false}}});
  assert.throws(()=>current(),/required-proof-unavailable/);
  for(const stage of stages){
    save(origin,{...complete,results:complete.results.filter(row=>row.name!==stage.name)});
    assert.throws(()=>check(),/required-proof-unavailable/);
    assert.throws(()=>current(),/required-proof-unavailable/);
  }
  save(origin,{...complete,results:[...complete.results,stages[0]]});
  assert.throws(()=>current(),/required-proof-unavailable/);
  save(origin,{...complete,results:[...fixture.results,...stages.slice().reverse()]});
  assert.throws(()=>current(),/required-proof-unavailable/);
  save(origin,{...complete,results:complete.results.map(row=>row===stages[1]?{...row,status:'failed'}:row)});
  assert.throws(()=>current(),/required-proof-unavailable/);
  save(origin,fixture);
  assert.throws(()=>current({...choice,results:complete.results}),/required-proof-unavailable/,
    'a restored receipt cannot supply missing evidence from the original run');
  save(origin,{...complete,evidence:{...complete.evidence,recovery:{runId:other}}});
  assert.throws(()=>current(),/required-proof-unavailable/);
  save(origin,complete);
  assert.throws(()=>current({...choice,guidedPreviewReceipt:{...fixture,
    ciIdentity:{...fixture.ciIdentity,candidateJobId:4}}}),/required-proof-unavailable/);
  assert.doesNotThrow(()=>check());
  assert.doesNotThrow(()=>current());

  git('rm',webMarker,hostMarker);git('commit','--quiet','-m','Remove host and web fixtures');
  refresh();
  save(origin,fixture);
  assert.doesNotThrow(()=>check());
  assert.throws(()=>current(),/required-proof-unavailable/,
    'removing the fixture cannot waive release acceptance');
  save(origin,{...complete,...sourceIdentity});
  assert.doesNotThrow(()=>current());

  git('rm',marker);git('commit','--quiet','-m','Remove native firewall marker');
  refresh();
  save(origin,{...complete,...sourceIdentity});
  assert.throws(()=>current(),/firewall-candidate-source-marker-required/,
    'the release requires its native source marker even with a complete receipt');
});

test('sudo without trustworthy SSH session details refuses a lockout-prone change',()=>{
  const {firewallOperator}=require(source+'operatorOrigin');
  const stat={12:'12 (node) S 11 1 1',11:'11 (sudo) S 10 1 1',10:'10 (sshd-session) S 1 1 1'};
  const recognized=firewallOperator({},12,(pid)=>stat[pid]);
  assert.deepEqual(recognized,{sshSessionUnverified:true});
  const f=fixture();
  assert.throws(()=>f.run('apply',undefined,recognized),/ssh-session-cannot-be-verified/);
  assert.equal(f.applied.length,0);
  assert.throws(()=>f.run('apply',undefined,{sshConnection:'192.0.2.5 55000 192.0.2.1 2222'}),/lock-out-ssh/);
  f.run('apply');
  assert.throws(()=>f.run('ban',{address:'192.0.2.5'},{sshConnection:'192.0.2.5 55000 192.0.2.1 2222'}),
    /would-ban-ssh-session/);
});

test('a previously imported Fail2Ban ticket cannot extend an original kernel expiration',()=>{
  const f=fixture();
  f.run('apply');
  const address='192.0.2.77', createdAt=new Date(f.time()).toISOString();
  const record={address,createdAt,expiresAt:new Date(f.time()+60000).toISOString(),
    source:'fail2ban',reason:'ssh-authentication'};
  f.jails.set(address,record);
  f.service.refresh();
  assert.deepEqual(f.run('banned').map((ban)=>ban.expiresAt),[record.expiresAt]);
  f.delay(61000);
  f.kernel.unban(address);
  f.jails.set(address,{...record,expiresAt:new Date(f.time()+120000).toISOString()});
  f.service.refresh();
  assert.deepEqual(f.run('banned'),[]);
  const next={...record,createdAt:new Date(f.time()).toISOString(),expiresAt:new Date(f.time()+60000).toISOString()};
  f.jails.set(address,next);
  f.service.refresh();
  assert.deepEqual(f.run('banned').map((ban)=>ban.expiresAt),[next.expiresAt]);
});

test('Fail2Ban imports keep absolute ticket deadlines across scan and native validation delays', () => {
  const { FirewallKernel } = require(source + 'kernel');
  const f = fixture();
  f.run('apply');
  const start = f.time();
  const ticket = (address, remaining) => ({
    address, createdAt: new Date(start).toISOString(), expiresAt: new Date(start + remaining).toISOString(),
    source: 'fail2ban', reason: 'ssh-authentication',
  });
  const tickets = [
    ticket('192.0.2.61', 1000), ticket('192.0.2.62', 3000),
    ticket('192.0.2.63', 6000), ticket('2001:db8::63', 5000),
  ];
  f.service.journal.read = () => { f.delay(750); return { events: [] }; };
  f.service.layers.bans = () => { f.delay(1750); return tickets; };
  const checked = [];
  const writes = new Map();
  const kernel = new FirewallKernel({
    run(binary, args, { input }) {
      assert.equal(binary, 'nft');
      const match = /^add element inet system_bootstrapper_firewall banned[46] \{ (\S+) timeout (\d+)s(?: expires (\d+)s(\d+)ms)? \}\n$/.exec(input);
      assert(match, input);
      const [, address, timeout, seconds, fraction] = match;
      const remaining = Number(seconds ?? timeout) * 1000 + Number(fraction ?? 0);
      assert(remaining > 0 && remaining <= Number(timeout) * 1000);
      if (args[0] === '-c') {
        assert.deepEqual(args, ['-c', '-f', '-']);
        checked.push(address);
        f.delay(625);
      } else {
        assert.deepEqual(args, ['-f', '-']);
        assert(checked.includes(address));
        writes.set(address, f.time() + remaining);
        f.delay(200);
      }
      return { stdout: '', stderr: '', status: 0 };
    },
  });
  kernel.inspect = f.kernel.inspect;
  f.service.kernel = kernel;
  f.service.refresh();
  assert.deepEqual([...writes], tickets.slice(2).map(ban => [ban.address, Date.parse(ban.expiresAt)]));
  assert.deepEqual(checked, tickets.slice(1).map(ban => ban.address));
  assert.deepEqual(f.store.read().bans, tickets.slice(2));
  assert.deepEqual(f.run('logs', { kind: 'automatic-ban' }).map(event => event.address),
    tickets.slice(2).map(ban => ban.address));
});

test('dated kernel ban writes retain the duration limit and native validation', () => {
  const { FirewallKernel } = require(source + 'kernel');
  const at = Date.parse('2026-11-01T00:00:00.000Z');
  const maxDuration = 90 * 24 * 60 * 60 * 1000;
  const address = '192.0.2.64';
  const calls = [];
  const rejected = Error('native validation refused the transaction');
  const kernel = new FirewallKernel({
    run(binary, args) {
      assert.equal(binary, 'nft');
      calls.push(args);
      throw rejected;
    },
  });
  const write = duration => kernel.banUntil({ address, expiresAt: new Date(at + duration).toISOString() }, () => at);
  assert.equal(write(0), false);
  assert.throws(() => write(maxDuration + 1), /invalid-firewall-ban-duration/);
  assert.deepEqual(calls, []);
  assert.throws(() => write(maxDuration), error => error === rejected);
  assert.deepEqual(calls, [['-c', '-f', '-']]);
});

test('Fail2Ban reload uses the scoped configuration and reconciles lost acknowledgements', t => {
  const { FirewallProvisioning } = require(source + 'provision');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-jail-reload-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (name, ...args) => {
    const stat = lstat(name, ...args);
    if (stat?.isFile() && typeof name === 'string' && name.startsWith(root + '/')) stat.uid = 0;
    return stat;
  });

  const checkout = path.resolve(__dirname, '../..');
  const live = path.join(root, 'live');
  const state = path.join(live, 'configuration');
  const directory = path.join(root, 'etc/system-bootstrapper/firewall/fail2ban');
  const include = path.join(directory, 'jail.d/system-gitlab-ssh.conf');
  const socket = path.join(root, 'fail2ban.sock');
  const service = { store: { state, directory: path.join(state, '.firewall') }, layers: { socket } };
  const unit = 'system-bootstrapper-firewall-fail2ban.service';
  const reloads = [];
  const result = stdout => ({ stdout, stderr: '', status: 0 });
  let running = false, monitored, failure;
  const provision = new FirewallProvisioning({
    run(binary, args) {
      if (binary === 'systemctl') {
        assert.deepEqual(args, ['list-units', '--no-legend', '--no-pager', '--state=active', unit]);
        return result(running ? unit : '');
      }
      assert.equal(binary, 'fail2ban-client');
      assert.deepEqual(args.slice(0, 4), ['-c', directory, '-s', socket]);
      const command = args.slice(4);
      if (command[0] === 'status') {
        return result('Status\n`- Jail list: system-ssh' + (monitored ? ', system-gitlab-ssh' : ''));
      }
      if (command[0] === 'get') {
        assert.deepEqual(command, ['get', 'system-gitlab-ssh', 'logpath']);
        return result('Current monitored log file(s):\n`- ' + monitored);
      }
      assert.deepEqual(command, ['reload']);
      reloads.push(args);
      if (failure === 'before') throw Error('reload failed before applying');
      monitored = /^logpath = (.+)$/m.exec(fs.readFileSync(include, 'utf8'))?.[1];
      if (failure === 'after') throw Error('reload applied but reply was lost');
      return result('OK');
    },
  }, root);
  const prepare = () => provision.prepareJails(checkout, service);
  const log = name => {
    const filename = path.join(live, 'gitlab/logs', name, 'current');
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, '');
    return filename;
  };

  prepare();
  running = true;
  prepare();
  assert.equal(reloads.length, 0, 'the host-only startup needs no reload');
  const fallback = log('sshd');
  failure = 'before';
  assert.throws(prepare, /before applying/);
  assert(fs.readFileSync(include, 'utf8').includes(fallback));
  failure = undefined;
  prepare();
  assert.equal(monitored, fallback);
  assert.equal(reloads.length, 2, 'matching file bytes do not suppress a necessary reload');
  prepare();
  assert.equal(reloads.length, 2);
  const preferred = log('gitlab-sshd');
  failure = 'after';
  assert.throws(prepare, /reply was lost/);
  assert.equal(monitored, preferred);
  failure = undefined;
  prepare();
  assert.equal(reloads.length, 3, 'the actual accepted configuration needs no duplicate reload');
});

test('candidate host reboot uses its source-bound verifier without native host access', async (t) => {
  const { runHost } = require('../e2e/firewall-native');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-candidate-host-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const archive = path.join(directory, 'verifier.tar');
  fs.writeFileSync(archive, 'fixture image');
  const id = 'c'.repeat(24), daemon = 'd'.repeat(64), imageId = 'sha256:' + 'e'.repeat(64);
  const name = 'system-candidate-' + id;
  const spec = { sourceRevision: 'a'.repeat(40), sourceTree: 'b'.repeat(40),
    ciIdentity: { projectId: 5, pipelineId: 6, candidateJobId: 7 }, daemonImage: 'fixture-daemon',
    firewallVerifier: { id: imageId, archive } };
  const labels = { 'org.system-bootstrapper.source-revision': spec.sourceRevision,
    'org.system-bootstrapper.source-tree': spec.sourceTree, 'org.system-bootstrapper.test-kind': 'platform',
    'org.system-bootstrapper.test-project': '5', 'org.system-bootstrapper.test-job': '7' };
  const proof = { format: 'system-firewall-host-reboot-v1', freshSshGuard: true, nativeUfw: true,
    nativeFail2Ban: true, successorRuntime: true, rejectedRuntimeRolledBack: true, restarted: true,
    rebooted: true, originalBanExpiry: true, whitelistPreserved: true, permittedHealth: true, timerContention: true };
  const calls=[];
  const candidate = { id, name, daemon, spec, resources: [{kind:'container',name,id:daemon},{kind:'volume',name,id:name}],
    async call(args) {
      assert.deepEqual(args, ['container','inspect',daemon]);
      return JSON.stringify([{ Id: daemon, Name: '/' + name, State: { Running: true },
        HostConfig: { Privileged: true, PortBindings: {} }, Mounts: [{Type:'volume',Name:name,Destination:'/var/lib/docker'}],
        Config: { Image: spec.daemonImage, Cmd: ['--host=unix:///var/run/docker.sock'],
          Labels: { 'com.system-bootstrapper.test-run': id } } }]);
    },
    async inner(args, options) {
      calls.push(args);
      assert(options.boundedTransport);
      return JSON.stringify(args[0]==='image'?[{ Id:imageId, Config:{Labels:labels} }]:proof);
    },
  };
  await runHost(candidate);
  assert.deepEqual(candidate.evidence.firewallHost, proof);
  assert.deepEqual(calls[1], ['run','--rm','--pull','never','--network','none','--read-only',
    '--memory','4g','--cpus','2','--pids-limit','256','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--tmpfs','/tmp:rw,size=3g,mode=1777',
    '--entrypoint','node',imageId,'/system/tests/firewall/systemd-guest.js']);
  labels['org.system-bootstrapper.test-job'] = '42';
  await assert.rejects(runHost(candidate),/firewall-native-verification-image-mismatch/);
  assert.equal(calls.filter(args=>args[0]==='run').length,1);
});

test('exclusive lock contention has its own retryable outcome', t => {
  const { fileLock, FileLockBusy } = require('../../apps/bootstrapper/dist/common/runtime/fileLock');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-state-lock-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lock = path.join(directory, 'state.lock');
  const release = fileLock(lock);
  try {
    assert.throws(() => fileLock(lock), FileLockBusy);
    assert.throws(() => fileLock(lock, false, 30),
      error => error.message === 'Operation mutex is busy or unavailable.' && !(error instanceof FileLockBusy));
    assert.throws(() => fileLock(path.join(directory, 'missing', 'state.lock')),
      error => error.code === 'ENOENT' && !(error instanceof FileLockBusy));
  } finally {
    release();
  }
  fileLock(lock)();
});
