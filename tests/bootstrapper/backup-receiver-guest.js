'use strict';

// Boot an offline Linux guest so the installed OpenSSH receiver can use
// ordinary privilege separation and findmnt can probe a real, private UUID.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { selectedCliArtifact } = require('../../apps/bootstrapper/dist/modules/project-ci/cliArtifact');

const checkout = path.resolve(__dirname, '../..');
const runtime = '/opt/system-bootstrapper-runtime';
const packageRoot = runtime + '/cli/node_modules/@systembootstrapper/cli';
const maxBootMilliseconds = 240_000;
const ramMiB = 768;

function native(binary, args, options = {}) {
  return execFileSync(binary, args, {
    encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024, ...options,
  });
}

function guestFiles(root) {
  const file = (target, bytes, mode = 0o644) => {
    const filename = path.join(root, target);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, bytes, { mode });
  };
  const copy = (source, target = source) => {
    const filename = path.join(root, target);
    if (fs.existsSync(filename)) return;
    file(target, fs.readFileSync(source), fs.statSync(source).mode & 0o777);
  };
  const link = (source, target) => {
    const filename = path.join(root, target);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.symlinkSync(source, filename);
  };
  const executable = (source, target = source) => {
    copy(source, target);
    for (const line of native('ldd', [source]).split('\n')) {
      assert(!line.includes('not found'), 'A native guest executable dependency is missing');
      const library = /(?:=>\s+|^\s*)(\/\S+)\s+\(/.exec(line)?.[1];
      if (library) copy(library);
    }
  };
  return { file, copy, link, executable };
}

function kernelModules(files, version) {
  const guest = new Set();
  for (const module of ['virtio_pci', 'virtio_blk', 'ext4']) {
    for (const row of native('modprobe', ['--show-depends', '--set-version', version, module]).trim().split('\n')) {
      if (row.startsWith('builtin ')) continue;
      const filename = /^insmod (\/\S+)$/.exec(row)?.[1];
      assert(filename, 'Could not verify the selected guest kernel module');
      files.copy(filename);
      guest.add(filename);
    }
  }
  return [...guest].map(filename => '/usr/sbin/insmod ' + filename);
}

function acceptedFixture(root, files) {
  const cli = selectedCliArtifact();
  const identity = JSON.parse(native('tar', [
    '-xOzf', process.env.SYSTEM_CLI_ARTIFACT, 'package/assets/source.json',
  ]));
  assert(Number.isSafeInteger(identity.pipelineId) && identity.pipelineId > 0 &&
    Number.isSafeInteger(identity.packageJobId) && identity.packageJobId > 0,
  'The source-bound guest package must have its producing fixture IDs');
  files.file(runtime + '/accepted-cli.tgz', cli.bytes, 0o600);
  const directory = path.join(root, path.dirname(packageRoot));
  fs.mkdirSync(directory, { recursive: true });
  native('tar', ['--extract', '--gzip', '--no-same-owner', '--no-same-permissions',
    '--file', path.join(root, runtime, 'accepted-cli.tgz'), '--directory', directory]);
  fs.renameSync(path.join(directory, 'package'), path.join(root, packageRoot));

  const image = 'sha256:' + 'a'.repeat(64);
  files.file(runtime + '/accepted-release.json', JSON.stringify({
    format: 'system-accepted-release-v1', version: cli.version, tag: 'v' + cli.version,
    platform: 'linux/amd64', source: {
      repository: 'https://github.com/kihyoun/system.git',
      revision: cli.sourceRevision, tree: cli.sourceTree, sourceLayout: 'system-monorepo-v2',
      wizardSourceTree: 'b'.repeat(40),
    },
    acceptance: { candidateJobId: 1, controllerWizardSameAttempt: true, requiredChecksPassed: true },
    images: Object.fromEntries(['controller', 'wizard'].map(role => [role, {
      reference: 'docker.io/example/' + role + '@' + image, imageId: image, configDigest: image,
    }])),
    quickstart: { cli: {
      ...identity, name: '@systembootstrapper/cli', filename: 'systembootstrapper-cli-' + cli.version + '.tgz',
      sha256: cli.sha256, integrity: 'sha512-' + crypto.createHash('sha512').update(cli.bytes).digest('base64'),
    } },
  }), 0o600);
  files.file(runtime + '/node-executable', runtime + '/node\n', 0o600);

  for (const filename of ['tests/bootstrapper/backup-receiver-ssh.js', 'tests/shared/coordinated-backup-fixture.js']) {
    files.copy(path.join(checkout, filename), '/candidate/' + filename);
  }
  fs.mkdirSync(path.join(root, '/candidate/apps/bootstrapper'), { recursive: true });
  for (const component of ['dist', 'package.json']) {
    files.link(packageRoot + '/' + component, '/candidate/apps/bootstrapper/' + component);
  }
}

function populate(root, version) {
  const files = guestFiles(root);
  const preAuth = ['/usr/lib/openssh/sshd-session', '/usr/lib/openssh/sshd-auth'].filter(filename =>
    fs.existsSync(filename));
  for (const [source, target] of [
    ['/usr/bin/ssh'], ['/usr/bin/ssh-keygen'], ['/usr/bin/rsync'], ['/usr/sbin/sshd'],
    ['/usr/bin/findmnt'], ['/usr/bin/flock'], ['/usr/bin/umount'], ['/usr/bin/tar'], ['/usr/bin/gzip'],
    ['/usr/sbin/ip'], ['/usr/sbin/insmod'], [process.execPath, runtime + '/node'], ...preAuth.map(filename => [filename]),
  ]) {
    files.executable(source, target);
  }
  files.copy('/usr/bin/busybox', '/bin/busybox');
  for (const name of ['sh', 'mount', 'poweroff', 'mkdir']) files.link('/bin/busybox', '/bin/' + name);
  files.file('/etc/passwd',
    'root:x:0:0:root:/root:/bin/sh\nsshd:x:100:65534:sshd:/run/sshd:/usr/sbin/nologin\n');
  files.file('/etc/group', 'root:x:0:\nnogroup:x:65534:\n');
  files.file('/etc/shadow', 'root:invalid-hash:20400:0:99999:7:::\nsshd:!:20400:0:99999:7:::\n', 0o600);
  files.file('/etc/nsswitch.conf', 'passwd: files\ngroup: files\nshadow: files\nhosts: files\n');
  files.file('/etc/hosts', '127.0.0.1 localhost\n');
  for (const directory of ['/dev', '/proc', '/sys', '/run', '/root', '/tmp', '/usr/local/bin', '/backup-medium']) {
    fs.mkdirSync(path.join(root, directory), { recursive: true, mode: directory === '/tmp' ? 0o1777 : 0o755 });
  }
  files.link('/run', '/var/run');
  acceptedFixture(root, files);
  files.file('/init', [
    '#!/bin/sh',
    'PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; export PATH',
    'mount -t devtmpfs devtmpfs /dev',
    'exec </dev/console >/dev/console 2>&1',
    'trap "poweroff -f" EXIT',
    'set -eu',
    'mount -t proc proc /proc',
    'mount -t sysfs sysfs /sys',
    ...kernelModules(files, version),
    'ip link set lo up',
    'mount -t ext4 /dev/vda /backup-medium',
    '/bin/busybox rmdir /backup-medium/lost+found',
    runtime + '/node ' + packageRoot + '/dist/cli/main.js cli-install --runtime ' + runtime,
    'cd /candidate',
    'SYSTEM_TEST_ISOLATED=1 SYSTEM_TEST_BACKUP_MOUNT=/backup-medium ' +
      runtime + '/node --test --test-reporter=tap tests/bootstrapper/backup-receiver-ssh.js',
    'echo backup-receiver-guest-passed',
    '',
  ].join('\n'), 0o755);
}

function run() {
  assert.equal(process.env.SYSTEM_TEST_ISOLATED, '1');
  assert(!fs.existsSync('/var/run/docker.sock'));
  process.umask(0o022);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-receiver-guest-'));
  try {
    const boot = process.env.SYSTEM_TEST_GUEST_BOOT || '/boot';
    const kernels = fs.readdirSync(boot).filter(name => /^vmlinuz-[A-Za-z0-9.-]+$/.test(name));
    assert.equal(kernels.length, 1, 'The verifier needs exactly one reviewed test-image kernel');
    const [kernel] = kernels;
    const root = path.join(base, 'root');
    fs.mkdirSync(root);
    populate(root, kernel.slice('vmlinuz-'.length));
    const initrd = path.join(base, 'initrd');
    const fd = fs.openSync(initrd, 'wx', 0o600);
    try {
      const files = native('find', ['.', '-print0'], { cwd: root });
      native('cpio', ['--null', '--create', '--format=newc', '--owner=0:0', '--quiet'], {
        cwd: root, input: files, stdio: ['pipe', fd, 'pipe'],
      });
    } finally {
      fs.closeSync(fd);
    }
    const disk = path.join(base, 'backup.ext4');
    fs.closeSync(fs.openSync(disk, 'wx', 0o600));
    fs.truncateSync(disk, 64 * 1024 ** 2);
    native('mkfs.ext4', ['-q', '-m', '0', '-U', 'random', disk]);
    const result = spawnSync('qemu-system-x86_64', [
      '-no-user-config', '-nodefaults', '-no-reboot', '-machine', 'pc',
      '-accel', 'tcg,thread=multi,tb-size=64', '-smp', '2', '-m', String(ramMiB),
      '-display', 'none', '-serial', 'stdio', '-monitor', 'none', '-nic', 'none',
      '-L', process.env.SYSTEM_TEST_GUEST_FIRMWARE || '/usr/share/qemu',
      '-bios', process.env.SYSTEM_TEST_GUEST_BIOS || '/usr/share/seabios/bios-256k.bin',
      '-kernel', path.join(boot, kernel), '-initrd', initrd,
      '-append', 'console=ttyS0 quiet panic=-1 rdinit=/init',
      '-drive', 'file=' + disk + ',format=raw,if=virtio',
    ], { encoding: 'utf8', timeout: maxBootMilliseconds, maxBuffer: 128 * 1024 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^backup-receiver-guest-passed\r?$/m, result.stdout);
    // Print only the fixture diagnostic from the successful native test.
    const receipt = result.stdout.split('\n').find(line => line.includes('"exactFilesystemUuid":true'));
    assert(receipt, 'Missing native SSH transfer receipt');
    console.log(receipt.trim());
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

run();
