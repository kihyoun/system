'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture, owned, manage, probe, verifierSmoke } = require('../e2e/firewall-web');
const { LABEL } = require('./disposable-candidate');

const hex = digit => digit.repeat(64);
const image = digit => 'sha256:' + hex(digit);
const gateway = '172.17.0.1', controllerAddress = '172.17.0.2';
const target = '172.26.0.2', dnsAddress = '172.26.0.3', caAddress = '172.26.0.4';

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
    async stage(stage, action) { calls.push(stage); return action(); },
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
    'check', 'firewall-candidate-https-dns-hairpin', 'install', 'controller', 'hairpin', 'host',
    innerBridge, 'container:' + runner, 'guided-ci', 'firewall-candidate-rules-active-through-ci', 'active',
    'firewall-candidate-rules-cleanup', 'clean',
  ]);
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
    await assert.rejects(owned(candidate, acme), /firewall-candidate-owner-invalid/);
    assert.deepEqual(calls, []);
  }
});

test('failed HTTPS stops the guided job and still verifies fixture cleanup', async () => {
  const { candidate, acme, calls, options } = prepared();
  options.breakPeer = true;
  await assert.rejects(fixture(candidate, acme, () => assert.fail('must not run')), /fixture-https-refused/);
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
      assert.equal(error.errors[0].message, phase === 'probe' ? 'fixture-https-refused' : guidedError.message);
      if (phase === 'guided CI') assert.equal(error.errors[0], guidedError);
      assert.equal(error.errors[1].message, 'firewall-candidate-rules-cleanup-failed');
      assert.equal(error.errors[1].cause.message, 'fixture-cleanup-refused');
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
    assert.equal(error.message, 'firewall-candidate-rules-cleanup-failed');
    assert.equal(error.cause.message, 'fixture-cleanup-refused');
    return true;
  });
});

test('probes reject a host-namespace mismatch before looking up DNS', async () => {
  await assert.rejects(probe({ network: 'host', netns: 'net:[1]' }), { code: 'ERR_ASSERTION' });
});

test('the normal candidate runs the firewall check after HTTPS preparation and around real guided CI', async () => {
  const { scenario } = require('../e2e/candidate');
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


test('verify the real web helper layout and native namespace commands in the socket-free verifier', async () => {
  assert.deepEqual(await manage({ action: 'module-smoke' }, require('node:path').resolve(__dirname,
    '../../apps/bootstrapper/dist')), { loaded: true });
  const verifier = image('1');
  const candidate = { async inner(args, options) {
    assert(args.includes(verifier) && args.includes('--read-only') && args.includes('--cap-drop'));
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    assert(!args.includes('--cap-add') && !args.includes('--privileged') && !args.includes('--mount'));
    assert(args.at(-1).includes("modules = '/system/apps/bootstrapper/dist'"));
    assert.deepEqual(JSON.parse(options.input), { action: 'module-smoke' });
    return '{"loaded":true}';
  } };
  await verifierSmoke(candidate, verifier);
});
