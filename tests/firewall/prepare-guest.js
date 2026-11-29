'use strict';

// Build-time inputs for the offline Ubuntu host verifier.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const destination = process.argv[2] ?? '/opt/firewall-guest';
assert(path.isAbsolute(destination) && path.resolve(destination) === destination && destination !== '/');
const rootFile = 'ubuntu-26.04-minimal-cloudimg-amd64-root.tar.xz';
const rootSha256 = '79af8c272dada800338396bfda6d3a4d8217dcd970735859c0507146aa8486f6';
const base = 'https://cloud-images.ubuntu.com/minimal/releases/resolute/release-20261124';
const kernel = '7.0.0-44-generic';
const kernelBuild = '7.0.0-44.44';

function native(binary, args, options = {}) {
  return execFileSync(binary, args, {
    cwd: destination, timeout: 240_000, maxBuffer: 4 * 1024 ** 2, encoding: 'utf8', ...options,
  });
}

fs.mkdirSync(destination);
for (const filename of ['SHA256SUMS', 'SHA256SUMS.gpg', rootFile]) {
  native('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
    '--proto-redir', '=https', '--retry', '2', '--max-time', '90', '--output', filename, base + '/' + filename]);
}
native('gpgv', ['--keyring', '/usr/share/keyrings/ubuntu-cloudimage-keyring.gpg', 'SHA256SUMS.gpg', 'SHA256SUMS']);
const recorded = fs.readFileSync(path.join(destination, 'SHA256SUMS'), 'utf8').split('\n')
  .find(line => line.endsWith(' *' + rootFile));
assert.equal(recorded, rootSha256 + ' *' + rootFile);
native('sha256sum', ['--check', '--strict'], { input: recorded + '\n' });
fs.renameSync(path.join(destination, rootFile), path.join(destination, 'root.tar.xz'));

const status = path.join(destination, 'guest-package-status');
fs.writeFileSync(status, native('tar', ['--extract', '--to-stdout', '--file', 'root.tar.xz', 'var/lib/dpkg/status']));
const packages = path.join(destination, 'packages');
fs.mkdirSync(packages);
native('apt-get', ['-o', 'Debug::NoLocking=1', '-o', 'Dir::State::status=' + status,
  '-o', 'Dir::Cache::archives=' + packages, '--download-only', '--assume-yes', '--no-install-recommends',
  'install', 'ufw', 'fail2ban', 'nftables', 'iproute2', 'kmod', 'procps']);
fs.unlinkSync(status);

const download = fs.mkdtempSync(path.join(destination, 'kernel-debs-'));
const extracted = path.join(destination, 'kernel');
fs.mkdirSync(extracted);
try {
  native('apt-get', ['download', 'linux-image-unsigned-' + kernel + '=' + kernelBuild,
    'linux-modules-' + kernel + '=' + kernelBuild], { cwd: download });
  const archives = fs.readdirSync(download).filter(name => name.endsWith('.deb'));
  assert.equal(archives.length, 2, 'Expected the pinned image and kernel module packages');
  for (const archive of archives) native('dpkg-deb', ['--extract', path.join(download, archive), extracted]);
  fs.symlinkSync('usr/lib', path.join(extracted, 'lib'));
  native('depmod', ['--basedir', extracted, kernel]);
  for (const name of ['nf_tables', 'nf_conntrack', 'ip_tables', 'nf_nat', 'veth']) {
    const module = native('modinfo', ['--basedir', extracted, '--set-version', kernel, '--filename', name]).trim();
    assert(module.startsWith(extracted + '/') && fs.statSync(module).isFile(), 'Required guest kernel module unavailable');
  }
} finally {
  fs.rmSync(download, { recursive: true, force: true });
}
