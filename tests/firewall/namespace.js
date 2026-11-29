'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const dgram = require('node:dgram');
const { spawn, execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const run = promisify(execFile);
const path = require('node:path');
const installed = path.join(__dirname, '../../dist/modules/firewall');
const native = fs.existsSync(path.join(installed, 'kernel.js'))
  ? installed + '/' : '../../apps/bootstrapper/dist/modules/firewall/';
const { FirewallKernel } = require(native + 'kernel');
const { defaultPolicy, whitelistEntry } = require(native + 'policy');
const { firewallTable, renderFirewall } = require(native + 'rules');

const namespace = (type, pid = 'self') => fs.readlinkSync('/proc/' + pid + '/ns/' + type);
function processParent(pid) {
  const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
  return Number(stat.slice(stat.lastIndexOf(') ') + 2).split(' ')[1]);
}

function launcherAncestor(target, cursor = process.ppid, readParent = processParent) {
  if (!Number.isSafeInteger(target) || target < 1) return false;
  const seen = new Set();
  while (Number.isSafeInteger(cursor) && cursor > 0 && seen.size < 32 && !seen.has(cursor)) {
    if (cursor === target) return true;
    if (cursor === 1) break;
    seen.add(cursor);
    cursor = readParent(cursor);
  }
  return false;
}
const types=['net','mnt','user'];
let outsideNet;

function main() {
  if (process.argv[2] !== '--private') {
    const guard = ['--private', String(process.pid)];
    const descriptors=types.map((type)=>fs.openSync('/proc/self/ns/'+type,fs.constants.O_RDONLY));
    const child = spawn('unshare', ['--user','--map-root-user','--net','--mount','--fork',
      process.execPath, __filename, ...guard], {
      stdio:['inherit','inherit','inherit',...descriptors], env:{...process.env,LC_ALL:'C'},
    });
    descriptors.forEach((fd)=>fs.closeSync(fd));
    child.on('exit', (status) => { process.exitCode = status ?? 1; });
    child.on('error', (error) => {console.error(error.message);process.exitCode=1;});
    return;
  }
  try {
    const parent=Number(process.argv[3]);
    assert(launcherAncestor(parent),'firewall fixture requires its live launcher ancestor');
    for (const [index,type] of types.entries()) {
      const handle=fs.readlinkSync('/proc/self/fd/'+(index+3));
      assert.match(handle,new RegExp('^'+type+':'));
      assert.notEqual(namespace(type),handle,'nested firewall test requires private '+type);
      if(type==='net')outsideNet=handle;
    }
  } catch {
    console.error('Firewall namespace fixture requires launcher and inherited namespace isolation.');
    process.exitCode=1;
    return;
  }
  verify().catch((error)=>{console.error(error);process.exitCode=1;});
}

const inNamespace = (command,args) => execFileSync(command,args,{timeout:5000,encoding:'utf8'}).trim();
const ip = (...args) => inNamespace('ip',args);
const tcpClient = `
  const net=require('node:net');
  const [address, port, localAddress]=process.argv.slice(1);
  const socket=net.createConnection({host:address,port:Number(port),localAddress:localAddress||undefined});
  socket.setTimeout(650);
  socket.on('data',data=>{process.stdout.write(data);socket.destroy();});
  socket.on('timeout',()=>{process.stdout.write('blocked');socket.destroy();});
  socket.on('error',error=>{console.error(error.code);process.exitCode=1;});
`;
const udpClient = `
  const dgram=require('node:dgram');
  const [source, sourcePort,dest,destPort]=process.argv.slice(1);
  const socket=dgram.createSocket(source.includes(':')?'udp6':'udp4');
  socket.bind({address:source,port:Number(sourcePort)},()=>{
    socket.send('private-fixture',Number(destPort),dest,()=>socket.close());
  });
`;
const tcp = (host, port) => new Promise((resolve,reject)=>{
  const server=net.createServer(socket=>socket.end('allowed'));
  server.once('error',reject);
  server.listen({host,port},()=>resolve(server));
});
const udp = (host, port) => new Promise((resolve,reject)=>{
  const socket=dgram.createSocket(host.includes(':')?'udp6':'udp4');
  socket.once('error',reject);
  socket.bind({address:host,port},()=>resolve(socket));
});

async function verify() {
  const kernel=new FirewallKernel(), handlers=[];
  const peer=spawn('unshare',['--net',process.execPath,'-e',
    'process.stdout.write("private-peer"); process.stdin.resume();'], {stdio:['pipe','pipe','inherit']});
  const childClosed=once(peer,'close');
  try {
    const [ready]=await once(peer.stdout,'data',{signal:AbortSignal.timeout(5000)});
    assert.equal(String(ready),'private-peer');
    const pid=peer.pid;
    assert.notEqual(namespace('net',pid),namespace('net'));
    assert.notEqual(namespace('net',pid),outsideNet);
    const execPeer=(...args)=>inNamespace('nsenter',['-t',String(pid),'-n',...args]);
    const runPeer=async (...args)=>(await run('nsenter',['-t',String(pid),'-n',...args],{timeout:5000})).stdout.trim();
    ip('link','add','uplink0','type','veth','peer','name','client0');
    ip('link','set','client0','netns',String(pid));
    ip('link','set','uplink0','up');
    ip('link','set','lo','up');
    execPeer('ip','link','set','client0','up');
    execPeer('ip','link','set','lo','up');
    ip('addr','add','192.0.2.1/24','dev','uplink0');
    ip('-6','addr','add','2001:db8::1/64','dev','uplink0','nodad');
    for (const addr of ['192.0.2.2/24','192.0.2.3/24','192.0.2.4/24']) {
      execPeer('ip','addr','add',addr,'dev','client0');
    }
    execPeer('ip','-6','addr','add','2001:db8::2/64','dev','client0','nodad');
    const observed={interfaces:['uplink0'],self:['192.0.2.1','2001:db8::1','192.0.2.4']};
    const policy=defaultPolicy();
    assert(!kernel.inspect().present);
    const firstInstall=renderFirewall(policy,observed);
    const table='inet '+firewallTable;
    kernel.apply('create table '+table+' { comment "Private competing owner"; }\n');
    const readTable=()=>inNamespace('nft',['-a','-j','list','table','inet',firewallTable]);
    const competing=readTable();
    assert.throws(()=>kernel.apply(firstInstall));
    assert.equal(readTable(),competing,'first installation must preserve the intervening owner');
    const handle=JSON.parse(competing).nftables.find(row=>row.table)?.table.handle;
    assert(Number.isSafeInteger(handle)&&handle>0);
    kernel.apply('delete table inet handle '+handle+'\n');
    kernel.apply(firstInstall);
    assert(kernel.inspect().present);
    handlers.push(await tcp('192.0.2.1',80),await tcp('192.0.2.1',22),
      await tcp('2001:db8::1',443),await tcp('2001:db8::1',2222));
    const connection=(family,port,source)=>runPeer(process.execPath,'-e',tcpClient,
      family===4?'192.0.2.1':'2001:db8::1',String(port),source||'');
    assert.equal(await connection(4,80,'192.0.2.2'),'allowed');
    assert.equal(await connection(6,443,'2001:db8::2'),'allowed');
    assert.equal(await connection(4,22,'192.0.2.2'),'blocked');
    assert.equal(await connection(6,2222,'2001:db8::2'),'blocked');
    let status=kernel.inspect();
    const saved=status.bans.find((ban)=>ban.address==='192.0.2.2');
    assert(saved);
    assert(Date.parse(saved.expiresAt)-Date.now()>604790000);
    assert(status.bans.some((ban)=>ban.address==='2001:db8::2'));
    assert.equal(await connection(4,80,'192.0.2.2'),'blocked');
    const denyUdp=await udp('192.0.2.1',5050);
    handlers.push(denyUdp);
    let deniedDatagrams=0;
    denyUdp.on('message',()=>{deniedDatagrams++;});
    await runPeer(process.execPath,'-e',udpClient,'192.0.2.3','21452','192.0.2.1','5050');
    assert(kernel.inspect().bans.some((ban)=>ban.address==='192.0.2.3'));
    assert.equal(deniedDatagrams,0);
    const client4=await udp('192.0.2.1',68),client6=await udp('2001:db8::1',546);
    handlers.push(client4,client6);
    const received4=once(client4,'message',{signal:AbortSignal.timeout(2000)}),received6=once(client6,'message',{signal:AbortSignal.timeout(2000)});
    await runPeer(process.execPath,'-e',udpClient,'192.0.2.2','67','192.0.2.1','68');
    await runPeer(process.execPath,'-e',udpClient,'2001:db8::2','547','2001:db8::1','546');
    assert.equal(String((await received4)[0]),'private-fixture');
    assert.equal(String((await received6)[0]),'private-fixture');

    assert.equal(await connection(4,22,'192.0.2.4'),'blocked');
    assert(!kernel.inspect().bans.some((ban)=>ban.address==='192.0.2.4'));
    assert.equal(await connection(4,80,'192.0.2.4'),'allowed');
    const local=async(port)=>(await run(process.execPath,['-e',tcpClient,'192.0.2.1',String(port)],{timeout:5000})).stdout;
    assert.equal(await local(80),'allowed');
    assert.equal(await local(22),'blocked');
    assert(!kernel.inspect().bans.some((ban)=>ban.address==='192.0.2.1'));

    const remote=spawn('nsenter',['-t',String(pid),'-n',process.execPath,'-e',
      'require("node:net").createServer(s=>s.end("peer reply")).listen(8443,"192.0.2.2",()=>process.stdout.write("ready"));'],
      {stdio:['ignore','pipe','inherit']});
    try {
      const [remoteReady]=await once(remote.stdout,'data');
      assert.equal(String(remoteReady),'ready');
      const response=await run(process.execPath,['-e',tcpClient,'192.0.2.2','8443'],{timeout:5000});
      assert.equal(response.stdout,'peer reply','reply traffic from a banned address remains legitimate');
    } finally {
      remote.kill();
    }

    const forwarded = await tcp('192.0.2.1', 8088);
    handlers.push(forwarded);
    execFileSync('nft',['-f','-'],{input:[
      'add table ip fixture_dnat',
      'add chain ip fixture_dnat ingress { type nat hook prerouting priority dstnat; }',
      'add rule ip fixture_dnat ingress tcp dport 15432 dnat to 192.0.2.1:8088',
    ].join('\n')+'\n'});
    assert.equal(await connection(4,15432,'192.0.2.4'),'blocked');
    assert(!kernel.inspect().bans.some((ban)=>ban.address==='192.0.2.4'));
    execFileSync('nft',['-f','-'],{input:'add rule ip fixture_dnat ingress tcp dport 443 dnat to 192.0.2.1:8088\n'});
    assert.equal(await connection(4,443,'192.0.2.4'),'allowed');

    const update={...policy,banSeconds:7200,threshold:3,
      whitelist:[whitelistEntry({network:'192.0.2.2/31'}),whitelistEntry({network:'2001:db8::2/127'})]};
    kernel.apply(renderFirewall(update,observed,true));
    status=kernel.inspect();
    assert(Math.abs(Date.parse(status.bans.find((ban)=>ban.address===saved.address).expiresAt)
      -Date.parse(saved.expiresAt))<2000);
    assert.equal(await connection(4,22,'192.0.2.2'),'allowed');
    assert.equal(await connection(6,2222,'2001:db8::2'),'allowed');
    assert(status.packets>0);
    assert.equal(new Set(status.blocked).size,5);
    assert(inNamespace('nft',['list','table','ip','fixture_dnat']).includes('15432'));
    const legacy=require('./legacyFixture');
    legacy.run();
    legacy.runNative(kernel,observed);
    console.log(JSON.stringify({format:'system-firewall-native-v1',dualStack:true,preDnat:true,
      repliesAndDhcp:true,selfExemption:true,originalBanExpiry:true,whitelistIsolation:true,localOriginBlocked:true,migrationRollback:true}));
  } finally {
    handlers.forEach(server=>server.close());
    peer.stdin.end();
    peer.kill();
    await childClosed;
  }
}

if (require.main === module) main();
module.exports = { launcherAncestor };
