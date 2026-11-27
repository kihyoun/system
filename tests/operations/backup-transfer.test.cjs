'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ManagedChildProcess } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const {
  RemoteBackupCatalog,
} = require('../../apps/bootstrapper/dist/modules/storage/remoteBackupCatalog');
const {
  BackupTransferService,
  receiverRsyncArguments,
  forcedBackupCommand,
} = require('../../apps/bootstrapper/dist/modules/storage/backupTransfer.service');
const { create } = require('../../apps/bootstrapper/dist/modules/storage/manifest');
const { readyFixture, checksum } = require('../shared/coordinated-backup-fixture');

if (process.argv[2] === '--wire') {
  // rsync invokes a separate receiver process. Only the SSH channel is substituted in this contract test.
  const [host, command, ...wire] = process.argv.slice(3);
  assert.equal(host, 'vault.test');
  assert.match(command, /^system-bootstrapper backup-receiver transfer vault [a-f0-9]{32}$/);
  new ManagedChildProcess()
    .run('rsync', receiverRsyncArguments(wire, process.env.TEST_LINK_BASIS), {
      cwd: process.env.TEST_RECEIVER,
      env: process.env,
      inheritStdin: true,
      inherit: true,
      timeout: null,
    })
    .catch(() => {
      process.exitCode = 1;
    });
} else {
  function fixture(t) {
    const previousEnv = {
      GITLAB_IMAGE: process.env.GITLAB_IMAGE,
      GITLAB_IMAGE_ID: process.env.GITLAB_IMAGE_ID,
    };
    Object.assign(process.env, {
      GITLAB_IMAGE: 'gitlab/test:1',
      GITLAB_IMAGE_ID: 'sha256:' + 'b'.repeat(64),
    });
    t.after(() => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'external-seed-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const target = {
      directory: path.join(root, 'catalog'),
      identity: 'a'.repeat(32),
      protected: new Set(),
    };
    fs.mkdirSync(target.directory, { mode: 0o700 });
    const directoryStat = fs.statSync(target.directory, { bigint: true });
    target.device = directoryStat.dev;
    target.inode = directoryStat.ino;
    const repository = 'c'.repeat(32),
      catalog = new RemoteBackupCatalog(target);
    const source = (index, previous) => {
      const id = index.toString(16).padStart(32, '0'),
        generation = 'g-' + id + '-source';
      const snap = path.join(root, generation);
      fs.mkdirSync(snap, { mode: 0o700 });
      for (const dir of ['srv', 'ssl', 'letsencrypt']) fs.mkdirSync(path.join(snap, dir));
      const fixed = path.join(snap, 'srv', 'unchanged');
      if (previous) fs.linkSync(path.join(previous.snap, 'srv', 'unchanged'), fixed);
      else fs.writeFileSync(fixed, Buffer.alloc(256 * 1024, 65), { mode: 0o640 });
      fs.writeFileSync(path.join(snap, 'srv', 'database'), String(index));
      const incremental = path.join(snap, 'srv', 'blocks');
      const content = Buffer.alloc(1024 * 1024, 65);
      content.writeUInt32BE(index, 512 * 1024);
      fs.writeFileSync(incremental, content);
      fs.symlinkSync('database', path.join(snap, 'srv', 'db-link'));
      const metadata = create(snap, { generation, repository, owner: 'coordinated' });
      const { status, bytes, association } = readyFixture(id, {
        generation,
        manifestSha256: checksum(fs.readFileSync(path.join(snap, 'manifest.json'))),
        completedAt: metadata.completedAt,
      });
      const { manifest, manifestSha256, completedAt } = association;
      const seed = {
        generation,
        manifest,
        manifestSha256,
        completedAt,
        gitlabImage: 'gitlab/test:1',
        gitlabImageId: 'sha256:' + 'b'.repeat(64),
      };
      return {
        snap,
        bytes,
        pair: {
          format: 'system-backup-pair-export-v1',
          operation: id,
          startedAt: status.startedAt,
          completedAt: metadata.completedAt,
          seed,
          configuration: { filename: 'bootstrapper.zip', sha256: checksum(bytes) },
        },
      };
    };
    const calls = [],
      stats = [],
      native = new ManagedChildProcess();
    const service = new BackupTransferService({
      async run(binary, args, options) {
        calls.push(binary);
        if (binary === 'ssh') {
          assert(args.includes('-oStrictHostKeyChecking=yes'));
          if (args.includes('prepare')) {
            const frame = fs.readFileSync(options.inputFile),
              end = frame.indexOf(10);
            return JSON.stringify(
              await catalog.prepare(JSON.parse(frame.subarray(0, end)), frame.subarray(end + 1)),
            );
          }
          return JSON.stringify(await catalog.verify(args.at(-1)));
        }
        assert.equal(binary, 'rsync');
        const remote = args.find((arg) => arg.startsWith('--rsync-path='));
        const wire = [...args];
        wire[wire.indexOf('-e') + 1] = [process.execPath, __filename, '--wire']
          .map((token) => '"' + token.replaceAll('"', '""') + '"')
          .join(' ');
        await catalog.receive(remote.split(' ').at(-1), async (cwd, basis) => {
          stats.push(
            await native.run('rsync', wire, {
              ...options,
              env: { ...process.env, TEST_RECEIVER: cwd, TEST_LINK_BASIS: basis },
            }),
          );
        });
        return stats.at(-1);
      },
    });
    return {
      root,
      target,
      catalog,
      source,
      calls,
      stats,
      send: (entry) => service.send(entry.snap, entry.pair, entry.bytes, 'vault.test:vault'),
    };
  }

  test('two native rsync peers retain independent immutable generations and verify before pruning', async (t) => {
    const f = fixture(t),
      first = f.source(1),
      second = f.source(2, first);
    const location = (entry) =>
      path.join(f.target.directory, 'pairs', entry.pair.operation, 'seed', 'current', 'srv');
    assert.equal((await f.send(first)).manifestSha256, first.pair.seed.manifestSha256);
    const delta = await f.send(second);
    assert(delta.matchedBytes > 512 * 1024 && delta.literalBytes < 256 * 1024);
    const matched = /^Matched data: ([0-9,]+) bytes/m.exec(f.stats[1]);
    assert(
      matched && Number(matched[1].replaceAll(',', '')) > 512 * 1024,
      'changed file reuses more than half its remote blocks',
    );
    const firstFile = path.join(location(first), 'unchanged'),
      secondFile = path.join(location(second), 'unchanged');
    assert.equal(fs.statSync(firstFile).ino, fs.statSync(secondFile).ino);
    assert.notEqual(
      fs.statSync(firstFile).ino,
      fs.statSync(path.join(first.snap, 'srv', 'unchanged')).ino,
    );
    assert.equal(fs.readFileSync(path.join(location(first), 'database'), 'utf8'), '1');
    assert.equal(fs.readFileSync(path.join(location(second), 'database'), 'utf8'), '2');
    assert.equal(fs.readlinkSync(path.join(location(second), 'db-link')), 'database');
    assert.equal(fs.statSync(secondFile).mode & 0o777, 0o640);
    assert.equal(f.calls.filter((x) => x === 'rsync').length, 2);
    await f.send(second);
    assert.equal(
      f.calls.filter((x) => x === 'rsync').length,
      2,
      'verified retry transfers no payload',
    );
    f.target.keep = 1;
    const third = f.source(3, second),
      reservation = await f.catalog.prepare(third.pair, third.bytes);
    await assert.rejects(
      f.catalog.receive(reservation.token, async () => {
        throw Error('interrupted-transfer');
      }),
      /interrupted-transfer/,
    );
    await assert.rejects(
      f.catalog.receive(reservation.token, async () => {}),
      /EEXIST/,
    );
    assert.equal(
      fs.readlinkSync(path.join(f.target.directory, 'current')),
      'pairs/' + second.pair.operation,
    );
    await assert.rejects(
      f.catalog.prepare(third.pair, Buffer.from('damaged')),
      /checksum-mismatch/,
    );
    assert(fs.existsSync(firstFile));
    assert(fs.existsSync(secondFile));
    await f.send(third);
    assert.equal(
      (await f.catalog.verify(third.pair.operation)).configurationSha256,
      third.pair.configuration.sha256,
    );
    assert(!fs.existsSync(firstFile));
    assert(fs.existsSync(secondFile), 'an interrupted receiver still pins its verified basis');
    const latest = path.join(location(third), 'database');
    fs.writeFileSync(latest, 'X');
    await assert.rejects(f.catalog.verify(third.pair.operation));
  });

  test('retention counts verified pairs, preserves pinned and damaged pairs and rebuilds without a damaged basis', async (t) => {
    const f = fixture(t);
    const pairs = path.join(f.target.directory, 'pairs');
    const entries = [];
    for (let index = 1; index <= 4; index++) {
      const entry = f.source(index, entries.at(-1));
      entries.push(entry);
      await f.send(entry);
    }
    f.target.keep = 2;
    f.target.protected.add(entries[0].pair.operation);
    const corrupt = entries[3];
    fs.appendFileSync(path.join(pairs, corrupt.pair.operation, 'bootstrapper.zip'), 'damage');
    const replacement = f.source(5, corrupt);
    await f.send(replacement);
    assert.deepEqual(
      fs.readdirSync(pairs).sort(),
      [entries[0], entries[2], corrupt, replacement].map((entry) => entry.pair.operation),
    );
    const recovered = path.join(
      pairs,
      replacement.pair.operation,
      'seed',
      'current',
      'srv',
      'unchanged',
    );
    const damagedBasis = path.join(
      pairs,
      corrupt.pair.operation,
      'seed',
      'current',
      'srv',
      'unchanged',
    );
    assert.notEqual(fs.statSync(recovered).ino, fs.statSync(damagedBasis).ino);
    await f.send(entries[0]);
    assert.equal(
      fs.readlinkSync(path.join(f.target.directory, 'current')),
      'pairs/' + replacement.pair.operation,
    );
    const owner = path.join(pairs, replacement.pair.operation, 'owner');
    fs.writeFileSync(owner, 'foreign');
    await assert.rejects(f.send(f.source(6, replacement)), /owner-mismatch/);
  });

  test('forced SSH key permits only its selected receiver and the negotiated transfer command', () => {
    const prefix = 'system-bootstrapper backup-receiver ',
      id = 'a'.repeat(32);
    const wire = '--server -lHogtpAXrce.iLsfxCIvu --stats -@-1 --numeric-ids --fsync . .';
    for (const request of [
      'prepare vault',
      'verify vault ' + id,
      'transfer vault ' + id + ' ' + wire,
    ]) {
      assert.deepEqual(forcedBackupCommand('vault', prefix + request), request.split(' '));
    }
    for (const request of [
      'prepare other',
      'prepare vault extra',
      'verify vault',
      'prepare  vault',
      'serve vault',
      'transfer vault ' + id + ' ' + wire + ' /tmp',
      'prepare vault;more',
    ]) {
      assert.throws(() => forcedBackupCommand('vault', prefix + request));
    }
  });
  test('destination selection checks current mounted UUID and directory identity before catalog writes', (t) => {
    if (process.getuid() !== 0) {
      t.skip('requires namespace root');
      return;
    }
    const {
      remoteBackupTarget,
      withBackupTarget,
    } = require('../../apps/bootstrapper/dist/modules/storage/remoteBackupTarget');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mounted-backup-')),
      directory = path.join(root, 'catalog'),
      config = path.join(root, 'vault.json');
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(
      config,
      JSON.stringify({
        format: 'system-backup-destination-v1',
        identity: 'f'.repeat(32),
        uuid: 'fixture-uuid',
        mount: root,
        directory,
        keep: 2,
      }),
      { mode: 0o600 },
    );
    const fake = (target, uuid) => ({
      run: (name, args) => {
        assert.equal(name, 'findmnt');
        assert.equal(args.at(-1), directory);
        return { stdout: JSON.stringify({ filesystems: [{ target, uuid }] }) };
      },
    });
    assert.throws(() => remoteBackupTarget('vault', root, fake('/', '')), /mount-mismatch/);
    assert.throws(() => remoteBackupTarget('vault', root, fake(root, 'other')), /mount-mismatch/);
    assert.deepEqual(fs.readdirSync(directory), []);
    const target = remoteBackupTarget('vault', root, fake(root, 'fixture-uuid'));
    fs.renameSync(directory, directory + '-old');
    fs.mkdirSync(directory, { mode: 0o700 });
    return assert.rejects(
      withBackupTarget(target, () => assert.fail('unexpected catalog action')),
      /destination-changed/,
    );
  });

  test('receiver accepts only its fixed native rsync operation', () => {
    const valid = [
      '--server',
      '-lHogtpAXrce.iLsfxCIvu',
      '--stats',
      '-@-1',
      '--numeric-ids',
      '--fsync',
      '.',
      '.',
    ];
    assert.deepEqual(receiverRsyncArguments(valid, '/expected'), [
      ...valid.slice(0, 6),
      '--link-dest=/expected',
      '.',
      '.',
    ]);
    for (const bad of [
      [...valid, '/other'],
      ['--sender', ...valid.slice(1)],
      valid.map((x) => (x === '--fsync' ? '--delete' : x)),
      valid.map((x) => (x === valid[1] ? '-lHogDtpAXrce.iL' : x)),
    ])
      assert.throws(() => receiverRsyncArguments(bad));
  });
}
