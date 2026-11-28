'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { checksum, readyFixture } = require('../shared/coordinated-backup-fixture');
const { ManagedChildProcess } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { BackupTransferService } = require('../../apps/bootstrapper/dist/modules/storage/backupTransfer.service');
const { create } = require('../../apps/bootstrapper/dist/modules/storage/manifest');

const launcher = '/usr/local/bin/system-bootstrapper';
const selectors = '/etc/system-bootstrapper/backup-targets';
const alias = 'receiver-fixture';
const sourceImage = 'gitlab/test:1';
const sourceImageId = 'sha256:' + 'b'.repeat(64);

function native(binary, args, options = {}) {
  return execFileSync(binary, args, {
    encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], ...options,
  });
}

function mounted(directory) {
  return JSON.parse(native('findmnt', ['--json', '--output', 'TARGET,UUID', '--target', directory])).filesystems[0];
}

function ownedEnvironment(mount) {
  assert.equal(process.env.SYSTEM_TEST_ISOLATED, '1');
  assert.equal(process.getuid(), 0);
  assert(Object.entries(os.networkInterfaces()).every(([name, addresses]) =>
    name === 'lo' && addresses.every(address => address.internal)), 'isolated loopback required');
  assert(!fs.existsSync('/var/run/docker.sock') && !fs.existsSync('/run/docker.sock'));
  assert.match(mount || '', /^\/[A-Za-z0-9/_-]+$/);
  assert.equal(fs.realpathSync(mount), mount);
  assert(fs.statSync(mount).isDirectory());
  assert.deepEqual(fs.readdirSync(mount), [], 'an empty namespace-owned backing directory is required');
  const exact = mounted(mount);
  assert.equal(exact.target, mount, 'select the explicitly mounted fixture path');
  assert.match(exact.uuid || '', /^[A-Za-z0-9-]{1,128}$/, 'the native mount has no identifiable filesystem UUID');
  assert(!fs.existsSync(selectors), 'caller must use isolated /etc and never reuse receiver selectors');
  assert(!fs.existsSync('/root/.ssh'), 'caller must use an isolated root SSH home');
  assert(fs.statSync(launcher).isFile(), 'install the compiled package at its standard launcher path');
  assert.equal(native(launcher, ['--version']).trim(), require('../../apps/bootstrapper/package.json').version);
  return exact.uuid;
}

async function loopbackPort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function privateFile(filename, data) {
  fs.writeFileSync(filename, data, { mode: 0o600, flag: 'wx' });
}

async function receiver(t, root) {
  const keys = path.join(root, 'keys');
  fs.mkdirSync(keys, { mode: 0o700 });
  fs.mkdirSync('/root/.ssh', { mode: 0o700 });
  t.after(() => fs.rmSync('/root/.ssh', { recursive: true }));
  const host = path.join(keys, 'host'), client = path.join(keys, 'client');
  for (const key of [host, client]) native('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  const port = await loopbackPort();
  const authorized = path.join(keys, 'authorized');
  privateFile(authorized, 'restrict,command="' + launcher + ' backup-receiver serve offsite" ' +
    fs.readFileSync(client + '.pub', 'utf8'));
  const known = path.join(keys, 'known');
  privateFile(known, '[127.0.0.1]:' + port + ' ' + fs.readFileSync(host + '.pub', 'utf8'));
  privateFile('/root/.ssh/config', [
    'Host ' + alias, '  HostName 127.0.0.1', '  Port ' + port, '  User root',
    '  IdentityFile ' + client, '  IdentitiesOnly yes', '  UserKnownHostsFile ' + known,
    '  GlobalKnownHostsFile /dev/null', '  ConnectTimeout 3', '',
  ].join('\n'));
  const config = path.join(root, 'sshd.conf');
  privateFile(config, [
    'Port ' + port, 'ListenAddress 127.0.0.1', 'HostKey ' + host, 'PidFile ' + path.join(root, 'sshd.pid'),
    'AuthorizedKeysFile ' + authorized, 'PermitRootLogin prohibit-password', 'PasswordAuthentication no',
    'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes yes', 'AllowTcpForwarding yes',
    'AllowAgentForwarding yes', 'PermitTTY yes', '',
  ].join('\n'));
  fs.mkdirSync('/run/sshd', { recursive: true, mode: 0o755 });
  native('/usr/sbin/sshd', ['-t', '-f', config]);
  const log = path.join(root, 'sshd.log');
  const descriptor = fs.openSync(log, 'wx', 0o600);
  const server = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', config], { stdio: ['ignore', 'ignore', descriptor] });
  fs.closeSync(descriptor);
  const failureDetails = () => fs.readFileSync(log, 'utf8').slice(-4096);
  const exited = new Promise(resolve => server.once('close', resolve));
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
    await exited;
  });
  for (let attempts = 0; attempts < 60; attempts++) {
    const present = await new Promise(resolve => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (present) break;
    assert(server.exitCode === null && attempts < 59, 'disposable sshd failed: ' + failureDetails());
    await delay(50);
  }
  return (args, input) => {
    const result = spawnSync('ssh', ['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', ...args], {
      input, encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.error, undefined, failureDetails());
    result.receiverLog = failureDetails();
    return result;
  };
}

function seed(root, index, previous) {
  const operation = index.toString(16).padStart(32, '0');
  const generation = 'g-' + operation + '-native';
  const snapshot = path.join(root, generation);
  fs.mkdirSync(snapshot, { mode: 0o700 });
  for (const name of ['srv', 'ssl', 'letsencrypt']) fs.mkdirSync(path.join(snapshot, name));
  const fixed = path.join(snapshot, 'srv/unchanged');
  if (previous) fs.linkSync(path.join(previous.snapshot, 'srv/unchanged'), fixed);
  else fs.writeFileSync(fixed, Buffer.alloc(256 * 1024, 65), { mode: 0o640 });
  const blocks = Buffer.alloc(1024 * 1024, 65);
  blocks.writeUInt32BE(index, 512 * 1024);
  fs.writeFileSync(path.join(snapshot, 'srv/blocks'), blocks);
  const metadata = create(snapshot, { generation, repository: 'c'.repeat(32), owner: 'coordinated' });
  const { status, bytes, association } = readyFixture(operation, {
    generation,
    manifestSha256: checksum(fs.readFileSync(path.join(snapshot, 'manifest.json'))),
    completedAt: metadata.completedAt,
  });
  const { manifest, manifestSha256, completedAt } = association;
  const pair = {
    format: 'system-backup-pair-export-v1', operation, startedAt: status.startedAt,
    completedAt, seed: { generation, manifest, manifestSha256, completedAt, gitlabImage: sourceImage, gitlabImageId: sourceImageId },
    configuration: { filename: 'bootstrapper.zip', sha256: checksum(bytes) },
  };
  return { pair, bytes, snapshot };
}

test('installed receiver restricts the actual SSH key and verifies native delta, retention, and UUID mounts', { timeout: 180000 }, async t => {
  const mount = process.env.SYSTEM_TEST_BACKUP_MOUNT;
  const uuid = ownedEnvironment(mount);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-ssh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = path.join(root, 'live');
  const privateBytes = Buffer.from('untouched live data');
  privateFile(live, privateBytes);
  const liveStat = fs.statSync(live);
  const ssh = await receiver(t, root);
  const catalog = path.join(mount, 'catalog');
  fs.mkdirSync(catalog, { mode: 0o700 });
  fs.mkdirSync(selectors, { recursive: true, mode: 0o700 });
  t.after(() => fs.rmSync(selectors, { recursive: true }));
  const config = path.join(selectors, 'offsite.json');
  const firstId = '1'.padStart(32, '0');
  const selector = {
    format: 'system-backup-destination-v1', mount, directory: catalog,
    uuid, identity: crypto.randomBytes(16).toString('hex'), keep: 2, protectedOperations: [firstId],
  };
  privateFile(config, JSON.stringify(selector));
  const verify = id => ssh(['-T', alias, 'system-bootstrapper backup-receiver verify offsite ' + id]);
  for (const command of ['printf arbitrary-command', 'system-bootstrapper backup-receiver prepare other']) {
    const result = ssh(['-T', alias, command]);
    assert.equal(result.status, 1, result.stderr + result.receiverLog);
    assert.match(result.stderr, /invalid-backup-receiver-command/);
  }
  const forwarding = ssh(['-oExitOnForwardFailure=yes', '-N', '-R', '127.0.0.1:45878:127.0.0.1:22', alias]);
  assert.equal(forwarding.status, 255);
  assert.match(forwarding.stderr, /remote port forwarding failed/);
  const noPty = ssh(['-tt', alias, 'system-bootstrapper backup-receiver prepare other']);
  assert.match(noPty.stderr, /PTY allocation request failed/);
  assert.deepEqual(fs.readdirSync(catalog), []);

  const previous = { GITLAB_IMAGE: process.env.GITLAB_IMAGE, GITLAB_IMAGE_ID: process.env.GITLAB_IMAGE_ID };
  Object.assign(process.env, { GITLAB_IMAGE: sourceImage, GITLAB_IMAGE_ID: sourceImageId });
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const nativeChild = new ManagedChildProcess();
  const transferPhases = new Set();
  const service = new BackupTransferService({
    async run(binary, args, options) {
      const operation = args.includes('prepare') ? 'prepare' : args.includes('verify') ?
        'verify' : 'transfer';
      assert.equal(options.signal, t.signal, operation + ' must use the test cancellation signal');
      transferPhases.add(operation);
      let stderr = '';
      try {
        return await nativeChild.run(binary, args, {
          ...options,
          output(chunk, stream) {
            if (stream === 'stderr') stderr = (stderr + chunk.toString()).slice(-2048);
          },
        });
      } catch (error) {
        const code = /^System Bootstrapper: ([a-z][a-z-]{1,60})$/m.exec(stderr)?.[1];
        throw Error('native SSH fixture ' + operation + ' failed: ' + (code || error.failureKind));
      }
    },
  });
  const send = entry => service.send(entry.snapshot, entry.pair, entry.bytes,
    alias + ':offsite', t.signal);
  const entries = [];
  let basisTransfer;
  for (let index = 1; index <= 4; index++) {
    const entry = seed(root, index, entries.at(-1));
    entries.push(entry);
    if (index === 4) {
      const pairs = path.join(catalog, 'pairs');
      const before = fs.readdirSync(pairs).sort();
      const current = fs.readlinkSync(path.join(catalog, 'current'));
      await assert.rejects(send({ ...entry, bytes: Buffer.from('damaged fixture archive') }), {
        message: 'native SSH fixture prepare failed: remote-configuration-checksum-mismatch',
      });
      assert.deepEqual(fs.readdirSync(pairs).sort(), before);
      assert.equal(fs.readlinkSync(path.join(catalog, 'current')), current);
    }
    const result = await send(entry);
    assert.equal(result.manifestSha256, entry.pair.seed.manifestSha256);
    assert.equal(result.configurationSha256, entry.pair.configuration.sha256);
    if (index > 1) {
      assert(result.matchedBytes > 512 * 1024);
      assert(result.literalBytes < 256 * 1024);
      basisTransfer = { matchedBytes: result.matchedBytes, literalBytes: result.literalBytes };
    }
  }
  const [first, removed, previousBasis, latest] = entries;
  const completed = pair => path.join(catalog, 'pairs', pair.operation);
  assert.deepEqual(fs.readdirSync(path.join(catalog, 'pairs')).sort(),
    [first, previousBasis, latest].map(entry => entry.pair.operation));
  assert(!fs.existsSync(completed(removed.pair)));
  const copy = (entry, name) => path.join(completed(entry.pair), 'seed/current/srv', name);
  assert.equal(fs.statSync(copy(previousBasis, 'unchanged')).ino, fs.statSync(copy(latest, 'unchanged')).ino);
  assert.equal(checksum(fs.readFileSync(copy(latest, 'blocks'))),
    checksum(fs.readFileSync(path.join(latest.snapshot, 'srv/blocks'))));
  assert.notEqual(checksum(fs.readFileSync(copy(previousBasis, 'blocks'))),
    checksum(fs.readFileSync(copy(latest, 'blocks'))));
  assert.equal(checksum(fs.readFileSync(path.join(completed(latest.pair), 'bootstrapper.zip'))),
    latest.pair.configuration.sha256);
  assert.equal(checksum(fs.readFileSync(path.join(completed(latest.pair), 'seed/current/manifest.json'))),
    latest.pair.seed.manifestSha256);
  const retry = await send(latest);
  assert.equal(retry.matchedBytes, undefined, 'verified idempotent retry should send no rsync payload');
  assert.deepEqual([...transferPhases], ['prepare', 'transfer', 'verify']);
  assert.equal(JSON.parse(verify(latest.pair.operation).stdout).verified, true);

  fs.writeFileSync(config, JSON.stringify({ ...selector, uuid: 'different-uuid' }));
  assert.match(verify(latest.pair.operation).stderr, /backup-destination-mount-mismatch/);
  fs.writeFileSync(config, JSON.stringify(selector));
  // Simulate the path's underlying directory still being present after the selected mount disappears.
  native('umount', [mount]);
  const fallback = path.join(mount, 'catalog');
  fs.mkdirSync(fallback, { mode: 0o700 });
  assert.notEqual(mounted(fallback).target, mount);
  const unmounted = verify(latest.pair.operation);
  assert.equal(unmounted.status, 1);
  assert.match(unmounted.stderr, /backup-destination-mount-mismatch/);
  assert.deepEqual(fs.readdirSync(fallback), []);
  assert.deepEqual(fs.readFileSync(live), privateBytes);
  assert.equal(fs.statSync(live).ino, liveStat.ino);
  t.diagnostic(JSON.stringify({
    opensshForcedCommand: true, forwardingRefused: true, ptyRefused: true,
    exactFilesystemUuid: true, missingMountRefused: true, completedPairs: 4,
    delta: basisTransfer, hardLinkedBasisVerified: true, retirementAfterVerification: true,
    protectedPairRetained: true, liveDataUnchanged: true,
  }));
});
