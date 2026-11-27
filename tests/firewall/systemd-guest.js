'use strict';

// Exercise rebootable host services on a private disk without a virtual NIC or host mounts.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const guestTest = '/opt/firewall-fixture/systemd-workflow.js';
const guestState = '/var/lib/system-bootstrapper/firewall-fixture';
const firstBootTimeout = 480_000;
const secondBootTimeout = 300_000;

function selected(name, kind = 'file') {
  const value = process.env[name];
  assert(value && path.isAbsolute(value) && !/[\x00-\x1f,]/.test(value), `${name} requires a local absolute path`);
  const canonical = fs.realpathSync(value);
  const stat = fs.statSync(canonical);
  assert(kind === 'dir' ? stat.isDirectory() : stat.isFile(), `${name} has the wrong file type`);
  return canonical;
}

function native(binary, args, options = {}) {
  return execFileSync(binary, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 ** 2, ...options });
}

function guestPath(rootfs, filename) {
  const components = filename.slice(1).split('/');
  assert(path.isAbsolute(filename) && components.every(part => part && part !== '.' && part !== '..'));
  const leaf = components.pop();
  let directory = rootfs;
  for (const part of components) {
    directory = path.join(directory, part);
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat) assert(stat.isDirectory(), 'Guest workspace ancestor must be a real directory');
    else fs.mkdirSync(directory);
  }
  return path.join(directory, leaf);
}

function write(rootfs, filename, bytes, mode = 0o644) {
  const destination = guestPath(rootfs, filename);
  const stat = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (stat) {
    assert(stat.isFile(), 'Only a regular guest workspace file can be replaced');
    fs.unlinkSync(destination);
  }
  fs.writeFileSync(destination, bytes, { mode, flag: 'wx' });
}

function copyTree(rootfs, source, target) {
  const destination = guestPath(rootfs, target);
  assert.equal(fs.lstatSync(destination, { throwIfNoEntry: false }), undefined, 'Unexpected guest fixture destination');
  fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
}

function runtime(rootfs, node, checkout, slot) {
  const generation = '/opt/firewall-' + slot;
  const source = path.join(checkout, 'apps/bootstrapper');
  const application = generation + '/apps/bootstrapper';
  for (const name of ['dist', 'package.json']) {
    copyTree(rootfs, path.join(source, name), application + '/' + name);
  }
  copyTree(rootfs, fs.realpathSync(path.join(source, 'node_modules')), application + '/node_modules');
  copyTree(rootfs, path.join(checkout, 'infrastructure/firewall'), generation + '/infrastructure/firewall');
  copyTree(rootfs, node, generation + '/node');
}

function prepare(rootfs, input, nonce) {
  native('tar', ['--extract', '--file', input.ubuntu, '--no-same-owner', '--exclude=dev/*', '--exclude=var/lib/snapd/void', '--directory', rootfs]);
  const version = path.basename(input.kernel).slice('vmlinuz-'.length);
  copyTree(rootfs, input.modules, '/usr/lib/modules/' + version);
  const archives = fs.readdirSync(input.apt).filter(name => name.endsWith('.deb'));
  assert(archives.length && archives.length <= 80, 'An offline firewall dependency bundle is required');
  for (const name of archives) {
    const filename = path.join(input.apt, name);
    const stat = fs.lstatSync(filename);
    assert(stat.isFile() && stat.size < 128 * 1024 ** 2, 'Invalid guest package');
    copyTree(rootfs, filename, '/opt/firewall-fixture/packages/' + name);
  }
  runtime(rootfs, input.node, input.previous, 'previous');
  runtime(rootfs, input.node, root, 'successor');
  copyTree(rootfs, path.join(__dirname, 'systemd-workflow.js'), guestTest);
  write(rootfs, guestState + '/guest-token', nonce + '\n', 0o600);
  write(rootfs, '/etc/machine-id', '');
  write(rootfs, '/etc/cloud/cloud-init.disabled', '');
  write(rootfs, '/etc/systemd/system/firewall-fixture.service', [
    '[Unit]', 'After=multi-user.target', '', '[Service]', 'Type=oneshot',
    'ExecStart=/opt/firewall-successor/node ' + guestTest,
    'StandardOutput=tty', 'StandardError=tty', 'TTYPath=/dev/ttyS0',
    'Environment=PERSISTENCE_MIN_FREE_BYTES=67108864',
    'TimeoutStartSec=445', '',
  ].join('\n'));
  const wants = guestPath(rootfs, '/etc/systemd/system/graphical.target.wants/firewall-fixture.service');
  fs.symlinkSync('../firewall-fixture.service', wants);
  write(rootfs, '/etc/systemd/system/firewall-fixture-uplink.service', [
    '[Unit]', 'After=local-fs.target', 'Before=network-online.target',
    'ConditionPathExists=' + guestState + '/verified-before-reboot.json', '[Service]',
    'Type=oneshot', 'ExecStart=/opt/firewall-successor/node ' + guestTest + ' --uplink', '',
  ].join('\n'));
  const uplink = guestPath(rootfs, '/etc/systemd/system/network-online.target.wants/firewall-fixture-uplink.service');
  fs.symlinkSync('../firewall-fixture-uplink.service', uplink);
  for (const name of ['systemd-networkd-wait-online.service', 'systemd-networkd-wait-online@.service', 'serial-getty@ttyS0.service']) {
    const filename = guestPath(rootfs, '/etc/systemd/system/' + name);
    fs.rmSync(filename, { force: true });
    fs.symlinkSync('/dev/null', filename);
  }
}

function boot(input, disk, nonce, timeout) {
  const result = spawnSync(input.qemu, [
    '-no-user-config', '-nodefaults', '-no-reboot', '-machine', 'pc',
    '-accel', input.accelerator === 'kvm' ? 'kvm' : 'tcg,thread=multi,tb-size=128', '-smp', '2', '-m', '896',
    '-display', 'none', '-serial', 'stdio', '-monitor', 'none', '-nic', 'none',
    '-L', input.firmware, '-bios', input.bios, '-kernel', input.kernel,
    '-smbios', 'type=1,serial=' + nonce,
    '-append', 'root=/dev/vda rw rootwait console=ttyS0 quiet panic=1 systemd.unit=graphical.target',
    '-drive', 'file=' + disk + ',format=raw,if=virtio',
  ], { encoding: 'utf8', timeout, maxBuffer: 256 * 1024, env: {
    PATH: process.env.PATH,
    ...(process.env.SYSTEM_TEST_GUEST_QEMU_LIBRARIES ? { LD_LIBRARY_PATH: selected('SYSTEM_TEST_GUEST_QEMU_LIBRARIES', 'dir') } : {}),
  } });
  assert(!result.error, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'));
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function run() {
  assert.equal(process.env.SYSTEM_TEST_ISOLATED, '1', 'Select isolated guest verification explicitly');
  const accelerator = process.env.SYSTEM_TEST_GUEST_ACCELERATOR || 'tcg';
  assert(['tcg', 'kvm'].includes(accelerator), 'Select either TCG or KVM for the verifier');
  const input = {
    accelerator,
    ubuntu: selected('SYSTEM_TEST_GUEST_UBUNTU_ROOT'),
    apt: selected('SYSTEM_TEST_GUEST_APT_ARCHIVES', 'dir'),
    node: process.env.SYSTEM_TEST_GUEST_NODE ? selected('SYSTEM_TEST_GUEST_NODE') : fs.realpathSync(process.execPath),
    kernel: selected('SYSTEM_TEST_GUEST_KERNEL'),
    modules: selected('SYSTEM_TEST_GUEST_MODULES', 'dir'),
    qemu: selected('SYSTEM_TEST_GUEST_QEMU'),
    bios: selected('SYSTEM_TEST_GUEST_BIOS'),
    firmware: selected('SYSTEM_TEST_GUEST_FIRMWARE', 'dir'),
    previous: process.env.SYSTEM_TEST_GUEST_PREDECESSOR ? selected('SYSTEM_TEST_GUEST_PREDECESSOR', 'dir') : root,
  };
  assert.match(path.basename(input.kernel), /^vmlinuz-[A-Za-z0-9.-]+$/);
  assert.equal(path.basename(input.modules), path.basename(input.kernel).slice('vmlinuz-'.length));
  assert(!/[\x00-\x1f,]/.test(os.tmpdir()), 'Unsafe filesystem path for private guest disk');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'firewall-systemd-guest-'));
  const nonce = 'system-firewall-' + crypto.randomBytes(16).toString('hex');
  try {
    const rootfs = path.join(workspace, 'root'), disk = path.join(workspace, 'root.ext4');
    const archive = path.join(workspace, 'guest-root.tar');
    fs.mkdirSync(rootfs);
    prepare(rootfs, input, nonce);
    native('tar', ['--create', '--file', archive, '--numeric-owner', '--owner=0', '--group=0', '-C', rootfs, '.']);
    fs.rmSync(rootfs, { recursive: true });
    fs.closeSync(fs.openSync(disk, 'wx', 0o600));
    fs.truncateSync(disk, 2 * 1024 ** 3);
    native('mkfs.ext4', ['-q', '-m', '0', '-L', 'cloudimg-rootfs', '-d', archive, disk]);
    fs.unlinkSync(archive);
    const first = boot(input, disk, nonce, firstBootTimeout);
    assert(/^firewall-systemd-guest-rebooting\r?$/m.test(first), first);
    const second = boot(input, disk, nonce, secondBootTimeout);
    const receipt = second.split('\n').find(line => line.startsWith('{"format":"system-firewall-host-reboot-v1"'));
    assert(receipt, second);
    const proof = JSON.parse(receipt);
    for (const field of ['freshSshGuard', 'nativeUfw', 'nativeFail2Ban', 'successorRuntime',
      'rejectedRuntimeRolledBack', 'restarted', 'rebooted', 'originalBanExpiry', 'whitelistPreserved',
      'permittedHealth', 'timerContention']) assert.equal(proof[field], true, field);
    console.log(receipt.trim());
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

run();
