'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ManagedChildProcess } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { CliInstallationService, runtimePackage } = require('../../apps/bootstrapper/dist/modules/host-bootstrap/cliInstallation.service');
const { selectedCliArtifact } = require('../../apps/bootstrapper/dist/modules/project-ci/cliArtifact');
const { CliPublicRelease } = require('../../apps/bootstrapper/dist/modules/host-bootstrap/cliPublicRelease');
const { CliSelfUpdateService } = require('../../apps/bootstrapper/dist/modules/host-bootstrap/cliSelfUpdate.service');
const { PublicReleaseAssetsService } = require('../../apps/bootstrapper/dist/modules/host/publicReleaseAssets.service');
const app = path.resolve(__dirname, '../../apps/bootstrapper');
const rootOnly = { skip: process.getuid?.() !== 0 };
const digest = (bytes, algorithm = 'sha256', encoding = 'hex') => crypto.createHash(algorithm).update(bytes).digest(encoding);
const file = (name, bytes, mode = 0o600) => {
  fs.mkdirSync(path.dirname(name), { recursive: true, mode: 0o755 });
  fs.writeFileSync(name, bytes, { mode });
};
const publisher = 'kihyoun/system';

function packaged(directory, version, digit) {
  const staging = path.join(directory, 'fixture-' + version);
  fs.mkdirSync(staging, { mode: 0o755 });
  const root = path.join(staging, 'package');
  const src = {
    format: 'system-cli-source-v1', version, sourceRevision: digit.repeat(40),
    sourceTree: 'f'.repeat(40), pipelineId: 12, packageJobId: 13,
  };
  file(path.join(root, 'package.json'), JSON.stringify({
    name: '@systembootstrapper/cli', version, bin: { 'system-bootstrapper': 'dist/cli/main.js' },
  }), 0o644);
  file(path.join(root, 'assets/source.json'), JSON.stringify(src), 0o644);
  file(path.join(root, 'dist/cli/main.js'), '#!/usr/bin/env node\n' +
    'const args=process.argv.slice(2); if(args[0]==="--version")console.log(' + JSON.stringify(version) + ');' +
    'else if(args.join(" ")==="self-update --help")console.log("Usage: self-update install");else process.exitCode=2;\n', 0o755);
  const archive = path.join(staging, 'package.tgz');
  execFileSync('tar', ['-czf', archive, '-C', staging, 'package']);
  return { archive, ...releaseFixture(src, fs.readFileSync(archive)) };
}

function preparedRelease() {
  const { bytes, version, sourceRevision, sourceTree } = selectedCliArtifact();
  const source = JSON.parse(execFileSync(
    'tar', ['-xzOf', '-', 'package/assets/source.json'],
    { input: bytes, encoding: 'utf8', timeout: 15000, maxBuffer: 16384 },
  ));
  assert.equal(version, require('../../apps/bootstrapper/package.json').version);
  assert.equal(source.sourceRevision, sourceRevision);
  assert.equal(source.sourceTree, sourceTree);
  for (const key of ['pipelineId', 'packageJobId']) {
    assert(Number.isSafeInteger(source[key]) && source[key] > 0,
      'Prepare the CLI companion with positive CI_PIPELINE_ID and CI_JOB_ID fixture values');
  }
  return releaseFixture(source, bytes);
}

// The publisher is simulated. The prepared target package is served byte for byte.
function releaseFixture(src, bytes) {
  const { version } = src;
  const receipt = { ...src, name: '@systembootstrapper/cli', filename: 'systembootstrapper-cli-' + version + '.tgz',
    sha256: digest(bytes), integrity: 'sha512-' + digest(bytes, 'sha512', 'base64') };
  const id = digit => 'sha256:' + digit.repeat(64);
  const tag = 'v' + version;
  const metadata = {
    format: 'system-accepted-release-v1', version, tag, platform: 'linux/amd64',
    source: { repository: 'https://github.com/' + publisher + '.git', revision: src.sourceRevision,
      tree: src.sourceTree, sourceLayout: version === '2.0.1' ? 'system-monorepo-v1' : 'system-monorepo-v2', wizardSourceTree: 'b'.repeat(40) },
    acceptance: { candidateJobId: 10, controllerWizardSameAttempt: true, requiredChecksPassed: true },
    images: Object.fromEntries(['controller','wizard'].map(role => [role, {
      reference: 'docker.io/example/' + role + '@' + id('1'), imageId: id('2'), configDigest: id('3'),
    }])), quickstart: { cli: receipt },
  };
  return { bytes, metadata, tag, receipt };
}

function fixture(t, targetRelease) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-self-update-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = packaged(root, '2.0.1', 'a');
  const target = targetRelease || packaged(root, '2.1.0', 'c');
  const legacyRuntime = path.join(root, 'legacy');
  const workspace = path.join(legacyRuntime, 'cli/node_modules/@systembootstrapper');
  fs.mkdirSync(workspace, { recursive: true, mode: 0o755 });
  execFileSync('tar', ['-xzf', previous.archive, '-C', workspace]);
  const packageRoot = runtimePackage(legacyRuntime);
  fs.renameSync(path.join(workspace, 'package'), packageRoot);
  const previousEntry = path.join(packageRoot, 'dist/cli/main.js');
  const nodeExecutable = fs.realpathSync(process.execPath);
  const code = fs.readFileSync(previousEntry, 'utf8');
  fs.writeFileSync(previousEntry, '#!' + nodeExecutable + '\n' + code.slice(code.indexOf('\n') + 1));
  file(path.join(legacyRuntime, 'accepted-release.json'), JSON.stringify(previous.metadata));
  file(path.join(legacyRuntime, 'accepted-cli.tgz'), previous.bytes);
  const command = path.join(root, 'bin/system-bootstrapper');
  fs.mkdirSync(path.dirname(command), { mode: 0o755 });
  const link = '../legacy/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js';
  fs.symlinkSync(link, command);
  const binding = path.join(root, 'host/cli-installation.json');
  const checkout = path.join(root, 'checkout'), persistenceEnv = path.join(root, 'host/persistence.env');
  fs.mkdirSync(checkout, { mode: 0o755 });
  const installedSource = {
    sourceCommit: previous.receipt.sourceRevision, sourceTree: previous.receipt.sourceTree,
    sourceLayout: 'system-monorepo-v1', wizardSourceTree: 'b'.repeat(40),
  };
  const bindingBytes = JSON.stringify({
    format: 'system-cli-installation-v1', checkout, persistenceEnv, packageRoot, nodeExecutable,
    source: installedSource, cli: previous.receipt,
  }) + '\n';
  file(binding, bindingBytes);
  file(persistenceEnv, 'PERSISTENCE_MODE=local\nPERSISTENT_DIR=' + path.join(root, 'live') + '\n');

  const paths = { binding, command, packageRoot, nodeExecutable, releases: path.join(root, 'releases'), legacyRuntime };
  const host = { rootUser: () => true, source: () => installedSource };
  const installation = new CliInstallationService(host, paths);
  const filename = 'system-release-' + target.tag + '.json';
  const prefix = 'https://github.com/' + publisher + '/releases/download/' + target.tag + '/';
  const api = 'https://api.github.com/repos/' + publisher;
  const metadata = Buffer.from(JSON.stringify(target.metadata) + '\n');
  const expected = new Map([
    [api + '/releases/tags/' + target.tag, JSON.stringify({ id: 42, tag_name: target.tag, draft: false, prerelease: false,
      assets: [filename, filename + '.sha256', target.receipt.filename].map(name => ({ name, browser_download_url: prefix + name })) })],
    [api + '/git/ref/tags/' + target.tag, JSON.stringify({ ref: 'refs/tags/' + target.tag, object: { type: 'commit', sha: target.receipt.sourceRevision } })],
    [api + '/git/commits/' + target.receipt.sourceRevision, JSON.stringify({
      sha: target.receipt.sourceRevision, tree: { sha: target.receipt.sourceTree },
    })],
    [prefix + filename, metadata], [prefix + filename + '.sha256', digest(metadata) + '  ' + filename + '\n'],
    [prefix + target.receipt.filename, target.bytes],
  ]);
  let requests = 0, failActivation = false;
  const transport = async (address, options) => {
    requests++;
    assert.equal(options.credentials, 'omit');
    assert(!Object.keys(options.headers || {}).some(key => key.toLowerCase() === 'authorization'));
    assert(expected.has(String(address)), 'Only exact anonymous release and Git source assets are queried.');
    return new Response(expected.get(String(address)), { status: 200 });
  };
  const release = new CliPublicRelease(new PublicReleaseAssetsService(transport), transport);
  const child = new ManagedChildProcess();
  const update = new CliSelfUpdateService(installation, release, { run: (binary, args, opts) => {
    if (failActivation && binary === command && fs.readlinkSync(command) !== link) throw Error('fixture-activation-failed');
    return child.run(binary, args, opts);
  } });
  return { root, paths, host, update, previous, target, link, previousEntry, bindingBytes, expected, prefix, filename,
    requests: () => requests, failActivation: () => { failActivation = true; }, journal: path.join(paths.releases, 'selection.json') };
}

test('the exact public CLI is installed offline, selected by one symlink and rolled back repeatedly without changing generation A', rootOnly, async t => {
  const f = fixture(t, preparedRelease());
  const version = f.target.receipt.version;
  assert.deepEqual(await f.update.execute('status'), { activeVersion: '2.0.1', previousVersion: null, pending: null });
  assert(!fs.existsSync(f.paths.releases));
  const previousMask = process.umask(0o002);
  try {
    assert.deepEqual(await f.update.execute('install', f.target.tag), { activeVersion: version, previousVersion: '2.0.1', pending: null });
  } finally {
    process.umask(previousMask);
  }
  assert.equal(execFileSync(f.paths.command, ['--version'], { encoding: 'utf8' }).trim(), version);
  assert.match(execFileSync(f.paths.command, ['--help'], { encoding: 'utf8' }),
    /self-update\s+|CLI setup:/);
  const retained = path.join(f.paths.releases, f.target.tag, 'accepted-cli.tgz');
  assert(fs.readFileSync(retained).equals(f.target.bytes), 'Activation retains the exact source-bound companion');
  assert.equal(fs.readFileSync(f.paths.binding, 'utf8'), f.bindingBytes);
  assert(fs.existsSync(f.previousEntry));
  const selected = new CliInstallationService(f.host, { ...f.paths, packageRoot: runtimePackage(path.join(f.paths.releases, f.target.tag)) });
  assert.deepEqual(selected.resolve(), { checkout: path.join(f.root, 'checkout'), persistenceEnv: path.join(f.root, 'host/persistence.env') });
  const before = f.requests();
  await f.update.execute('install', f.target.tag);
  assert.equal(f.requests(), before);
  for (let n = 0; n < 2; n++) {
    assert.deepEqual(await f.update.execute('rollback'), { activeVersion: '2.0.1', previousVersion: null, pending: null });
    assert.equal(fs.readlinkSync(f.paths.command), f.link);
    assert.equal(execFileSync(f.paths.command, ['--version'], { encoding: 'utf8' }).trim(), '2.0.1');
  }
  assert.equal(f.requests(), before, 'Rollback reads only retained verified runtime bytes.');
});

test('bad publisher evidence and failed activation keep the old trusted entry intact', rootOnly, async t => {
  const f = fixture(t);
  const checksum = f.expected.get(f.prefix + f.filename + '.sha256');
  f.expected.set(f.prefix + f.filename + '.sha256', 'wrong');
  await assert.rejects(f.update.execute('install', f.target.tag), /cli-update-release-checksum-mismatch/);
  f.expected.set(f.prefix + f.filename + '.sha256', checksum);
  const bytes = f.expected.get(f.prefix + f.target.receipt.filename);
  f.expected.set(f.prefix + f.target.receipt.filename, Buffer.from('substituted'));
  await assert.rejects(f.update.execute('install', f.target.tag), /artifact differs/);
  f.expected.set(f.prefix + f.target.receipt.filename, bytes);
  f.failActivation();
  await assert.rejects(f.update.execute('install', f.target.tag), /fixture-activation-failed/);
  assert.equal(fs.readlinkSync(f.paths.command), f.link);
  assert.equal(fs.readFileSync(f.paths.binding, 'utf8'), f.bindingBytes);
  assert.deepEqual(await f.update.execute('recover'), { activeVersion: '2.0.1', previousVersion: null, pending: null });
});

test('recovery handles power-loss journals before or after the atomic switch and refuses foreign launchers', rootOnly, async t => {
  const f = fixture(t);
  await f.update.execute('install', f.target.tag);
  const selected = JSON.parse(fs.readFileSync(f.journal, 'utf8'));
  const interrupted = { format: selected.format, active: selected.previous, previous: null,
    pending: { action: 'install', next: selected.active, previous: selected.previous } };
  const replace = target => {
    const next = f.paths.command + '.fixture';
    fs.symlinkSync(target, next);
    fs.renameSync(next, f.paths.command);
  };
  const pending = () => fs.writeFileSync(f.journal, JSON.stringify(interrupted) + '\n');
  pending();
  assert.equal((await f.update.execute('status')).pending, 'install');
  assert.deepEqual(await f.update.execute('recover'), { activeVersion: '2.1.0', previousVersion: '2.0.1', pending: null });
  replace(f.link);
  pending();
  assert.deepEqual(await f.update.execute('recover'), { activeVersion: '2.0.1', previousVersion: null, pending: null });
  pending();
  replace('/foreign/launcher');
  await assert.rejects(f.update.execute('recover'), /cli-update-command-changed/);
  assert.equal(fs.readlinkSync(f.paths.command), '/foreign/launcher');
});

test('an update-capable rescue invocation rolls back a broken active launcher', rootOnly, async t => {
  const f = fixture(t);
  await f.update.execute('install', f.target.tag);
  fs.writeFileSync(fs.realpathSync(f.paths.command), 'damaged active executable');
  assert.deepEqual(await f.update.execute('rollback'), { activeVersion: '2.0.1', previousVersion: null, pending: null });
  assert.equal(execFileSync(f.paths.command, ['--version'], { encoding: 'utf8' }).trim(), '2.0.1');
});

test('self-update help takes no host actions', () => {
  const result = execFileSync(process.execPath, [path.join(app, 'dist/cli/main.js'), 'self-update', '--help'], { encoding: 'utf8' });
  assert.match(result, /self-update install vMAJOR\.MINOR\.PATCH \| status \| rollback \| recover/);
});
