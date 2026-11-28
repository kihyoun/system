'use strict';

const assert = require('node:assert/strict');
const { isIPv4 } = require('node:net');
const { LABEL } = require('../shared/disposable-candidate');
const { firewallWebPhases, firewallWebReason, firewallWebMarkers } = require('../shared/stage-diagnostics');
const { firewallWebStages } = require('../../apps/bootstrapper/dist/modules/firewall/proof');

const objectId = /^[a-f0-9]{64}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const networkNamespace = /^net:\[\d+\]$/;
const transport = { timeout: 30000, boundedTransport: true };
const cancellation = new Set(['canceled-or-overall-timeout', 'candidate-overall-timeout', 'candidate-cleanup-timeout']);

async function command(operation, run) {
  const failureCodes = firewallWebMarkers[operation];
  try {
    return await run({ ...transport, failureCodes });
  } catch (error) {
    if (cancellation.has(error?.message)) throw error;
    const exit = error?.exitCode;
    const exited = !error?.systemCode && !error?.signal && error?.uncertain !== true &&
      Number.isInteger(exit) && exit > 0 && exit <= 255;
    const reason = exited && exit === 1 && Object.values(failureCodes).includes(error?.message)
      ? error.message : firewallWebReason(operation, exited ? 'unrecognized-exit' : 'transport-failed');
    const failure = Error(reason);
    if (exited) failure.exitCode = exit;
    if (['ETIMEDOUT', 'ENOBUFS', 'ENOENT', 'EACCES'].includes(error?.systemCode)) failure.systemCode = error.systemCode;
    if (error?.noRetry === true) failure.noRetry = true;
    if (error?.uncertain === true) failure.uncertain = true;
    throw failure;
  }
}

function proof(operation, check) {
  try {
    return check();
  } catch {
    throw Error(firewallWebReason(operation, 'proof-invalid'));
  }
}

async function inspect(operation, run, kind, ...ids) {
  const output = await command(operation, options => run([kind, 'inspect', ...ids], options));
  return proof(operation, () => {
    const rows = JSON.parse(output);
    assert(Array.isArray(rows));
    return rows;
  });
}

function privateAddress(ip) {
  if (!isIPv4(ip)) return false;
  const [first, second] = ip.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

async function owned(candidate, acme) {
  const { id, name, daemon, spec } = candidate;
  const authority = acme?.authority;
  const outerNetwork = candidate.resources?.find(row => row.kind === 'network' && row.name === name)?.id;
  const authorityNetwork = authority?.resources?.find(row => row.kind === 'network' && row.name === authority.name)?.id;
  const recorded = candidate.resources?.find(row => row.kind === 'container' && row.name === name)?.id;
  assert(/^[a-f0-9]{24}$/.test(id) && name === 'system-candidate-' + id &&
    spec.fullAcceptance === true && spec.guidedPreviewAcceptance === true && !spec.restore &&
    acme?.original === candidate && acme.ready === true && acme.attachments?.includes(candidate) &&
    recorded === daemon && [daemon, outerNetwork, authorityNetwork, acme.dnsContainer, acme.caContainer].every(value => objectId.test(value || '')) &&
    outerNetwork !== authorityNetwork && digest.test(spec.firewallVerifier?.id || ''),
  'firewall-candidate-owner-invalid');

  const call = candidate.call.bind(candidate);
  const [host, bridge, authorityBridge] = await inspect('outer-networks', call, 'network', 'host', outerNetwork, authorityNetwork);
  proof('outer-networks', () => assert(host.Name === 'host' && host.Driver === 'host' && objectId.test(host.Id) &&
    bridge.Id === outerNetwork && bridge.Name === name && bridge.Driver === 'bridge' && bridge.Labels?.[LABEL] === id &&
    authorityBridge.Id === authorityNetwork && authorityBridge.Name === authority.name &&
    authorityBridge.Driver === 'bridge' && authorityBridge.Internal === true && authorityBridge.Labels?.[LABEL] === authority.id &&
    ![bridge.Id, authorityBridge.Id].includes(host.Id)));
  const [outer, dns, ca] = await inspect('outer-containers', call, 'container', daemon, acme.dnsContainer, acme.caContainer);
  const destination = proof('outer-containers', () => {
    const networks = outer.NetworkSettings?.Networks;
    const mode = outer.HostConfig?.NetworkMode;
    const sandbox = outer.NetworkSettings?.SandboxKey;
    const sandboxId = outer.NetworkSettings?.SandboxID;
    assert(outer.Id === daemon && outer.Name === '/' + name && outer.Config?.Image === spec.daemonImage &&
      outer.Config.Labels?.[LABEL] === id && outer.State?.Running && outer.HostConfig.Privileged === true &&
      [bridge.Id, bridge.Name].includes(mode) && objectId.test(sandboxId || '') &&
      /^\/(?:var\/)?run\/docker\/netns\/[a-f0-9]{12,64}$/.test(sandbox || '') &&
      Object.keys(networks || {}).length === 2 &&
      networks[bridge.Name]?.NetworkID === bridge.Id && networks[authorityBridge.Name]?.NetworkID === authorityBridge.Id &&
      !Object.keys(outer.HostConfig.PortBindings || {}).length &&
      Object.values(outer.NetworkSettings.Ports || {}).every(bindings => bindings === null || (Array.isArray(bindings) && bindings.length === 0)) &&
      outer.Config.Cmd?.includes('--host=unix:///var/run/docker.sock') &&
      outer.Mounts?.some(mount => mount.Type === 'volume' && mount.Name === name && mount.Destination === '/var/lib/docker') &&
      outer.Mounts.every(mount => mount.Type === 'volume' && ((mount.Name === name && mount.Destination === '/var/lib/docker') ||
        (mount.Name === candidate.backupOwner?.name && mount.Destination === '/seed-device'))));

    const address = networks[authorityBridge.Name].IPAddress;
    for (const [service, expected, value, observed] of [
      [dns, acme.dnsContainer, acme.dnsAddress, acme.images.dns],
      [ca, acme.caContainer, acme.caAddress, acme.images.pebble],
    ]) {
      const network = service.NetworkSettings?.Networks?.[authorityBridge.Name];
      assert(service.Id === expected && service.Image === observed.id && service.State?.Running &&
        Object.keys(service.NetworkSettings.Networks).length === 1 &&
        network?.NetworkID === authorityBridge.Id && network.IPAddress === value);
    }
    assert([address, acme.dnsAddress, acme.caAddress].every(privateAddress) &&
      new Set([address, acme.dnsAddress, acme.caAddress]).size === 3);
    return address;
  });

  const outsideEngine = await command('outer-engine', options => call(['info', '--format', '{{.ID}}'], options));
  const insideEngine = await command('inner-engine', options => candidate.inner(['info', '--format', '{{.ID}}'], options));
  const netns = await command('outer-namespace', options => call(['exec', daemon, 'readlink', '/proc/self/ns/net'], options));
  proof('outer-engine', () => assert(/^[a-zA-Z0-9:-]{12,80}$/.test(outsideEngine)));
  proof('inner-engine', () => assert(/^[a-zA-Z0-9:-]{12,80}$/.test(insideEngine) && insideEngine !== outsideEngine));
  proof('outer-namespace', () => assert(networkNamespace.test(netns)));

  return { destination, dns: acme.dnsAddress, authority: acme.caAddress, netns };
}

// Runs in the exact verified DinD namespace. The production renderer is used
// unchanged. A distinct fixture table records only the single HTTPS translation.
async function manage(input, modules = '/system/apps/bootstrapper/dist', mark = () => {}) {
  mark('runtime');
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const { isIPv4 } = require('node:net');
  const { FirewallKernel } = require(modules + '/modules/firewall/kernel');
  const { defaultPolicy } = require(modules + '/modules/firewall/policy');
  const { FirewallNetworkDiscovery } = require(modules + '/modules/firewall/networkDiscovery');
  const { renderFirewall, firewallTable } = require(modules + '/modules/firewall/rules');
  const { nativeProcess, ProcessFailure } = require(modules + '/common/runtime/process');
  if (input.action === 'module-smoke') {
    assert([FirewallKernel, defaultPolicy, FirewallNetworkDiscovery, renderFirewall, nativeProcess.run]
      .every(helper => typeof helper === 'function') && typeof firewallTable === 'string');
    const { FirewallLayers } = require(modules + '/modules/firewall/layers');
    const rules = renderFirewall(defaultPolicy(), { interfaces: ['probe0'], self: [] });
    assert.match(rules, /hook prerouting priority -150; policy accept/);
    assert.match(rules, /timeout 604800s/);
    new FirewallLayers({ run() { throw Error('unexpected-firewall-smoke-native-command'); } });
    for (const [program, flags] of [['unshare', ['--map-root-user', '--net', '--mount', '--user', '--fork']],
      ['nsenter', ['--target', '--net']]]) {
      const help = nativeProcess.run(program, ['--help'], { timeout: 5000, maxBuffer: 65536 }).stdout;
      assert(flags.every(flag => help.includes(flag)), 'firewall-verifier-helper-unavailable');
    }
    return { loaded: true };
  }
  mark('namespace');
  assert(fs.readlinkSync('/proc/self/ns/net') === input.netns &&
    /^[a-f0-9]{24}$/.test(input.id) &&
    [input.destination, input.gateway, input.source].every(isIPv4));
  const table = 'sb_candidate_' + input.id;
  const comment = 'system-bootstrapper candidate ' + input.id;
  const run = (program, args) => JSON.parse(nativeProcess.run(program, args, {
    timeout: 5000, maxBuffer: 262144,
  }).stdout);
  const tables = () => run('nft', ['-j', 'list', 'tables']).nftables.flatMap(row => row.table ? [row.table] : []);
  const owned = () => tables().filter(row => row.name === table || row.name === firewallTable);
  let controlledFailureCodes;
  const kernel = new FirewallKernel({
    run(program, args, options) {
      const command = program === 'nft' && args.join(' ');
      const phase = command === '-c -f -' ? 'kernel-check' : command === '-f -' ? 'kernel-commit' : undefined;
      if (!phase) return nativeProcess.run(program, args, options);
      mark(phase);
      try {
        return nativeProcess.run(program, args, controlledFailureCodes ? { ...options, controlledFailureCodes } : options);
      } catch (error) {
        if (controlledFailureCodes && error instanceof ProcessFailure && !error.uncertain &&
          error.signal === null && Number.isInteger(error.status) && error.status > 0 &&
          ['policy-logging', 'fixture-translation'].includes(error.controlledCode)) {
          mark(phase + '-' + error.controlledCode);
        }
        throw error;
      }
    },
  });
  const counter = () => {
    const records = run('nft', ['-j', 'list', 'counter', 'ip', table, 'translated']).nftables;
    const named = records.filter(row => row.counter?.name === 'translated');
    assert(named.length === 1 && named[0].counter.family === 'ip' && named[0].counter.table === table &&
      Number.isSafeInteger(named[0].counter.packets) && named[0].counter.packets >= 0);
    return named[0].counter.packets;
  };

  if (input.action === 'check') {
    mark('table-inventory');
    const found = owned();
    mark('tables-absent');
    assert.equal(found.length, 0);
    return { absent: true };
  }

  if (input.action === 'install') {
    mark('table-inventory');
    const found = owned();
    mark('tables-absent');
    assert.equal(found.length, 0);
    mark('interface-inventory');
    const links = run('ip', ['-j', '-d', 'address', 'show']);
    const ingress = links.filter(link => link.addr_info.some(address => address.local === input.destination));
    const bridge = links.filter(link => link.addr_info.some(address => address.local === input.gateway));
    mark('interface-ownership');
    assert(ingress.length === 1 && bridge.length === 1 &&
      bridge[0].linkinfo?.info_kind === 'bridge' && ingress[0].ifname !== bridge[0].ifname &&
      [ingress[0].ifname, bridge[0].ifname].every(name => /^[A-Za-z0-9_.:-]{1,15}$/.test(name) && name !== 'lo'));
    // The verifier has no mounted configuration. Reuse normal local
    // interface discovery and include the separately verified ACME edge.
    mark('network-discovery');
    const { network } = new FirewallNetworkDiscovery().discover('/nonexistent', []);
    mark('policy-render');
    const managed = renderFirewall(defaultPolicy(), {
      interfaces: [...network.interfaces, ingress[0].ifname],
      self: [...network.self, input.destination],
    });
    const translation = [
      'add table ip ' + table + ' { comment "' + comment + '"; }',
      'add counter ip ' + table + ' translated',
      'add chain ip ' + table + ' hairpin { type nat hook prerouting priority -101; policy accept; }',
      'add rule ip ' + table + ' hairpin iifname "' + bridge[0].ifname + '" ip saddr ' + input.source +
        ' ip daddr ' + input.destination + ' tcp dport 443 counter name translated dnat to ' + input.gateway + ':443',
    ];
    // nft can echo an issued transaction line after a rejection. Match whole lines
    // and retain only the category of the rejected statement.
    controlledFailureCodes = Object.fromEntries([
      ...managed.split('\n').filter(line => / log prefix "sb-firewall (?:block|ban) "/.test(line))
        .map(line => [line, 'policy-logging']),
      ...translation.map(line => [line, 'fixture-translation']),
    ].filter(([line]) => line.length <= 256));
    mark('kernel-apply');
    kernel.apply(managed + translation.join('\n') + '\n');
    mark('managed-table');
    assert(kernel.inspect().present);
    mark('translation-counter');
    assert.equal(counter(), 0);
    return { present: true, translated: 0 };
  }

  mark('table-inventory');
  const found = owned();
  if (input.action === 'clean' && found.length === 0) return { absent: true };
  mark('table-ownership');
  assert(found.length === 2 && found.some(row => row.family === 'ip' && row.name === table));
  mark('managed-table');
  assert(kernel.inspect().present);
  const details = () => run('nft', ['-j', 'list', 'table', 'ip', table]).nftables;
  mark('table-ownership');
  assert(details().some(row => row.table?.family === 'ip' && row.table.name === table && row.table.comment === comment));

  if (input.action === 'hairpin') {
    mark('translation-counter');
    assert(counter() > 0);
    mark('hairpin-remove');
    kernel.apply('flush chain ip ' + table + ' hairpin\ndelete chain ip ' + table + ' hairpin\n');
    mark('hairpin-absence');
    assert(!details().some(row => row.chain?.name === 'hairpin' || row.rule?.chain === 'hairpin'));
    return { translated: true };
  }

  if (input.action === 'active') return { present: true };
  assert.equal(input.action, 'clean');
  mark('kernel-delete');
  kernel.apply('delete table ip ' + table + '\ndelete table inet ' + firewallTable + '\n');
  mark('tables-absent');
  assert.equal(owned().length, 0);
  return { absent: true };
}

// No proxy, system DNS, automatic redirects or insecure TLS. The DNS answer
// must equal the candidate's already verified private address.
async function probe(input, mark = () => {}) {
  mark('namespace');
  const assert = require('node:assert/strict');
  const { Resolver } = require('node:dns').promises;
  const fs = require('node:fs');
  const https = require('node:https');
  const http = require('node:http');
  const { isIPv4 } = require('node:net');
  const ns = fs.readlinkSync('/proc/self/ns/net');
  assert(input.network === 'host' ? ns === input.netns : ns !== input.netns);
  assert(/^(host|peer)$/.test(input.network) && [input.destination, input.dns, input.authority].every(isIPv4));
  const host = 'gitlab.candidate.test';
  const route = '/users/sign_in';
  mark('dns-request');
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers([input.dns + ':8053']);
  const addresses = await resolver.resolve4(host);
  mark('dns-answer');
  assert.deepEqual(addresses, [input.destination]);

  const request = (tls, hostname, address, port, path, trust, headers) => new Promise((resolve, reject) => {
    const req = (tls ? https : http).get({
      hostname, port, path, headers, agent: false, signal: AbortSignal.timeout(5000),
      ...(tls ? { ca: trust, rejectUnauthorized: true, servername: hostname } : {}),
      lookup: (_host, options, callback) => options.all ?
        callback(null, [{ address, family: 4 }]) : callback(null, address, 4),
    }, response => {
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 524288) req.destroy(Error());
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, location: response.headers.location, body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
  });
  const signIn = value => value.status === 200 && /<title>[^<]{0,220}GitLab[^<]*<\/title>/i.test(value.body);
  mark('gitlab-tls-request');
  const secure = await request(true, host, input.destination, 443, route, input.gitlabTrust);
  mark('gitlab-https-proof');
  assert(signIn(secure));
  if (input.network === 'host') {
    mark('gitlab-http-request');
    const web = await request(false, host, input.destination, 80, route);
    mark('gitlab-http-proof');
    assert(signIn(web) || ([301, 302, 307, 308].includes(web.status) && web.location === 'https://' + host + route));
    mark('authority-tls-request');
    // RFC 8555 section 6.1 requires a User-Agent on ACME requests.
    const authority = await request(true, 'pebble', input.authority, 14000, '/dir', input.authorityTrust,
      { 'User-Agent': 'system-bootstrapper-local-acme-test' });
    mark('authority-proof');
    assert(authority.status === 200 && typeof JSON.parse(authority.body).newNonce === 'string');
  }
  return { reachable: true };
}

function script(fn, operation) {
  const phases = JSON.stringify(firewallWebPhases[operation]);
  const marker = JSON.stringify('Firewall web fixture failure ' + operation + ' ');
  const callback = fn === manage ? 'undefined,mark' : 'mark';
  return 'let raw="",phase;const mark=value=>{if(' + phases + '.includes(value))phase=value;};' +
    'process.stdin.on("data",c=>raw+=c);process.stdin.on("end",async()=>{' +
    'try{process.stdout.write(JSON.stringify(await (' + fn.toString() + ')(JSON.parse(raw),' + callback + ')));}' +
    'catch{if(phase)process.stderr.write(' + marker + '+phase+"\\n");process.exitCode=1;}});';
}

async function verifierSmoke(candidate, image) {
  // This fixed check has no input. Start its verification clock inside the
  // container, after the private daemon has scheduled the cold image.
  const check = '(' + manage.toString() + ')({action:"module-smoke"})' +
    '.then(value=>process.stdout.write(JSON.stringify(value)),()=>{process.exitCode=1;});';
  const output = await candidate.inner([
    'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '0.5',
    '--pids-limit', '24', '--entrypoint', '/usr/bin/timeout', image,
    '--kill-after=5s', '30s', 'node', '-e', check,
  ]);
  assert.deepEqual(JSON.parse(output), { loaded: true }, 'firewall-verifier-module-layout-invalid');
}

async function prepareFixture(candidate, acme) {
  const identity = await owned(candidate, acme);
  const inner = candidate.inner.bind(candidate);
  const [bridge] = await inspect('inner-bridge', inner, 'network', 'bridge');
  const [controller, runner, web] = await inspect('inner-containers', inner, 'container', 'system_bootstrapper_1', 'runner_docker_1', 'system_web_1');
  const connection = controller?.NetworkSettings?.Networks?.bridge;
  const gateway = connection?.Gateway;
  const source = connection?.IPAddress;
  proof('inner-bridge', () => assert(bridge.Name === 'bridge' && bridge.Driver === 'bridge' && objectId.test(bridge.Id) &&
    connection?.NetworkID === bridge.Id && bridge.Containers?.[controller.Id]?.IPv4Address?.split('/')[0] === source &&
    bridge.IPAM.Config.some(network => network.Gateway === gateway) &&
    [identity.destination, source, gateway].every(privateAddress) &&
    new Set([identity.destination, source, gateway]).size === 3));
  proof('inner-containers', () => assert([controller, runner, web].every(container => container.State?.Running && objectId.test(container.Id || '')) &&
    controller.Name === '/system_bootstrapper_1' && controller.Image === candidate.spec.images.candidate.id &&
    runner.Name === '/runner_docker_1' &&
    runner.Image === (candidate.spec.gitlabUpgradeAcceptance ? candidate.spec.supportImages?.previousRunner.id : candidate.spec.images.runner.id) &&
    runner.HostConfig?.NetworkMode !== 'host' && web.Name === '/system_web_1' &&
    web.Image === candidate.spec.images.nginx.id && web.HostConfig?.NetworkMode === 'host'));

  const image = candidate.spec.firewallVerifier.id;
  const [verifier] = await inspect('verifier-image', inner, 'image', image);
  proof('verifier-image', () => assert(verifier.Id === image && !Object.keys(verifier.Config.Volumes || {}).length));

  const launch = (operation, network, fn, args, admin = false) => command(operation, options => inner([
    'run', '--rm', '--pull', 'never', '-i', '--network', network, '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '0.5',
    '--pids-limit', '24', ...(admin ? ['--cap-add', 'NET_ADMIN'] : []), '--entrypoint', 'node', image, '-e', script(fn, operation),
  ], { ...options, input: JSON.stringify(args) }));
  const control = async (action, expected) => {
    const operation = 'rules-' + action;
    const output = await launch(operation, 'host', manage, { ...identity, id: candidate.id, gateway, source, action }, true);
    proof(operation, () => assert.deepEqual(JSON.parse(output), expected));
  };

  const gitlabTrust = await command('gitlab-trust', options =>
    inner(['exec', controller.Id, 'cat', require('./local-acme').ISSUANCE_CA], options));
  proof('gitlab-trust', () => assert(gitlabTrust.startsWith('-----BEGIN CERTIFICATE-----') && gitlabTrust.length <= 16384));
  const check = async (operation, network, view = 'peer') => {
    const input = { ...identity, network: view, gitlabTrust, authorityTrust: acme.trust };
    const output = network === 'controller'
      ? await command(operation, options => inner(['exec', '-i', controller.Id, 'node', '-e', script(probe, operation)],
        { ...options, input: JSON.stringify(input) }))
      : await launch(operation, network, probe, input);
    proof(operation, () => assert.deepEqual(JSON.parse(output), { reachable: true }));
  };

  await control('check', { absent: true });
  return { control, check, bridge: bridge.Id, runner: runner.Id };
}

async function fixture(candidate, acme, continueCi) {
  let control;
  let failed = false;
  let primary;
  try {
    await candidate.stage(firewallWebStages.https, async () => {
      const prepared = await prepareFixture(candidate, acme);
      control = prepared.control;
      await control('install', { present: true, translated: 0 });
      await prepared.check('controller-probe', 'controller');
      await control('hairpin', { translated: true });
      await prepared.check('host-probe', 'host', 'host');
      await prepared.check('bridge-probe', prepared.bridge);
      await prepared.check('runner-probe', 'container:' + prepared.runner);
    });
    await continueCi();
    await candidate.stage(firewallWebStages.active, async () => {
      await control('active', { present: true });
    });
  } catch (error) {
    failed = true;
    primary = error;
    throw error;
  } finally {
    if (control) await clean();
  }

  async function clean() {
    try {
      await candidate.stage(firewallWebStages.cleanup, async () => {
        // On cancellation normal calls refuse work. The already guarded
        // disposable owner cleanup destroys its whole private namespace.
        const old = candidate.cleanupDeadline;
        candidate.cleanupDeadline = candidate.now() + 30000;
        try {
          await control('clean', { absent: true });
        } finally {
          candidate.cleanupDeadline = old;
        }
      });
    } catch (cleanup) {
      if (failed) {
        throw new AggregateError([primary, cleanup], 'firewall-candidate-and-cleanup-failed', {
          cause: primary,
        });
      }
      throw cleanup;
    }
  }
}

module.exports = { fixture, owned, manage, probe, verifierSmoke };
