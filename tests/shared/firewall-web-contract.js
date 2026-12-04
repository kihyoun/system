'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { fixture, owned, manage, probe, verifierSmoke } = require('../e2e/firewall-web');
const { scenario } = require('../e2e/candidate');
const { Candidate, LABEL, recover } = require('./disposable-candidate');

const hex = digit => digit.repeat(64);
const image = digit => 'sha256:' + hex(digit);
const gateway = '172.17.0.1', controllerAddress = '172.17.0.2';
const target = '172.26.0.2', dnsAddress = '172.26.0.3', caAddress = '172.26.0.4';

test('the host firewall probe identifies its ACME directory request and verifies its response', async t => {
  const { Resolver } = require('node:dns').promises;
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const http = require('node:http'), https = require('node:https');
  t.mock.method(Resolver.prototype, 'resolve4', async () => [target]);
  let hasNonce = true;
  const respond = (options, ready) => {
    const authority = options.hostname === 'pebble';
    let body = '<title>Sign in · GitLab</title>';
    let statusCode = 200;
    if (authority) {
      assert.equal(options.path, '/dir');
      assert.equal(options.servername, 'pebble');
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.ca, 'authority trust');
      if (!options.headers?.['User-Agent']) statusCode = 400;
      body = JSON.stringify(hasNonce ? { newNonce: 'https://pebble/nonce' } : {});
    }
    const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers: {} });
    queueMicrotask(() => ready(response));
    return new EventEmitter();
  };
  t.mock.method(http, 'get', respond);
  t.mock.method(https, 'get', respond);
  const input = { network: 'host', netns: fs.readlinkSync('/proc/self/ns/net'),
    destination: target, dns: dnsAddress, authority: caAddress, gitlabTrust: 'web trust', authorityTrust: 'authority trust' };
  assert.deepEqual(await probe(input), { reachable: true });
  hasNonce = false;
  await assert.rejects(probe(input), { code: 'ERR_ASSERTION' });
});

function prepared() {
  const calls = [];
  const id = 'a'.repeat(24), name = 'system-candidate-' + id;
  const daemon = hex('1'), outerBridge = hex('2'), acmeBridge = hex('3'), innerBridge = hex('4');
  const ca = hex('5'), dns = hex('6'), controller = hex('7'), runner = hex('8'), web = hex('9');
  const authority = { id: 'b'.repeat(24), name: 'authority', resources: [
    { kind: 'network', name: 'authority', id: acmeBridge },
  ] };
  const spec = {
    fullAcceptance: true, guidedPreviewAcceptance: true, gitlabUpgradeAcceptance: true,
    daemonImage: 'docker:dind@' + image('0'), firewallVerifier: { id: image('1') },
    images: { candidate: { id: image('2') }, nginx: { id: image('3') } },
    supportImages: { previousRunner: { id: image('4') } },
  };
  const candidate = {
    id, name, daemon, spec, now: () => 0,
    resources: [{ kind: 'container', name, id: daemon }, { kind: 'network', name, id: outerBridge }],
    results: [], checkpoint() {},
    async stage(stage, action) { calls.push(stage); return Candidate.prototype.stage.call(this, stage, action); },
  };
  const acme = { original: candidate, ready: true, attachments: [candidate], authority, dnsAddress, caAddress,
    dnsContainer: dns, caContainer: ca, images: { dns: { id: image('5') }, pebble: { id: image('6') } },
    trust: 'fixture certificate' };
  const outer = {
    Id: daemon, Name: '/' + name, State: { Running: true },
    Config: { Image: spec.daemonImage, Labels: { [LABEL]: id }, Cmd: ['--host=unix:///var/run/docker.sock'] },
    HostConfig: { NetworkMode: outerBridge, Privileged: true, PortBindings: {} },
    NetworkSettings: { SandboxID: hex('b'), SandboxKey: '/var/run/docker/netns/bbbbbbbbbbbb',
      Ports: { '2375/tcp': null },
      Networks: { [name]: { NetworkID: outerBridge }, [authority.name]: { NetworkID: acmeBridge, IPAddress: target } } },
    Mounts: [{ Type: 'volume', Name: name, Destination: '/var/lib/docker' }],
  };
  const peer = (id, address, imageId) => ({ Id: id, Image: imageId, State: { Running: true },
    NetworkSettings: { Networks: { [authority.name]: { NetworkID: acmeBridge, IPAddress: address } } } });
  const inspections = [
    { Id: controller, Name: '/system_bootstrapper_1', Image: spec.images.candidate.id, State: { Running: true },
      NetworkSettings: { Networks: { bridge: { NetworkID: innerBridge, Gateway: gateway, IPAddress: controllerAddress } } } },
    { Id: runner, Name: '/runner_docker_1', Image: spec.supportImages.previousRunner.id, State: { Running: true },
      HostConfig: { NetworkMode: 'system_gitlab' } },
    { Id: web, Name: '/system_web_1', Image: spec.images.nginx.id, State: { Running: true },
      HostConfig: { NetworkMode: 'host' } },
  ];
  const options = { sameEngine: false, breakPeer: false, breakCleanup: false };
  candidate.call = async args => {
    if (args[0] === 'network') {
      assert.deepEqual(args, ['network', 'inspect', 'host', outerBridge, acmeBridge]);
      return JSON.stringify([
        { Id: hex('a'), Name: 'host', Driver: 'host' },
        { Id: outerBridge, Name: name, Driver: 'bridge', Labels: { [LABEL]: id } },
        { Id: acmeBridge, Name: authority.name, Driver: 'bridge', Internal: true, Labels: { [LABEL]: authority.id } },
      ]);
    }
    if (args[0] === 'container') {
      assert.deepEqual(args, ['container', 'inspect', daemon, dns, ca]);
      return JSON.stringify([outer, peer(dns, dnsAddress, image('5')), peer(ca, caAddress, image('6'))]);
    }
    if (args[0] === 'info') return 'outer-engine-id';
    assert.deepEqual(args, ['exec', daemon, 'readlink', '/proc/self/ns/net']);
    return 'net:[4026539000]';
  };
  candidate.inner = async (args, transport) => {
    if (args[0] === 'info') return options.sameEngine ? 'outer-engine-id' : 'inner-engine-id';
    if (args[0] === 'image') return JSON.stringify([{ Id: image('1'), Config: {} }]);
    if (args[0] === 'network') return JSON.stringify([{ Id: innerBridge, Name: 'bridge', Driver: 'bridge',
      Containers: { [controller]: { IPv4Address: controllerAddress + '/16' } }, IPAM: { Config: [{ Gateway: gateway }] } }]);
    if (args[0] === 'container') return JSON.stringify(inspections);
    if (args[0] === 'exec' && args[2] === 'cat') return '-----BEGIN CERTIFICATE----- fixture';
    assert(transport.boundedTransport);
    const input = JSON.parse(transport.input);
    assert.equal(input.netns, 'net:[4026539000]');
    assert.equal(input.destination, target);
    if (input.action) {
      assert.equal(args[args.indexOf('--network') + 1], 'host');
      assert(args.includes('NET_ADMIN') && !args.includes('--privileged') && !args.includes('--mount'));
      assert.equal(input.gateway, gateway);
      assert.equal(input.source, controllerAddress);
      calls.push(input.action);
      if (input.action === 'clean' && options.breakCleanup) throw Error('fixture-cleanup-refused');
      return JSON.stringify({ check: { absent: true }, install: { present: true, translated: 0 },
        hairpin: { translated: true }, clean: { absent: true }, active: { present: true } }[input.action]);
    }
    const network = args[0] === 'exec' ? 'controller' : args[args.indexOf('--network') + 1];
    assert(!args.includes('NET_ADMIN') && !args.includes('--privileged') && !args.includes('--mount'));
    assert([innerBridge, 'host', 'controller', 'container:' + runner].includes(network));
    calls.push(network);
    if (options.breakPeer && network === 'controller') throw Error('fixture-https-refused');
    return '{"reachable":true}';
  };
  return { candidate, acme, outer, calls, options, innerBridge, runner };
}

test('private GitLab proof exercises ordinary and translated web paths with policy active through guided CI', async () => {
  const { candidate, acme, calls, innerBridge, runner } = prepared();
  await fixture(candidate, acme, async () => { calls.push('guided-ci'); });
  assert.deepEqual(calls, [
    'firewall-candidate-https-dns-hairpin', 'check', 'install', 'controller', 'hairpin', 'host',
    innerBridge, 'container:' + runner, 'guided-ci', 'firewall-candidate-rules-active-through-ci', 'active',
    'firewall-candidate-rules-cleanup', 'clean',
  ]);
  assert.deepEqual(candidate.results, [
    'firewall-candidate-https-dns-hairpin', 'firewall-candidate-rules-active-through-ci', 'firewall-candidate-rules-cleanup',
  ].map(name => ({ name, milliseconds: 0, status: 'passed' })));
});

test('the private owner check rejects a host network, published port, mismatched container or identical daemon', async () => {
  for (const alter of [
    f => { f.outer.HostConfig.NetworkMode = 'host'; },
    f => { f.outer.NetworkSettings.SandboxKey = '/var/run/docker/netns/default'; },
    f => { f.outer.NetworkSettings.Ports['2375/tcp'] = [{ HostPort: '2375' }]; },
    f => { f.outer.Mounts.push({ Type: 'bind', Destination: '/sys' }); },
    f => { f.outer.Config.Labels[LABEL] = 'foreign'; },
    f => { f.options.sameEngine = true; },
  ]) {
    const preparedFixture = prepared();
    alter(preparedFixture);
    const { candidate, acme, calls } = preparedFixture;
    await assert.rejects(owned(candidate, acme), /firewall-web-(?:outer-containers|inner-engine)-proof-invalid/);
    assert.deepEqual(calls, []);
  }
});

test('failed HTTPS stops the guided job and still verifies fixture cleanup', async () => {
  const { candidate, acme, calls, options } = prepared();
  options.breakPeer = true;
  await assert.rejects(fixture(candidate, acme, () => assert.fail('must not run')), /firewall-web-controller-probe-transport-failed/);
  assert.deepEqual(calls.slice(-2), ['firewall-candidate-rules-cleanup', 'clean']);
});

test('probe and guided CI failures remain primary when bounded cleanup also fails', async () => {
  for (const phase of ['probe', 'guided CI']) {
    const { candidate, acme, calls, options } = prepared();
    options.breakPeer = phase === 'probe';
    options.breakCleanup = true;
    const guidedError = Error('fixture-guided-ci-refused');
    await assert.rejects(fixture(candidate, acme, async () => { throw guidedError; }), error => {
      assert(error instanceof AggregateError);
      assert.equal(error.message, 'firewall-candidate-and-cleanup-failed');
      assert.equal(error.errors.length, 2);
      assert.equal(error.cause, error.errors[0]);
      assert.equal(error.errors[0].message, phase === 'probe' ? 'firewall-web-controller-probe-transport-failed' : guidedError.message);
      if (phase === 'guided CI') assert.equal(error.errors[0], guidedError);
      assert.equal(error.errors[1].message, 'firewall-web-rules-clean-transport-failed');
      return true;
    });
    assert.deepEqual(calls.slice(-2), ['firewall-candidate-rules-cleanup', 'clean']);
  }
});

test('cleanup failure fails a candidate after successful verification', async () => {
  const { candidate, acme, options } = prepared();
  options.breakCleanup = true;
  await assert.rejects(fixture(candidate, acme, async () => {}), error => {
    assert(!(error instanceof AggregateError));
    assert.equal(error.message, 'firewall-web-rules-clean-transport-failed');
    return true;
  });
});

test('deadline cancellation retains its primary exception and uses only the existing cleanup allowance', async () => {
  const { candidate, acme } = prepared();
  const main = Object.assign(Error('candidate-overall-timeout'), { systemCode: 'ETIMEDOUT', noRetry: true });
  const inner = candidate.inner;
  candidate.inner = (args, options) => {
    const input = options?.input && JSON.parse(options.input);
    if (input && Object.hasOwn(input, 'network')) throw main;
    if (input?.action === 'clean') assert.equal(candidate.cleanupDeadline, 30000);
    return inner(args, options);
  };
  await assert.rejects(fixture(candidate, acme, () => assert.fail('must not run')), error => error === main);
  assert.equal(candidate.cleanupDeadline, undefined);
  assert.deepEqual(candidate.results[0], { name: 'firewall-candidate-https-dns-hairpin', milliseconds: 0,
    status: 'failed', reason: main.message, systemCode: 'ETIMEDOUT' });
  assert.equal(candidate.results[1].status, 'passed');
});

test('probes reject a host-namespace mismatch before looking up DNS', async () => {
  await assert.rejects(probe({ network: 'host', netns: 'net:[1]' }), { code: 'ERR_ASSERTION' });
});

test('firewall web receipt retains only confirmed, operation-specific native markers and bounded transport facts', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-web-diagnostics-'));
  const previous = { ...process.env };
  t.after(() => { process.env = previous; fs.rmSync(directory, { recursive: true, force: true }); });
  const modules = path.resolve(__dirname, '../../apps/bootstrapper/dist');
  const preload = path.join(directory, 'fixture.cjs');
  const secret = 'private-firewall-web-output';
  fs.writeFileSync(preload, `
const Module=require('node:module'), load=Module._load;
Module._load=function(name,...args){
  if(name==='node:dns')return {promises:{Resolver:class{
    setServers(){}
    async resolve4(){
      if(process.env.FIREWALL_WEB_FIXTURE_MODE==='tls')return [${JSON.stringify(target)}];
      throw Error(${JSON.stringify(secret)});
    }
  }}};
  if(name==='node:https')return {get(){
    const request=new (require('node:events').EventEmitter)();
    process.nextTick(()=>request.emit('error',Error(${JSON.stringify(secret)})));
    return request;
  }};
  return load.call(this,name,...args);
};
const {nativeProcess}=require(${JSON.stringify(path.join(modules, 'common/runtime/process'))});
const realRun=nativeProcess.run.bind(nativeProcess);
const address=(ifname,local,info_kind)=>({ifname,addr_info:[{scope:'global',local}],linkinfo:{info_kind}});
nativeProcess.run=(binary,args,options)=>{
  if(binary==='ip')return {stdout:JSON.stringify(args.includes('route')?[]:[
    address('eth1',${JSON.stringify(target)},'veth'),address('docker0',${JSON.stringify(gateway)},'bridge')
  ])};
  if(binary==='nft'&&args.join(' ')==='-j list tables')return {stdout:'{"nftables":[]}'};
  if(binary==='nft'&&args.includes('-f')&&process.env.FIREWALL_WEB_FIXTURE_MODE.startsWith('kernel-')){
    require('node:assert/strict').equal(options.timeout,15000);
    return realRun(binary,args,options);
  }
  throw Error(${JSON.stringify(secret)});
};`);
  const trace = path.join(directory, 'kernel.jsonl');
  fs.writeFileSync(path.join(directory, 'nft'), '#!' + process.execPath + '\n' + `
const fs=require('node:fs'), {createHash}=require('node:crypto');
const mode=process.env.FIREWALL_WEB_FIXTURE_MODE, args=process.argv.slice(2);
const transaction=fs.readFileSync(0,'utf8');
fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({args,sha256:createHash('sha256').update(transaction).digest('hex')})+'\\n');
if(mode==='kernel-commit'&&args[0]==='-c')process.exit(0);
const lines=transaction.split('\\n');
const log=lines.find(line=>line.includes(' log prefix "sb-firewall '));
const nat=lines.find(line=>line.includes(' hairpin iifname '));
const rejected=mode==='kernel-commit'?[nat]:mode==='kernel-ambiguous'?[log,nat]:
  mode==='kernel-near-match'?[log+' extra']:[log];
process.stderr.write(['/dev/stdin:1:1-8: Error: '+${JSON.stringify(secret)},...rejected,'^^^^^^^^',''].join('\\n'));
process.exitCode=1;
`, { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'docker'), '#!' + process.execPath + '\n' + `
const fs=require('node:fs'), {spawnSync}=require('node:child_process');
const mode=process.env.FIREWALL_WEB_FIXTURE_MODE;
if(mode==='native'||mode==='tls'||mode.startsWith('kernel-')){
  const child=spawnSync(process.execPath,['-r',${JSON.stringify(preload)},'-e',process.argv.at(-1)],
    {encoding:'utf8',input:fs.readFileSync(0)});
  process.stdout.write(child.stdout||'');process.stderr.write(child.stderr||'');process.exitCode=child.status;
}else{
  const origin=mode==='foreign'?'host':'controller';
  process.stderr.write('Firewall web fixture failure '+origin+'-probe dns-request\\n'+${JSON.stringify(secret+'\n')});
  if(mode==='timeout')setInterval(()=>{},1000);else process.exitCode=mode==='other-exit'?7:1;
}
`, { mode: 0o700 });
  process.env.PATH = directory;
  const stage = 'firewall-candidate-https-dns-hairpin';
  for (const [operation, mode, reason, details] of [
    ['install', 'native', 'rules-install-kernel-check-failed', { exitCode: 1 }],
    ['install', 'kernel-logging', 'rules-install-kernel-check-policy-logging-failed', { exitCode: 1 }],
    ['install', 'kernel-commit', 'rules-install-kernel-commit-fixture-translation-failed', { exitCode: 1 }],
    ['install', 'kernel-ambiguous', 'rules-install-kernel-check-failed', { exitCode: 1 }],
    ['install', 'kernel-near-match', 'rules-install-kernel-check-failed', { exitCode: 1 }],
    ['controller', 'native', 'controller-probe-dns-request-failed', { exitCode: 1 }],
    ['controller', 'tls', 'controller-probe-gitlab-tls-request-failed', { exitCode: 1 }],
    ['controller', 'foreign', 'controller-probe-unrecognized-exit', { exitCode: 1 }],
    ['controller', 'other-exit', 'controller-probe-unrecognized-exit', { exitCode: 7 }],
    ['controller', 'timeout', 'controller-probe-transport-failed', { systemCode: 'ETIMEDOUT' }],
    ['check', 'private-reply', 'rules-check-proof-invalid', {}],
  ]) {
    const { candidate, acme, calls } = prepared();
    const spec = { ...candidate.spec, supportImages: {}, images: Object.fromEntries(
      ['candidate', 'wizard', 'gitlab', 'runner', 'nginx'].map(role => [role, { id: image('a'), archive: path.join(directory, role) }])),
    example: fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8') };
    const execute = new Candidate(spec).exec;
    process.env.FIREWALL_WEB_FIXTURE_MODE = mode;
    fs.rmSync(trace, { force: true });
    Object.assign(candidate, { stage: Candidate.prototype.stage, results: [], checkpoint() {} });
    const inner = candidate.inner;
    candidate.inner = (args, options) => {
      const input = options?.input && JSON.parse(options.input);
      if (input?.action === 'clean' && mode === 'foreign') {
        calls.push('clean');
        throw Object.assign(Error(secret), { systemCode: 'EACCES' });
      }
      const observed = input?.action || (input && args[0] === 'exec' ? 'controller' : undefined);
      if (observed !== operation) return inner(args, options);
      calls.push(observed);
      if (mode === 'private-reply') return secret;
      assert.equal(options.timeout, 30000);
      const program = args.at(-1).replace('/system/apps/bootstrapper/dist', modules);
      if (operation === 'install') input.netns = fs.readlinkSync('/proc/self/ns/net');
      return execute(['exec', ...args.slice(0, -1), program], {
        ...options, input: JSON.stringify(input), timeout: mode === 'timeout' ? 250 : 5000,
      });
    };
    const expected = 'firewall-web-' + reason;
    await assert.rejects(fixture(candidate, acme, () => assert.fail('must not run')), error => {
      assert.equal((mode === 'foreign' ? error.cause : error).message, expected);
      if (mode === 'foreign') assert.equal(error.errors[1].systemCode, 'EACCES');
      assert(!String(error.stack).includes(secret));
      return true;
    });
    assert.equal(calls.includes('clean'), operation !== 'check');
    const report = path.join(directory, reason + '-' + mode);
    candidate.report = Candidate.prototype.report;
    candidate.report(report);
    const raw = fs.readFileSync(path.join(report, 'results.json'), 'utf8');
    assert(!raw.includes(secret) && !raw.includes('fixture certificate') && !raw.includes(target));
    if (mode.startsWith('kernel-')) {
      const calls = fs.readFileSync(trace, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      const expected = [['-c', '-f', '-'], ...(mode === 'kernel-commit' ? [['-f', '-']] : [])];
      assert.deepEqual(calls.map(call => call.args), expected);
      assert.equal(new Set(calls.map(call => call.sha256)).size, 1);
      assert(!raw.includes('add rule') && !raw.includes('log prefix'));
    }
    const receipt = JSON.parse(raw);
    const failed = { name: stage, milliseconds: 0, status: 'failed', reason: expected, ...details };
    assert.deepEqual(receipt.results[0], failed);
    if (mode === 'foreign') assert.deepEqual(receipt.results[1], {
      name: 'firewall-candidate-rules-cleanup', milliseconds: 0, status: 'failed',
      reason: 'firewall-web-rules-clean-transport-failed', systemCode: 'EACCES',
    });
    assert.deepEqual(recover(receipt).results, receipt.results);
  }
});

test('translation removal and table cleanup mark the existing nft check and commit', async t => {
  const modules = path.resolve(__dirname, '../../apps/bootstrapper/dist');
  const { nativeProcess } = require(path.join(modules, 'common/runtime/process'));
  const { FirewallKernel } = require(path.join(modules, 'modules/firewall/kernel'));
  const { firewallTable } = require(path.join(modules, 'modules/firewall/rules'));
  const id = 'a'.repeat(24), table = 'sb_candidate_' + id;
  const input = { id, netns: fs.readlinkSync('/proc/self/ns/net'), destination: target, source: controllerAddress, gateway };
  t.mock.method(FirewallKernel.prototype, 'inspect', () => ({ present: true }));
  for (const [action, expected] of [['hairpin', ['kernel-check']], ['clean', ['kernel-check', 'kernel-commit']]]) {
    const phases = [], calls = [], rejected = Error('fixture native rejection');
    const native = t.mock.method(nativeProcess, 'run', (binary, args, options) => {
      assert.equal(binary, 'nft');
      if (args[0] === '-j') {
        const tableRow = { family: 'ip', name: table, comment: 'system-bootstrapper candidate ' + id };
        const rows = { tables: [{ table: tableRow }, { table: { family: 'inet', name: firewallTable } }],
          table: [{ table: tableRow }], counter: [{ counter: { family: 'ip', table, name: 'translated', packets: 1 } }] };
        return { stdout: JSON.stringify({ nftables: rows[args[2]] }) };
      }
      calls.push({ args, input: options.input });
      assert.equal(options.controlledFailureCodes, undefined);
      if (action === 'hairpin' || args[0] === '-f') throw rejected;
      return { stdout: '' };
    });
    try {
      await assert.rejects(manage({ ...input, action }, modules, phase => phases.push(phase)), error => error === rejected);
      assert.deepEqual(phases.filter(phase => phase === 'kernel-check' || phase === 'kernel-commit'), expected);
      assert.deepEqual(calls.map(call => call.args), [['-c', '-f', '-'], ...(action === 'clean' ? [['-f', '-']] : [])]);
      assert.equal(new Set(calls.map(call => call.input)).size, 1);
    } finally {
      native.mock.restore();
    }
  }
});

test('the normal candidate runs the firewall check after HTTPS preparation and around real guided CI', async () => {
  const order = [];
  const dummy = {
    spec: { fullAcceptance: true, recoveryAcceptance: true, guidedPreviewAcceptance: true,
      acmeRenewalAcceptance: true, firewallVerifier: { id: image('1') } },
    async start() { order.push('start'); },
    async smoke() { order.push('smoke'); },
    async platform() { order.push('platform'); },
  };
  class Authority {
    async start() { order.push('acme'); }
  }
  await scenario(dummy, () => '', {}, {
    LocalAcme: Authority,
    prepareGuided() { order.push('prepare-https'); },
    async firewall(candidate, acme, guided) {
      assert(candidate === dummy && acme instanceof Authority);
      assert.equal(candidate.gitlabUrl, 'https://gitlab.candidate.test');
      order.push('apply');
      await guided();
      order.push('cleanup');
    },
    guided() { order.push('guided-ci'); },
    recovery() { order.push('recovery'); },
  });
  assert.deepEqual(order, ['start', 'smoke', 'platform', 'acme', 'prepare-https', 'apply', 'guided-ci', 'cleanup', 'recovery']);
});


test('the source-bound verifier smoke exits with stdin held open and preserves native helper bounds', async t => {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const modules = path.resolve(__dirname, '../../apps/bootstrapper/dist');
  const { nativeProcess } = require(path.join(modules, 'common/runtime/process'));
  const run = nativeProcess.run.bind(nativeProcess);
  const native = t.mock.method(nativeProcess, 'run', run);
  try {
    assert.deepEqual(await manage({ action: 'module-smoke' }, modules), { loaded: true });
    assert.deepEqual(native.mock.calls.map(call => call.arguments), [
      ['unshare', ['--help'], { timeout: 5000, maxBuffer: 65536 }],
      ['nsenter', ['--help'], { timeout: 5000, maxBuffer: 65536 }],
    ]);
  } finally {
    native.mock.restore();
  }

  const verifier = image('1');
  const candidate = { async inner(args, options) {
    assert(args.includes('--read-only') && args.includes('--cap-drop') && args.includes('--rm'));
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    assert(!args.includes('--cap-add') && !args.includes('--privileged') && !args.includes('--mount'));
    assert(!args.includes('-i') && !args.includes('--interactive'), 'the fixed smoke does not attach container stdin');
    assert.equal(options?.input, undefined);
    assert.equal(options?.inputFile, undefined);
    assert.notEqual(options?.boundedTransport, true);
    assert(options?.timeout == null, 'the Docker transport uses the candidate deadline');

    const [entrypoint, imageId, ...command] = args.slice(args.indexOf('--entrypoint') + 1);
    assert.equal(path.basename(entrypoint), 'timeout');
    assert.equal(imageId, verifier);
    assert.match(command.slice(0, -3).join(' '), /^(?:-k |--kill-after[= ])[1-5]s? 30s?$/);
    const [node, evaluate, program] = command.slice(-3);
    assert.equal(path.basename(node), 'node');
    assert.equal(evaluate, '-e');
    assert(program.includes('/system/apps/bootstrapper/dist'));
    const localProgram = program.replace('/system/apps/bootstrapper/dist', modules);
    const child = spawn(entrypoint, [...command.slice(0, -3), process.execPath, evaluate, localProgram],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let stderr = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    try {
      assert.deepEqual(await once(child, 'close', { signal: AbortSignal.timeout(40000) }), [0, null],
        'the emitted program should complete with its stdin pipe held open');
      assert.equal(child.stdin.writableEnded, false);
      assert.equal(stderr, '');
      return output;
    } finally {
      child.stdin.destroy();
      child.kill();
    }
  } };
  await verifierSmoke(candidate, verifier);
  await assert.rejects(verifierSmoke({ async inner() { return '{"loaded":false}'; } }, verifier),
    /firewall-verifier-module-layout-invalid/);
  const transportFailure = Object.assign(Error('docker-exec-failed'), { systemCode: 'ETIMEDOUT' });
  await assert.rejects(verifierSmoke({ async inner() { throw transportFailure; } }, verifier),
    error => error === transportFailure);
});

function nativeCandidate(t, stopAt, failure, deadline) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-native-contract-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const verifier = { id: image('1'), archive: path.join(directory, 'verifier.tar') };
  fs.writeFileSync(verifier.archive, '');
  const spec = {
    daemonImage: 'docker:dind@' + image('2'),
    example: fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example'), 'utf8'),
    firewallVerifier: verifier,
    sourceRevision: 'a'.repeat(40), sourceTree: 'b'.repeat(40),
    ciIdentity: { projectId: 1, pipelineId: 2, candidateJobId: 3 },
    images: Object.fromEntries(['candidate', 'wizard', 'gitlab', 'runner', 'nginx'].map((role, index) =>
      [role, { id: image(String(index + 3)), archive: path.join(directory, role + '.tar') }])),
  };
  const calls = [], progress = [];
  const resources = new Map();
  let cleaning = false;
  const labels = {
    'org.system-bootstrapper.source-revision': spec.sourceRevision,
    'org.system-bootstrapper.source-tree': spec.sourceTree,
    'org.system-bootstrapper.test-kind': 'platform',
    'org.system-bootstrapper.test-project': '1',
    'org.system-bootstrapper.test-job': '3',
  };
  const step = (operation, response, options) => {
    calls.push(operation);
    if (operation === stopAt) {
      if (typeof failure === 'function') return failure(options);
      throw failure;
    }
    return response;
  };
  const docker = (args, options) => {
    const [kind, verb] = args;
    if (kind === 'create') {
      resources.set('container', {
        Id: hex('c'), Name: '/' + candidate.name, State: { Running: true },
        Config: { Image: spec.daemonImage, Labels: { [LABEL]: candidate.id }, Cmd: ['--host=unix:///var/run/docker.sock'] },
        HostConfig: { Privileged: true, PortBindings: {} },
        Mounts: [{ Type: 'volume', Name: candidate.name, Destination: '/var/lib/docker' }],
      });
      return hex('c');
    }
    if (verb === 'create' && (kind === 'network' || kind === 'volume')) {
      const Id = kind === 'network' ? hex('d') : candidate.name;
      resources.set(kind, { Id, Name: candidate.name, Labels: { [LABEL]: candidate.id } });
      return Id;
    }
    if (kind === 'start') return '';
    if (verb === 'ls') {
      cleaning = true;
      const resource = resources.get(kind);
      return resource ? JSON.stringify({ ID: resource.Id, Name: resource.Name }) : '';
    }
    if (verb === 'inspect') {
      const resource = JSON.stringify([resources.get(kind)]);
      return kind === 'container' && !cleaning ? step('owner-validation', resource) : resource;
    }
    if (verb === 'rm') {
      assert.equal(args.at(-1), resources.get(kind).Id);
      resources.delete(kind);
      return '';
    }
    assert.deepEqual(args.slice(0, 4), ['exec', '-i', candidate.daemon, 'docker']);
    switch (args[4]) {
      case 'info': return 'private-engine';
      case 'tag': return '';
      case 'load': return options.inputFile === verifier.archive ? step('verifier-archive-load', '') : '';
      case 'image':
        if (args.includes('--format')) return args.at(-1);
        return step('verifier-image-check', JSON.stringify([{ Id: verifier.id, Config: { Labels: labels } }]));
      case 'run':
        if (args.at(-1) === '/system/tests/firewall/systemd-guest.js') return step('host-reboot', undefined, options);
        if (args.at(-1) === '/system/tests/firewall/namespace.js') {
          assert.deepEqual(args.flatMap((value, index) => value === '--cap-add' ? [args[index + 1]] : []),
            ['SYS_ADMIN', 'SETFCAP']);
          assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL');
          assert.equal(args[args.indexOf('--network') + 1], 'none');
          assert(args.includes('--read-only') && args.includes('no-new-privileges'));
          assert(!args.some(value => ['--privileged', '--mount', '--volume'].includes(value)));
          assert(args.includes('/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777'));
          return step('namespace-proof', JSON.stringify({
            format: 'system-firewall-native-v1', dualStack: true, preDnat: true,
            repliesAndDhcp: true, selfExemption: true, originalBanExpiry: true,
            whitelistIsolation: true, localOriginBlocked: true, migrationRollback: true,
          }), options);
        }
        assert(args.at(-1).includes('module-smoke') && !args.slice(4).includes('-i'));
        assert.equal(options.input, undefined);
        return step('module-smoke', '{"loaded":true}');
      default: assert.fail('unexpected Docker operation');
    }
  };
  const candidate = new Candidate(spec, {
    docker, now: () => 0, checkpoint: instance => instance.report(directory),
    progress: result => progress.push(result),
  });
  if (deadline) candidate[deadline] = 1000;
  return { candidate, directory, docker, calls, progress };
}

const ingressOperations = [
  'owner-validation', 'verifier-archive-load', 'verifier-image-check', 'module-smoke', 'namespace-proof',
];
const hostOperations = [...ingressOperations, 'owner-validation', 'verifier-image-check', 'host-reboot'];

for (const operation of [...ingressOperations, 'host-reboot']) {
  test('native firewall receipt identifies ' + operation + ' without leaking transport details', async t => {
    const secret = 'private-firewall-transport-token';
    const exit = operation === 'host-reboot' ? { exitCode: 23 } : { systemCode: 'ETIMEDOUT' };
    const transportFailure = Object.assign(Error(operation === 'module-smoke' ? secret : 'docker-exec-failed'), {
      ...exit, path: '/private/' + secret, args: [secret], stdout: secret, stderr: secret,
      stack: secret, cause: Error(secret),
    });
    const { candidate, directory, docker, calls, progress } = nativeCandidate(t, operation, transportFailure);
    await assert.rejects(scenario(candidate));
    assert.deepEqual(calls, hostOperations.slice(0, hostOperations.indexOf(operation) + 1));
    assert(candidate.cleanup());
    candidate.report(directory);
    const json = fs.readFileSync(path.join(directory, 'results.json'), 'utf8');
    assert(!json.includes(secret));
    assert(!JSON.stringify(progress).includes(secret));
    assert(!fs.readFileSync(path.join(directory, 'junit.xml'), 'utf8').includes(secret));
    const receipt = JSON.parse(json);
    assert.equal(receipt.results.at(-1).name, 'cleanup');
    assert.equal(receipt.results.at(-1).status, 'passed');
    assert(!receipt.results.some(result => result.name === 'bootstrap'));
    assert.equal(receipt.results.find(result => result.name === 'firewall-native-private-ingress')?.status,
      operation === 'host-reboot' ? 'passed' : 'failed');
    assert.equal(receipt.evidence?.firewallNative?.format,
      operation === 'host-reboot' ? 'system-firewall-native-v1' : undefined);
    assert.equal(receipt.evidence?.firewallHost, undefined);
    const expected = {
      name: operation === 'host-reboot' ? 'firewall-native-host-reboot' : 'firewall-native-private-ingress',
      status: 'failed', milliseconds: 0, reason: 'firewall-native-' + operation + '-failed', ...exit,
    };
    const failure = receipt.results.at(-2);
    assert.deepEqual(progress.at(-1), failure);
    assert.deepEqual(recover(receipt, docker).results.at(-2), failure);
    assert.deepEqual(failure, expected);
  });
}

for (const [deadline, reason] of [['deadline', 'candidate-overall-timeout'], ['cleanupDeadline', 'candidate-cleanup-timeout']]) {
  test('native firewall preserves ' + reason + ' at the shared deadline', async t => {
    const transportFailure = Object.assign(Error('docker-exec-failed'), { systemCode: 'ETIMEDOUT' });
    const { candidate, calls } = nativeCandidate(t, 'module-smoke', transportFailure, deadline);
    await assert.rejects(scenario(candidate));
    assert.deepEqual(calls, ingressOperations.slice(0, ingressOperations.indexOf('module-smoke') + 1));
    assert.deepEqual(candidate.results.at(-1), {
      name: 'firewall-native-private-ingress', status: 'failed', milliseconds: 0, reason, systemCode: 'ETIMEDOUT',
    });
  });
}

test('native firewall retains explicit ownership and verifier archive refusals', async () => {
  const { run, runHost } = require('../e2e/firewall-native');
  const id = 'a'.repeat(24), name = 'system-candidate-' + id, daemon = hex('c');
  const candidate = {
    id, name, daemon, spec: {},
    resources: [{ kind: 'container', name, id: daemon }, { kind: 'volume', name, id: name }],
    async call() { assert.fail('an invalid owner or archive must not invoke Docker'); },
  };
  for (const verify of [run, runHost]) {
    await assert.rejects(verify({ ...candidate, id: 'foreign' }), { message: 'firewall-native-private-owner-required' });
    await assert.rejects(verify(candidate), { message: 'firewall-native-verification-image-required' });
  }
});

const isolationRefusal = 'Firewall namespace fixture requires launcher and inherited namespace isolation.';
const unshareRefusal = 'unshare: unshare failed: Operation not permitted';
const uidMapRefusal = 'unshare: write failed /proc/self/uid_map: Operation not permitted';

test('namespace fixture emits a fixed guard line for invalid ancestry and inherited isolation', () => {
  const { spawnSync } = require('node:child_process');
  const script = path.join(__dirname, '../firewall/namespace.js');
  const descriptors = ['net', 'mnt', 'user'].map(type => fs.openSync('/proc/self/ns/' + type, 'r'));
  try {
    for (const parent of ['0', String(process.pid)]) {
      const result = spawnSync(process.execPath, [script, '--private', parent], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', ...descriptors], timeout: 5000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, isolationRefusal + '\n');
    }
  } finally {
    descriptors.forEach(descriptor => fs.closeSync(descriptor));
  }
});

test('native namespace receipts classify only exact refusal lines from confirmed failures', async t => {
  const options = [
    [isolationRefusal, 'exit 1', 'firewall-native-namespace-isolation-required', { exitCode: 1 }],
    [unshareRefusal, 'exit 1', 'firewall-native-namespace-creation-refused', { exitCode: 1 }],
    [uidMapRefusal, 'exit 1', 'firewall-native-namespace-creation-refused', { exitCode: 1 }],
    [unshareRefusal + ' (private detail)', 'exit 7', 'firewall-native-namespace-proof-failed', { exitCode: 7 }],
    [unshareRefusal, 'exec sleep 2', 'firewall-native-namespace-proof-failed', { systemCode: 'ETIMEDOUT' }],
    [uidMapRefusal, 'kill -TERM $$', 'firewall-native-namespace-proof-failed', {}],
  ];
  const previousPath = process.env.PATH;
  try {
    for (const [line, outcome, reason, exit] of options) {
      const boundary = nativeOptions => execute(['exec'], { ...nativeOptions, timeout: 250 });
      const { candidate, directory, calls } = nativeCandidate(t, 'namespace-proof', boundary);
      const execute = new Candidate(candidate.spec).exec;
      const secret = 'private-unshare-output';
      fs.writeFileSync(path.join(directory, 'docker'),
        '#!/bin/sh\nprintf "%s\\n" "' + line + '" "' + secret + '" >&2\n' + outcome + '\n', { mode: 0o755 });
      process.env.PATH = directory + path.delimiter + previousPath;
      await assert.rejects(scenario(candidate));
      assert.deepEqual(calls, ingressOperations);
      const json = fs.readFileSync(path.join(directory, 'results.json'), 'utf8');
      assert(!json.includes(line) && !json.includes(secret));
      const receipt = JSON.parse(json);
      const stage = {
        name: 'firewall-native-private-ingress', milliseconds: 0, status: 'failed', reason, ...exit,
      };
      assert.deepEqual(receipt.results.at(-1), stage);
      assert.deepEqual(recover(receipt).results.at(-1), stage);
    }
  } finally {
    process.env.PATH = previousPath;
  }
});

const guestBootReceipt = { format: 'system-firewall-host-reboot-v1', freshSshGuard: true, nativeUfw: true, nativeFail2Ban: true,
  successorRuntime: true, rejectedRuntimeRolledBack: true, restarted: true, rebooted: true, originalBanExpiry: true,
  whitelistPreserved: true, permittedHealth: true, timerContention: true };

test('guest disk reboot proof binds the receipt to both boots and returns only verified fields', () => {
  const { readDiskBootProof } = require('../firewall/systemd-guest');
  const disk = '/private-fixture/guest.ext4';
  const guestToken = 'system-firewall-' + 'a'.repeat(32);
  const firstBootId = 'c5fb260f-354c-4c36-ab52-b7fcfdb2e846';
  const secondBootId = '1caeff64-35c0-40cf-9cf1-1dc32df6635c';
  const state = '/var/lib/system-bootstrapper/firewall-fixture/';
  const files = new Map([
    [state + 'verified-before-reboot.json', { bootId: firstBootId, private: 'prior guest state' }],
    [state + 'verified-after-reboot.json', {
      guestToken, firstBootId, secondBootId, private: 'later guest state',
      proof: { ...guestBootReceipt, private: 'untrusted receipt extension' },
    }],
  ]);
  const reads = [];
  const result = readDiskBootProof(disk, guestToken, (source, absoluteGuestPath) => {
    assert.equal(source, disk);
    assert(files.has(absoluteGuestPath));
    reads.push(absoluteGuestPath);
    return JSON.stringify(files.get(absoluteGuestPath)) + '\n';
  });
  assert.deepEqual(reads.sort(), [...files.keys()].sort());
  assert.equal(result, JSON.stringify(guestBootReceipt));
});

test('guest disk reboot proof rejects missing, stale and invalid evidence without leaking guest data', () => {
  const { inspect } = require('node:util');
  const { readDiskBootProof } = require('../firewall/systemd-guest');
  const privateText = 'private-guest-disk-transcript';
  const disk = '/private-fixture/' + privateText + '.ext4';
  const guestToken = 'system-firewall-' + 'b'.repeat(32);
  const firstBootId = '6a06fb31-182d-470e-bfa5-e23f09d2624b';
  const secondBootId = '7349a689-9cbc-4cce-b595-386acf9f60b0';
  const beforePath = '/var/lib/system-bootstrapper/firewall-fixture/verified-before-reboot.json';
  const valid = { guestToken, firstBootId, secondBootId, proof: guestBootReceipt };
  const before = JSON.stringify({ bootId: firstBootId, private: privateText });
  const after = JSON.stringify(valid);
  for (const [label, beforeFile, afterFile, expected] of [
    ['missing first boot', undefined, after, 'unavailable'],
    ['missing second boot', before, undefined, 'unavailable'],
    ['malformed first boot', '{"private":"' + privateText, after, 'invalid'],
    ['malformed second boot', before, '{"private":"' + privateText, 'invalid'],
    ['missing original boot identity', JSON.stringify({ private: privateText }), after, 'invalid'],
    ['receipt from a different guest', before, JSON.stringify({ ...valid, guestToken: 'system-firewall-' + 'c'.repeat(32) }), 'invalid'],
    ['missing guest token', before, JSON.stringify({ ...valid, guestToken: undefined }), 'invalid'],
    ['first boot mismatch', JSON.stringify({ bootId: secondBootId }), after, 'invalid'],
    ['first boot is not a UUID', JSON.stringify({ bootId: privateText }), JSON.stringify({ ...valid, firstBootId: privateText }), 'invalid'],
    ['second boot is not a UUID', before, JSON.stringify({ ...valid, secondBootId: privateText }), 'invalid'],
    ['replayed first boot identity', before, JSON.stringify({ ...valid, secondBootId: firstBootId }), 'invalid'],
    ['missing receipt', before, JSON.stringify({ ...valid, proof: undefined }), 'invalid'],
    ['unverified receipt', before, JSON.stringify({ ...valid, proof: { ...guestBootReceipt, rebooted: false, privateText } }), 'invalid'],
  ]) {
    const readFile = (_source, absoluteGuestPath) => {
      const file = absoluteGuestPath === beforePath ? beforeFile : afterFile;
      if (file === undefined) {
        throw Object.assign(new Error('missing ' + privateText), { code: 'ENOENT', path: disk });
      }
      return file;
    };
    assert.throws(() => readDiskBootProof(disk, guestToken, readFile), error => {
      const diagnostics = inspect(error, { depth: null, showHidden: true });
      for (const forbidden of [privateText, disk, guestToken, firstBootId, secondBootId]) {
        assert(!diagnostics.includes(forbidden), label + ' leaked private guest data');
      }
      assert.equal(error.message, 'firewall-native-host-disk-receipt-' + expected);
      return true;
    }, label);
  }
});

test('guest boot result requires a completed QEMU process and fully verified receipt', () => {
  const { bootProof } = require('../firewall/systemd-guest');
  const proof = guestBootReceipt;
  const privateText = 'private-serial-console-output';
  const valid = JSON.stringify({ ...proof, unused: privateText });
  const rebooting = 'firewall-systemd-guest-rebooting\r\n';
  const secondMarker = 'firewall-guest reboot-history-and-native-unban-verified at 18.00s\r\n';
  const processResult = { status: 0, signal: null, stderr: privateText };
  assert.equal(bootProof('first', { ...processResult, stdout: rebooting }), undefined);
  assert.equal(bootProof('second', { ...processResult, stdout: secondMarker + valid }), JSON.stringify(proof));
  for (const [phase, result, suffix, exitCode] of [
    ['first', { status: 9, stdout: 'firewall-guest legacy-rollback-verified at 18.00s\n' },
      'failed-after-legacy-rollback-verified', 9],
    ['first', { stdout: null, error: { code: 'ETIMEDOUT', message: privateText } }, 'timeout-after-no-milestone', 1],
    ['first', { status: 17, stdout: 'firewall-guest first-boot-started at 1.00s\r\n' +
      'firewall-guest offline-packages-installed at 20.00s\r\n' +
      'firewall-guest native-ban-readback at 50.00s ' + privateText + '\r\n' +
      'firewall-guest reboot-services-ready at 90.00s\r\n' +
      'firewall-guest initial-runtime-ready at 100.00s' }, 'failed-after-offline-packages-installed', 17],
    ['first', { stdout: rebooting, error: { code: 'ETIMEDOUT' } }, 'timeout-after-rebooting', 1],
    ['second', { stdout: secondMarker + valid, error: { code: 'ETIMEDOUT' } },
      'timeout-after-reboot-history-and-native-unban-verified', 1],
    ['second', { status: null, signal: 'SIGTERM', stdout: secondMarker + valid },
      'failed-after-reboot-history-and-native-unban-verified', 128 + os.constants.signals.SIGTERM],
    ['second', { stdout: secondMarker + '{"format":"system-firewall-host-reboot-v1",' + privateText },
      'failed-after-reboot-history-and-native-unban-verified', 1],
    ['second', { stdout: 'firewall-guest reboot-services-ready at 10.00s\r\n' + JSON.stringify({ ...proof, rebooted: false }) },
      'failed-after-reboot-services-ready', 1],
    ['second', { error: { code: 'ENOBUFS', message: privateText }, stdout: null }, 'failed-after-no-milestone', 1],
  ]) {
    assert.throws(() => bootProof(phase, { ...processResult, ...result }), error => {
      assert.equal(error.message, 'firewall-native-host-' + phase + '-boot-' + suffix);
      assert.equal(error.exitCode, exitCode);
      assert(!String(error.stack).includes(privateText));
      assert(!JSON.stringify(error).includes(privateText));
      return true;
    });
  }
});

test('guest failure preserves only the in-scope operation on complete serial lines', () => {
  const { bootProof, bootFailureCodes } = require('../firewall/systemd-guest');
  const offline = 'firewall-guest offline-packages-installed at 20.00s\r\n';
  const ready = 'firewall-guest initial-runtime-ready at 40.00s\r\n';
  const readyAfterReboot = 'firewall-guest reboot-services-ready at 20.00s\r\n';
  const legacy = name => 'firewall-guest legacy-rollback-operation ' + name;
  const operation = name => 'firewall-guest operation ' + name;
  const uplink = name => 'firewall-guest uplink-operation ' + name;
  const failed = 'firewall-native-host-first-boot-failed-after-';
  const failedAfterReboot = 'firewall-native-host-second-boot-failed-after-';
  const privateText = 'private-serial-marker';
  const duringMigration = failed + 'offline-packages-installed-during-apply-migration';
  assert.equal(Math.max(...Object.values(bootFailureCodes).map(code => code.length)), 122);
  for (const [phase, stdout, expected] of [
    ['first', offline + legacy('start-fail2ban') + '\r\n' +
      legacy('apply-migration') + '\r\n' + legacy('verify-portguard ' + privateText) + '\r\n' +
      legacy(privateText) + '\n' + legacy('rollback-migration'), duringMigration],
    ['first', legacy('apply-migration') + '\r\n' + offline, failed + 'offline-packages-installed'],
    ['first', offline + legacy('apply-migration') + '\n' +
      'firewall-guest legacy-rollback-verified at 30.00s\n' + legacy('verify-portguard') + '\n',
      failed + 'legacy-rollback-verified'],
    ['first', offline + legacy('apply-migration') + '\n' + ready + operation('detect-ssh-ban') + '\n' +
      operation('checkpoint-bans') + '\n' + operation('reconcile-jails') + '\n' + legacy('review-migration') + '\n',
      failed + 'initial-runtime-ready-during-checkpoint-bans'],
    ['first', ready + operation('apply-manual-ban') + '\n' +
      'firewall-guest native-ban-readback at 50.00s\n' + operation('read-ban-policy') + '\n',
      failed + 'native-ban-readback'],
    ['second', uplink('uplink-verify-guest') + '\r\n' + uplink('uplink-create-veth') + '\r\n' +
      uplink('uplink-configure-host ' + privateText) + '\n' + uplink(privateText) + '\n' +
      uplink('uplink-configure-peer'),
      failedAfterReboot + 'no-milestone-during-uplink-create-veth'],
    ['second', 'prefix ' + uplink('uplink-verify-guest') + '\n', failedAfterReboot + 'no-milestone'],
    ['first', uplink('uplink-create-veth') + '\n', failed + 'no-milestone'],
    ['second', uplink('uplink-create-veth') + '\n' +
      'firewall-guest second-boot-started at 1.00s\n' + uplink('uplink-configure-host') + '\n',
      failedAfterReboot + 'second-boot-started'],
    ['second', 'firewall-guest second-boot-started at 1.00s\n' + offline + legacy('apply-migration') + '\n',
      failedAfterReboot + 'second-boot-started'],
    ['second', readyAfterReboot + operation('stop-management') + '\r\n' +
      operation('probe-traffic-counter') + '\r\n' + operation('resume-management ' + privateText) + '\n' +
      operation('read-ban-policy') + '\n' + operation('read-unban-history'),
      failedAfterReboot + 'reboot-services-ready-during-probe-traffic-counter'],
    ['second', readyAfterReboot + operation('verify-unban') + '\n' +
      'firewall-guest reboot-history-and-native-unban-verified at 40.00s\n',
      failedAfterReboot + 'reboot-history-and-native-unban-verified'],
  ]) {
    assert.equal(bootFailureCodes['Firewall systemd guest boot failure: ' + expected], expected);
    assert.throws(() => bootProof(phase, { status: 0, stdout }), error => {
      assert.equal(error.message, expected);
      assert.equal(error.exitCode, 1);
      assert(!String(error.stack).includes(privateText));
      assert(!JSON.stringify(error).includes(privateText));
      return true;
    });
  }
});

test('native host boot diagnostics survive confirmed Docker exits and candidate receipt replay', async t => {
  const first = 'firewall-native-host-first-boot-timeout-after-no-milestone';
  const duringMigration = 'firewall-native-host-first-boot-failed-after-offline-packages-installed-during-apply-migration';
  const duringCheckpoint = 'firewall-native-host-first-boot-failed-after-initial-runtime-ready-during-checkpoint-bans';
  const second = 'firewall-native-host-second-boot-failed-after-reboot-services-ready';
  const duringTraffic = second + '-during-probe-traffic-counter';
  const duringUplink = 'firewall-native-host-second-boot-failed-after-no-milestone-during-uplink-check-boot-input';
  const previousPath = process.env.PATH;
  const secret = 'private-guest-transport-stderr';
  try {
    for (const [message, outcome, reason, exit] of [
      [first, 'exit 1', first, { exitCode: 1 }],
      [duringMigration, 'exit 1', duringMigration, { exitCode: 1 }],
      [duringCheckpoint, 'exit 1', duringCheckpoint, { exitCode: 1 }],
      [second, 'exit 143', second, { exitCode: 143 }],
      [duringTraffic, 'exit 143', duringTraffic, { exitCode: 143 }],
      [duringUplink, 'exit 1', duringUplink, { exitCode: 1 }],
      [second + ' ' + secret, 'exit 7', 'firewall-native-host-reboot-failed', { exitCode: 7 }],
      [first, 'exec sleep 2', 'firewall-native-host-reboot-failed', { systemCode: 'ETIMEDOUT' }],
      [first, 'exec sleep 2', 'candidate-overall-timeout', { systemCode: 'ETIMEDOUT' }],
    ]) {
      const boundary = options => execute(['exec'], { ...options, timeout: 250 });
      const { candidate, directory, calls, progress } = nativeCandidate(t, 'host-reboot', boundary);
      if (reason !== 'candidate-overall-timeout') candidate.deadline += 1000;
      const execute = new Candidate(candidate.spec).exec;
      const line = 'Firewall systemd guest boot failure: ' + message;
      fs.writeFileSync(path.join(directory, 'docker'),
        '#!/bin/sh\nprintf "%s\\n" "' + line + '" "' + secret + '" >&2\n' + outcome + '\n', { mode: 0o755 });
      process.env.PATH = directory + path.delimiter + previousPath;
      await assert.rejects(scenario(candidate));
      assert.deepEqual(calls, hostOperations);
      const json = fs.readFileSync(path.join(directory, 'results.json'), 'utf8');
      assert(!json.includes(secret) && !json.includes(line));
      const receipt = JSON.parse(json);
      const stage = { name: 'firewall-native-host-reboot', milliseconds: 0, status: 'failed', reason, ...exit };
      assert.deepEqual(progress.at(-1), stage);
      assert.deepEqual(receipt.results.at(-1), stage);
      assert.deepEqual(recover(receipt).results.at(-1), stage);
      assert.equal(receipt.evidence.firewallHost, undefined);
    }
  } finally {
    process.env.PATH = previousPath;
  }
});

function runBootFixture(phase, program, options, args = []) {
  const { runBootProcess } = require('../firewall/systemd-guest');
  return runBootProcess(phase, process.execPath, ['-e', program, ...args], {
    cwd: __dirname, env: process.env, ...options,
  });
}

test('second boot reads durable proof only after its child exits successfully', async () => {
  const milestone = 'reboot-history-and-native-unban-verified';
  const receipt = JSON.stringify(guestBootReceipt);
  const program = String.raw`
    process.stdout.write('firewall-guest reboot-history-and-native-unban-verified at 21.00s\r\n');
    process.exitCode = Number(process.argv[1]);
  `;
  const readAfterExit = exit => {
    const calls = [];
    const result = runBootFixture('second', program, {
      deadline: performance.now() + 5000,
      idleMs: 2000,
      onProgress: marker => calls.push(marker),
      completedProof: () => { calls.push('read-disk'); return receipt; },
    }, [String(exit)]);
    return { calls, result };
  };

  const failed = readAfterExit(23);
  await assert.rejects(failed.result, {
    message: 'firewall-native-host-second-boot-nonzero-exit-after-' + milestone,
    exitCode: 23,
  });
  assert.deepEqual(failed.calls, [milestone]);

  const succeeded = readAfterExit(0);
  assert.equal(await succeeded.result, receipt);
  assert.deepEqual(succeeded.calls, [milestone, 'read-disk']);
});

test('forward guest milestones sustain a slow boot across serial chunks', async () => {
  const idleMs = 2000;
  const started = performance.now();
  const program = String.raw`
    const { setTimeout: delay } = require('node:timers/promises');
    (async () => {
      process.stdout.write('firewall-guest first-boot-started at 1.00s\r\n');
      await delay(800);
      process.stdout.write('firewall-guest offline-packages-');
      await delay(250);
      process.stdout.write('installed at 2.00s\r\n');
      await delay(1550);
      process.stdout.write('firewall-guest initial-runtime-ready at 3.00s\r\n');
      await delay(400);
      process.stdout.write('firewall-systemd-guest-rebooting\r\n');
    })().catch(() => { process.exitCode = 97; });
  `;
  assert.equal(await runBootFixture('first', program, { deadline: started + 10_000, idleMs }), undefined);
  assert(performance.now() - started > idleMs);
});

test('guest noise cannot sustain an idle boot and the timed-out child is reaped', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-guest-idle-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const pidFile = path.join(directory, 'fixture.pid');
  const program = String.raw`
    const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], String(process.pid));
    process.on('SIGTERM', () => process.exit(0));
    process.stdout.write('firewall-guest first-boot-started at 1.00s\n');
    process.stdout.write('firewall-guest offline-packages-installed at 2.00s\n');
    process.stdout.write('firewall-guest legacy-rollback-');
    setTimeout(() => process.stdout.write('operation start-fail2ban\r\n'), 50);
    setInterval(() => {
      process.stdout.write('untrusted heartbeat\n');
      process.stdout.write('firewall-guest legacy-rollback-operation start-fail2ban\n');
      process.stdout.write('firewall-guest offline-packages-installed at 3.00s\n');
      process.stdout.write('firewall-guest first-boot-started at 4.00s\n');
      process.stdout.write('firewall-guest second-boot-started at 5.00s\n');
      process.stdout.write('firewall-guest initial-runtime-ready at 6.00s near-match\n');
      process.stderr.write('firewall-guest native-ban-readback at 7.00s\n');
      process.stdout.write('firewall-guest accepted-successor-ready at 8.00s');
    }, 200);
    setTimeout(() => process.exit(98), 9000);
  `;
  const progress = [];
  await assert.rejects(runBootFixture('first', program, {
    deadline: performance.now() + 7000, idleMs: 1700, onProgress: name => progress.push(name),
  }, [pidFile]), {
    message: 'firewall-native-host-first-boot-timeout-after-offline-packages-installed-during-start-fail2ban', exitCode: 1,
  });
  assert.deepEqual(progress, ['first-boot-started', 'offline-packages-installed']);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert(Number.isSafeInteger(pid) && pid > 1);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('second boot uplink diagnostics do not advance or sustain guest progress', async () => {
  const program = String.raw`
    process.stdout.write('firewall-guest uplink-');
    setTimeout(() => process.stdout.write('operation uplink-create-namespace\r\n'), 50);
    setInterval(() => {
      process.stdout.write('firewall-guest uplink-operation uplink-configure-host\n');
      process.stderr.write('firewall-guest uplink-operation uplink-configure-peer\n');
    }, 150);
  `;
  const progress = [];
  await assert.rejects(runBootFixture('second', program, {
    deadline: performance.now() + 5500, idleMs: 1500, onProgress: name => progress.push(name),
  }), {
    message: 'firewall-native-host-second-boot-timeout-after-no-milestone-during-uplink-configure-host', exitCode: 1,
  });
  assert.deepEqual(progress, []);
});

test('both guest boots consume the same absolute deadline', async () => {
  const deadline = performance.now() + 4300;
  const idleMs = 3000;
  const first = String.raw`
    process.stdout.write('firewall-guest first-boot-started at 1.00s\r\n');
    setTimeout(() => process.stdout.write('firewall-systemd-guest-rebooting\r\n'), 2200);
  `;
  const second = String.raw`
    process.stdout.write('firewall-guest second-boot-started at 1.00s\r\n');
    setTimeout(() => {
      process.stdout.write('firewall-guest reboot-services-ready at 2.00s\r\n');
      process.stdout.write('firewall-guest operation reconcile-jails\r\n');
    }, 800);
    setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(guestBootReceipt) + '\n')}), 2600);
  `;
  assert.equal(await runBootFixture('first', first, { deadline, idleMs }), undefined);
  await assert.rejects(runBootFixture('second', second, { deadline, idleMs }), {
    message: 'firewall-native-host-second-boot-budget-exhausted-after-reboot-services-ready-during-reconcile-jails', exitCode: 1,
  });
});

test('guest process failures before valid proof retain exit and signal status', async () => {
  const marker = 'firewall-guest second-boot-started at 1.00s\r\n';
  const receipt = JSON.stringify(guestBootReceipt);
  const success = 'process.stdout.write(' + JSON.stringify(marker + receipt + '\n') + ');';
  assert.equal(await runBootFixture('second', success, {
    deadline: performance.now() + 7000, idleMs: 2400,
  }), receipt);
  for (const [exit, expected] of [
    ['process.exit(23)', 23],
    ["process.kill(process.pid, 'SIGTERM')", 128 + os.constants.signals.SIGTERM],
    ['process.exit(0)', 1],
  ]) {
    const program = 'process.stderr.write("private-child-stderr\\n"); process.stdout.write(' +
      JSON.stringify(marker + '{"format":"system-firewall-host-reboot-v1","private":"private-child-stdout"}\n') +
      ', () => { ' + exit + '; });';
    await assert.rejects(runBootFixture('second', program, {
      deadline: performance.now() + 7000, idleMs: 2400,
    }), error => {
      assert.equal(error.message, 'firewall-native-host-second-boot-failed-after-second-boot-started');
      assert.equal(error.exitCode, expected);
      assert(!String(error.stack).includes('private-child-'));
      assert(!JSON.stringify(error).includes('private-child-'));
      return true;
    });
  }
});

test('external boot cancellation remains distinct from idle and total deadlines', async () => {
  const program = 'setTimeout(() => process.exit(98), 5000);';
  await assert.rejects(runBootFixture('first', program, {
    deadline: performance.now() + 7000, idleMs: 3500, signal: AbortSignal.timeout(1200),
  }), { message: 'firewall-native-host-first-boot-canceled-after-no-milestone', exitCode: 1 });
});
