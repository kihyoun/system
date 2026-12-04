'use strict';

// Exercise rebootable host services on a private disk without a virtual NIC or host mounts.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const guestTest = '/opt/firewall-fixture/systemd-workflow.js';
const guestState = '/var/lib/system-bootstrapper/firewall-fixture';
const totalBootBudgetMs = 780_000;
const bootIdleMs = { first: 240_000, second: 180_000 };
const rebootMarker = 'firewall-systemd-guest-rebooting';
const operationPrefix = 'firewall-guest operation ';
const operationsByMilestone = {
  first: {
    'offline-packages-installed': {
      prefix: 'firewall-guest legacy-rollback-operation ',
      operations: [
        'prepare-host', 'verify-fresh-ssh-guard', 'preflight-legacy-owners', 'stage-legacy-inputs',
        'start-fail2ban', 'seed-unrelated-jail', 'create-foreign-table', 'start-portguard',
        'read-ban-deadlines', 'review-migration', 'apply-migration', 'verify-temporary-authority',
        'wait-for-ban-expiry', 'rollback-migration', 'verify-portguard', 'verify-ban-deadlines',
        'verify-jail-rollback', 'verify-ownership-rollback', 'cleanup-legacy-rollback',
      ],
    },
    'initial-runtime-ready': {
      prefix: operationPrefix,
      operations: ['apply-manual-ban', 'detect-ssh-ban', 'checkpoint-bans', 'read-ban-policy'],
    },
  },
  second: {
    'no-milestone': {
      prefix: 'firewall-guest uplink-operation ',
      operations: [
        'uplink-verify-guest', 'uplink-check-boot-input', 'uplink-read-interfaces',
        'uplink-create-namespace', 'uplink-create-veth', 'uplink-configure-host', 'uplink-configure-peer',
      ],
    },
    'reboot-services-ready': {
      prefix: operationPrefix,
      operations: [
        'reconcile-jails', 'read-restored-policy', 'stop-management', 'probe-traffic-counter',
        'resume-management', 'check-ban-deadlines', 'apply-unban', 'verify-unban', 'read-unban-history',
      ],
    },
  },
};
const milestones = {
  first: ['first-boot-started', 'offline-packages-installed', 'legacy-rollback-verified', 'enforcing-while-waiting-for-gitlab-logs',
    'initial-runtime-ready', 'native-ban-readback', 'rejected-successor-rolled-back', 'accepted-successor-ready',
    'timer-contention-settled', 'rebooting'],
  second: ['second-boot-started', 'reboot-services-ready', 'reboot-history-and-native-unban-verified'],
};
const proofFormat = 'system-firewall-host-reboot-v1';
const diskReceiptUnavailable = 'firewall-native-host-disk-receipt-unavailable';
const diskReceiptInvalid = 'firewall-native-host-disk-receipt-invalid';
const validatorUnavailable = 'firewall-native-host-receipt-validator-unavailable';
const finalSecondMilestone = milestones.second.at(-1);
const processOutcomes = ['nonzero-exit', 'signal', 'output-limit', 'process-error'];

const failureCode = (phase, outcome, milestone, operation) =>
  'firewall-native-host-' + phase + '-boot-' + outcome + '-after-' + milestone + (operation ? '-during-' + operation : '');
const failureLine = code => 'Firewall systemd guest boot failure: ' + code;
const bootFailureCodes = Object.freeze(Object.fromEntries(
  ['timeout', 'budget-exhausted', 'canceled', 'failed', 'termination-unconfirmed'].flatMap(outcome =>
    Object.entries(milestones).flatMap(([phase, markers]) => ['no-milestone', ...markers].flatMap(marker => [
      failureCode(phase, outcome, marker),
      ...(operationsByMilestone[phase][marker]?.operations ?? [])
        .map(operation => failureCode(phase, outcome, marker, operation)),
    ])),
  ).concat(diskReceiptUnavailable, diskReceiptInvalid, validatorUnavailable,
    processOutcomes.map(outcome => failureCode('second', outcome, finalSecondMilestone)))
    .map(code => [failureLine(code), code]),
));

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

class DiskReceiptFailure extends Error {
  constructor(code) {
    super(code);
    this.exitCode = 1;
  }
}

function readGuestFile(disk, guestFile) {
  // debugfs opens the private, stopped VM's filesystem read-only. Keep its diagnostics private.
  return native('debugfs', ['-R', 'cat ' + guestFile, disk], {
    timeout: 5000, maxBuffer: 128 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function receiptValidator() {
  try {
    const { firewallHostReceipt } = require('../../apps/bootstrapper/dist/modules/firewall/proof');
    if (typeof firewallHostReceipt === 'function') return firewallHostReceipt;
  } catch {
    // Missing verifier dependencies are reported without a private stack trace.
  }
  throw new DiskReceiptFailure(validatorUnavailable);
}

function readDiskBootProof(disk, guestToken, readFile = readGuestFile) {
  function record(filename) {
    let bytes;
    try {
      bytes = readFile(disk, guestState + '/' + filename);
    } catch {
      throw new DiskReceiptFailure(diskReceiptUnavailable);
    }
    if (typeof bytes !== 'string' || !bytes.trim()) throw new DiskReceiptFailure(diskReceiptUnavailable);
    try {
      return JSON.parse(bytes);
    } catch {
      throw new DiskReceiptFailure(diskReceiptInvalid);
    }
  }
  const before = record('verified-before-reboot.json');
  const after = record('verified-after-reboot.json');
  const bootId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
  if (typeof guestToken !== 'string' || !/^system-firewall-[a-f0-9]{32}$/.test(guestToken) ||
    after?.guestToken !== guestToken || !bootId(before?.bootId) || after.firstBootId !== before.bootId ||
    !bootId(after.secondBootId) || after.secondBootId === before.bootId) {
    throw new DiskReceiptFailure(diskReceiptInvalid);
  }
  const verified = receiptValidator()(after.proof);
  if (!verified) throw new DiskReceiptFailure(diskReceiptInvalid);
  return JSON.stringify(verified);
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
    '[Unit]', 'After=multi-user.target', 'FailureAction=poweroff', '', '[Service]', 'Type=oneshot',
    'ExecStart=/opt/firewall-successor/node ' + guestTest,
    'StandardOutput=tty', 'StandardError=tty', 'TTYPath=/dev/ttyS0',
    'Environment=PERSISTENCE_MIN_FREE_BYTES=67108864',
    // The host owns the bounded QEMU process and observes progress across both boots.
    'TimeoutStartSec=infinity', '',
  ].join('\n'));
  const wants = guestPath(rootfs, '/etc/systemd/system/graphical.target.wants/firewall-fixture.service');
  fs.symlinkSync('../firewall-fixture.service', wants);
  write(rootfs, '/etc/systemd/system/firewall-fixture-uplink.service', [
    '[Unit]', 'After=local-fs.target', 'Before=network-online.target', 'FailureAction=poweroff',
    'ConditionPathExists=' + guestState + '/verified-before-reboot.json', '[Service]',
    'Type=oneshot', 'ExecStart=/opt/firewall-successor/node ' + guestTest + ' --uplink',
    'StandardOutput=tty', 'StandardError=journal', 'TTYPath=/dev/ttyS0', '',
  ].join('\n'));
  const uplink = guestPath(rootfs, '/etc/systemd/system/network-online.target.wants/firewall-fixture-uplink.service');
  fs.symlinkSync('../firewall-fixture-uplink.service', uplink);
  for (const name of ['systemd-networkd-wait-online.service', 'systemd-networkd-wait-online@.service', 'serial-getty@ttyS0.service']) {
    const filename = guestPath(rootfs, '/etc/systemd/system/' + name);
    fs.rmSync(filename, { force: true });
    fs.symlinkSync('/dev/null', filename);
  }
}

function milestoneIndex(phase, line) {
  const name = line === rebootMarker ? 'rebooting' : /^firewall-guest ([a-z-]+) at [0-9]{1,15}\.[0-9]{2}s$/.exec(line)?.[1];
  return milestones[phase].indexOf(name);
}

function observeBootLine(phase, progress, line) {
  const index = milestoneIndex(phase, line);
  if (index > progress.index) {
    progress.index = index;
    progress.operation = undefined;
    return true;
  }
  const marker = milestones[phase][progress.index] ?? 'no-milestone';
  const interval = operationsByMilestone[phase][marker];
  if (interval && line.startsWith(interval.prefix)) {
    const operation = line.slice(interval.prefix.length);
    if (interval.operations.includes(operation)) progress.operation = operation;
  }
  return false;
}

class BootFailure extends Error {
  constructor(phase, result, progress) {
    const outcome = result.outcome ?? (result.error?.code === 'ETIMEDOUT' ? 'timeout' : 'failed');
    super(failureCode(phase, outcome, milestones[phase][progress.index] ?? 'no-milestone', progress.operation));
    this.preserveWorkspace = outcome === 'termination-unconfirmed';
    const signal = os.constants.signals[result.signal];
    // Use the confirmed native exit or conventional signal exit status. A
    // timeout or missing proof is a failure even if QEMU exited with status 0.
    this.exitCode = !result.error && Number.isInteger(result.status) && result.status > 0 && result.status <= 255
      ? result.status : !result.error && Number.isInteger(signal) ? 128 + signal : 1;
  }
}

function bootProof(phase, result) {
  const output = result.stdout ?? '';
  if (!result.error && result.status === 0 && !result.signal) {
    if (phase === 'first' && output.split(/\r?\n/).includes(rebootMarker)) return;
    if (phase === 'second') {
      const receipt = output.split('\n').find(line => line.startsWith('{"format":"' + proofFormat + '"'));
      if (receipt) {
        try {
          const proof = JSON.parse(receipt);
          const { firewallHostReceipt } = require('../../apps/bootstrapper/dist/modules/firewall/proof');
          const verified = firewallHostReceipt(proof);
          if (verified) return JSON.stringify(verified);
        } catch {
          // An incomplete or malformed receipt is an ordinary boot failure.
        }
      }
    }
  }
  const progress = { index: -1 };
  for (const line of output.split(/\r?\n/).slice(0, -1)) observeBootLine(phase, progress, line);
  throw new BootFailure(phase, result, progress);
}

async function runBootProcess(phase, binary, args, { cwd, env, deadline, idleMs, signal, onProgress, completedProof }) {
  const { ManagedChildProcess } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
  const remaining = Math.ceil(deadline - performance.now());
  const progress = { index: -1 };
  if (remaining <= 0) throw new BootFailure(phase, { outcome: 'budget-exhausted' }, progress);
  const idle = new AbortController();
  const idleReason = Symbol('boot-idle');
  const cancellation = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal;
  let timer;
  let partial = '';
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(idleReason), idleMs);
  }
  function observe(chunk, stream) {
    if (stream !== 'stdout') return;
    // The process adapter bounds both streams. Never forward arbitrary console text.
    const lines = (partial + chunk.toString('latin1')).split('\n');
    partial = lines.pop();
    for (const row of lines) {
      if (!observeBootLine(phase, progress, row.replace(/\r$/, ''))) continue;
      arm();
      onProgress?.(milestones[phase][progress.index]);
    }
  }
  let output;
  arm();
  try {
    output = await new ManagedChildProcess().run(binary, args, {
      cwd, env, signal: cancellation, timeout: remaining, maxBuffer: 256 * 1024, output: observe,
    });
  } catch (cause) {
    let outcome = 'failed';
    if (cause.failureKind === 'timeout') outcome = 'budget-exhausted';
    if (cause.failureKind === 'cancelled') outcome = cancellation.reason === idleReason ? 'timeout' : 'canceled';
    if (typeof cause.terminationConfirmed === 'function' && !cause.terminationConfirmed()) outcome = 'termination-unconfirmed';
    if (completedProof && outcome === 'failed' && milestones.second[progress.index] === finalSecondMilestone) {
      outcome = processOutcomes.includes(cause.failureKind) ? cause.failureKind : 'process-error';
    }
    const result = { outcome, status: cause.status, signal: cause.signal };
    if (outcome !== 'failed' && !processOutcomes.includes(outcome)) result.error = cause;
    throw new BootFailure(phase, result, progress);
  } finally {
    clearTimeout(timer);
  }
  // Read durable evidence only after the native process has exited successfully and drained.
  return completedProof ? completedProof() : bootProof(phase, { status: 0, stdout: output });
}

function boot(input, disk, nonce, phase, deadline, signal) {
  const started = performance.now();
  return runBootProcess(phase, input.qemu, [
    '-no-user-config', '-nodefaults', '-no-reboot', '-machine', 'pc',
    '-accel', input.accelerator === 'kvm' ? 'kvm' : 'tcg,thread=multi,tb-size=128', '-smp', '2', '-m', '896',
    '-display', 'none', '-serial', 'stdio', '-monitor', 'none', '-nic', 'none',
    '-L', input.firmware, '-bios', input.bios, '-kernel', input.kernel,
    '-smbios', 'type=1,serial=' + nonce,
    '-append', 'root=/dev/vda rw rootwait console=ttyS0 quiet panic=1 systemd.unit=graphical.target',
    '-drive', 'file=' + disk + ',format=raw,if=virtio',
  ], {
    cwd: path.dirname(disk), signal, deadline, idleMs: bootIdleMs[phase],
    ...(phase === 'second' && { completedProof: () => readDiskBootProof(disk, nonce) }),
    onProgress: marker => console.error('firewall-guest verified ' + phase + ' ' + marker +
      ' after ' + Math.round(performance.now() - started) + 'ms'),
    env: {
      PATH: process.env.PATH,
      ...(process.env.SYSTEM_TEST_GUEST_QEMU_LIBRARIES ? { LD_LIBRARY_PATH: selected('SYSTEM_TEST_GUEST_QEMU_LIBRARIES', 'dir') } : {}),
    },
  });
}

async function run() {
  assert.equal(process.env.SYSTEM_TEST_ISOLATED, '1', 'Select isolated guest verification explicitly');
  receiptValidator();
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
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  let primaryFailure;
  try {
    const rootfs = path.join(workspace, 'root'), disk = path.join(workspace, 'root.ext4');
    const archive = path.join(workspace, 'guest-root.tar');
    fs.mkdirSync(rootfs);
    // This directory becomes / in the guest. The private parent protects it on the verifier.
    fs.chmodSync(rootfs, 0o755);
    prepare(rootfs, input, nonce);
    native('tar', ['--create', '--file', archive, '--numeric-owner', '--owner=0', '--group=0', '-C', rootfs, '.']);
    fs.rmSync(rootfs, { recursive: true });
    fs.closeSync(fs.openSync(disk, 'wx', 0o600));
    fs.truncateSync(disk, 2 * 1024 ** 3);
    native('mkfs.ext4', ['-q', '-m', '0', '-L', 'cloudimg-rootfs', '-d', archive, disk]);
    fs.unlinkSync(archive);
    const deadline = performance.now() + totalBootBudgetMs;
    await boot(input, disk, nonce, 'first', deadline, controller.signal);
    console.log(await boot(input, disk, nonce, 'second', deadline, controller.signal));
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
    if (!primaryFailure?.preserveWorkspace) {
      try {
        fs.rmSync(workspace, { recursive: true, force: true });
      } catch (cleanupError) {
        if (!primaryFailure) throw cleanupError;
        console.error('Firewall guest workspace cleanup failed.');
      }
    }
  }
}

if (require.main === module) {
  run().catch(error => {
    if (!(error instanceof BootFailure || error instanceof DiskReceiptFailure)) throw error;
    console.error(failureLine(error.message));
    process.exitCode = error.exitCode;
  });
}

module.exports = { bootProof, bootFailureCodes, readDiskBootProof, runBootProcess };
