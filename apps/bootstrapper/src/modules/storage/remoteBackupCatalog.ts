import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseBackupPair, verifyBackupSeed, verifyBackupZip, type BackupPair } from './backupPair';
import { readRecordFile, sha256 } from './backupRecord';
import { durableDirectory, inspectGeneration } from './manifest';
import { mountRows } from './validation';
import { requireValue } from './types';
import {
  privateBackupDirectory,
  withBackupTarget,
  type RemoteBackupTarget,
} from './remoteBackupTarget';

const recordName = 'pair.json';
const archiveName = 'bootstrapper.zip';
const operationPattern = /^[a-f0-9]{32}$/;
const nonce = () => randomBytes(16).toString('hex');

function exactFiles(root: string, expected: string[]) {
  requireValue(
    isDeepStrictEqual(fs.readdirSync(root).sort(), [...expected].sort()),
    'unexpected-backup-catalog-contents',
  );
}

function ownedDirectory(root: string) {
  const stat = fs.lstatSync(root, { bigint: true });
  requireValue(
    stat.isDirectory() &&
      stat.uid === BigInt(process.getuid!()) &&
      (stat.mode & 0o077n) === 0n &&
      fs.realpathSync(root) === root,
    'unsafe-backup-catalog-entry',
  );
  return stat;
}

function readPair(root: string): BackupPair {
  ownedDirectory(root);
  return parseBackupPair(JSON.parse(readRecordFile(path.join(root, recordName), 16384).toString()));
}

function verifyArchive(root: string, pair: BackupPair) {
  const bytes = readRecordFile(path.join(root, archiveName), 50 * 1024 ** 2);
  requireValue(
    sha256(bytes) === pair.configuration.sha256,
    'remote-configuration-checksum-mismatch',
  );
  verifyBackupZip(bytes, pair.operation, pair.seed);
}

function ownedPair(root: string, identity: string): BackupPair {
  const pair = readPair(root);
  requireValue(
    readRecordFile(path.join(root, 'owner'), 256).toString() ===
      identity + '/' + pair.operation + '\n',
    'remote-backup-owner-mismatch',
  );

  if (path.basename(path.dirname(root)) === 'pairs') {
    requireValue(path.basename(root) === pair.operation, 'remote-backup-owner-mismatch');
  }

  return pair;
}

function verifyPair(root: string, identity: string): BackupPair {
  const pair = ownedPair(root, identity);
  exactFiles(root, [recordName, archiveName, 'owner', 'seed']);
  const seed = path.join(root, 'seed');
  exactFiles(seed, ['current', 'snapshots']);
  exactFiles(path.join(seed, 'snapshots'), [pair.seed.generation]);
  requireValue(
    fs.readlinkSync(path.join(seed, 'current')) === 'snapshots/' + pair.seed.generation,
    'remote-backup-current-mismatch',
  );
  requireValue(
    !mountRows(fs.readFileSync('/proc/self/mountinfo', 'utf8')).some(
      (row) => row.target === root || row.target.startsWith(root + '/'),
    ),
    'nested-backup-catalog-mount',
  );
  const snapshot = verifyBackupSeed(seed, pair.seed);
  exactFiles(snapshot, ['manifest.json', 'srv', 'ssl', 'letsencrypt']);
  verifyArchive(root, pair);
  return pair;
}

function currentPair(target: RemoteBackupTarget): string | undefined {
  const filename = path.join(target.directory, 'current');

  if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
    return;
  }

  const link = /^pairs\/([a-f0-9]{32})$/.exec(fs.readlinkSync(filename));
  requireValue(link, 'invalid-remote-current-pair');
  return path.join(target.directory, 'pairs', link[1]);
}

function previousVerified(target: RemoteBackupTarget, root: string): BackupPair | undefined {
  // A registered pair can be damaged. A foreign current pointer cannot authorize replacement.
  ownedPair(root, target.identity);
  try {
    return verifyPair(root, target.identity);
  } catch {
    return undefined;
  }
}

function comparePairs(a: BackupPair, b: BackupPair) {
  return (
    Date.parse(b.completedAt) - Date.parse(a.completedAt) || a.operation.localeCompare(b.operation)
  );
}

function updateCatalog(target: RemoteBackupTarget, replacement: BackupPair) {
  const published = path.join(target.directory, 'pairs');
  const previous = currentPair(target);

  if (previous && previous !== path.join(published, replacement.operation)) {
    const current = previousVerified(target, previous);

    if (current && comparePairs(current, replacement) <= 0) {
      // An explicitly exported older backup cannot move the current recovery point backwards.
      return;
    }
  }

  const next = path.join(target.directory, '.current-' + nonce());
  fs.symlinkSync('pairs/' + replacement.operation, next);
  fs.renameSync(next, path.join(target.directory, 'current'));
  durableDirectory(target.directory);

  if (target.keep === undefined) {
    return;
  }

  const candidates: { pair: BackupPair; original: fs.BigIntStats }[] = [];
  for (const name of fs.readdirSync(published).filter((item) => operationPattern.test(item))) {
    try {
      const source = path.join(published, name);
      const original = ownedDirectory(source);
      const pair = verifyPair(source, target.identity);
      candidates.push({ pair, original });
    } catch {
      // Unrecognized or incomplete records are never retirement authority.
    }
  }
  const retained = new Set([replacement.operation, ...target.protected]);
  // A receiver killed mid-transfer can leave a native worker reading its basis.
  // Keep its basis until that private reservation is reconciled.
  for (const token of fs
    .readdirSync(path.join(target.directory, 'incoming'))
    .filter((name) => operationPattern.test(name))) {
    const busy = path.join(target.directory, 'incoming', token, '.receiving');

    if (fs.lstatSync(busy, { throwIfNoEntry: false })) {
      const basis = readRecordFile(busy, 128).toString().trim();
      requireValue(!basis || operationPattern.test(basis), 'invalid-backup-transfer-reservation');

      if (basis) {
        retained.add(basis);
      }
    }
  }
  for (const { pair } of candidates
    .sort((a, b) => comparePairs(a.pair, b.pair))
    .slice(0, target.keep)) {
    retained.add(pair.operation);
  }
  for (const { pair, original } of candidates) {
    if (retained.has(pair.operation)) {
      continue;
    }

    const source = path.join(published, pair.operation);
    const retiring = path.join(
      target.directory,
      'incoming',
      '.retiring-' + pair.operation + '-' + nonce(),
    );
    const before = ownedDirectory(source);
    requireValue(
      before.ino === original.ino && before.dev === original.dev,
      'remote-backup-changed',
    );
    fs.renameSync(source, retiring);
    durableDirectory(published);
    durableDirectory(path.dirname(retiring));
    fs.rmSync(retiring, { recursive: true });
    durableDirectory(path.dirname(retiring));
  }
}

export type BackupReceiver = (directory: string, basis?: string) => Promise<void>;

export class RemoteBackupCatalog {
  constructor(private readonly target: RemoteBackupTarget) {}

  async prepare(pair: BackupPair, archive: Buffer) {
    pair = parseBackupPair(pair);
    requireValue(
      sha256(archive) === pair.configuration.sha256,
      'remote-configuration-checksum-mismatch',
    );
    verifyBackupZip(archive, pair.operation, pair.seed);
    return withBackupTarget(this.target, async () => {
      const published = path.join(this.target.directory, 'pairs', pair.operation);

      if (fs.lstatSync(published, { throwIfNoEntry: false })) {
        requireValue(
          isDeepStrictEqual(verifyPair(published, this.target.identity), pair),
          'remote-backup-conflict',
        );
        updateCatalog(this.target, pair);
        return {
          verified: true,
          operation: pair.operation,
          manifestSha256: pair.seed.manifestSha256,
          configurationSha256: pair.configuration.sha256,
        };
      }

      const token = nonce(),
        stage = path.join(this.target.directory, 'incoming', token);
      fs.mkdirSync(stage, { mode: 0o700 });
      const fresh = { mode: 0o600, flag: 'wx', flush: true };
      fs.writeFileSync(path.join(stage, recordName), JSON.stringify(pair) + '\n', fresh);
      fs.writeFileSync(path.join(stage, archiveName), archive, fresh);
      fs.writeFileSync(
        path.join(stage, 'owner'),
        this.target.identity + '/' + pair.operation + '\n',
        fresh,
      );
      const seed = privateBackupDirectory(stage, 'seed');
      const snapshots = privateBackupDirectory(seed, 'snapshots');
      privateBackupDirectory(snapshots, pair.seed.generation);
      fs.symlinkSync('snapshots/' + pair.seed.generation, path.join(seed, 'current'));
      durableDirectory(seed);
      durableDirectory(stage);
      durableDirectory(path.dirname(stage));
      return { verified: false, token };
    });
  }

  async verify(operation: string) {
    requireValue(operationPattern.test(operation), 'invalid-backup-operation');
    return withBackupTarget(this.target, async () => {
      const pair = verifyPair(
        path.join(this.target.directory, 'pairs', operation),
        this.target.identity,
      );
      requireValue(pair.operation === operation, 'remote-backup-owner-mismatch');
      return {
        verified: true,
        operation,
        manifestSha256: pair.seed.manifestSha256,
        configurationSha256: pair.configuration.sha256,
      };
    });
  }

  async receive(token: string, copy: BackupReceiver) {
    requireValue(operationPattern.test(token), 'invalid-backup-transfer-id');
    return withBackupTarget(this.target, async () => {
      const stage = path.join(this.target.directory, 'incoming', token);
      const pair = readPair(stage);
      verifyArchive(stage, pair);
      const destination = path.join(stage, 'seed', 'snapshots', pair.seed.generation);
      ownedDirectory(destination);
      exactFiles(destination, []);
      // Consume once. A retry gets an empty staging tree, so rsync can never change a previously linked inode in place.
      const previous = currentPair(this.target);
      const verified = previous && previousVerified(this.target, previous);
      fs.writeFileSync(
        path.join(stage, '.receiving'),
        (verified ? verified.operation : '') + '\n',
        { mode: 0o600, flag: 'wx', flush: true },
      );
      durableDirectory(stage);
      const basis =
        previous && verified
          ? path.join(previous, 'seed', 'snapshots', verified.seed.generation)
          : undefined;
      await copy(destination, basis);
      fs.unlinkSync(path.join(stage, '.receiving'));
      requireValue(
        isDeepStrictEqual(verifyPair(stage, this.target.identity), pair),
        'remote-backup-changed',
      );
      const { record } = inspectGeneration(path.join(stage, 'seed'), pair.seed.generation);
      for (const entry of record.entries.filter((entry) => entry.type === 'directory').reverse()) {
        durableDirectory(path.join(destination, entry.path));
      }
      durableDirectory(destination);
      durableDirectory(path.dirname(destination));
      durableDirectory(stage);
      const published = path.join(this.target.directory, 'pairs', pair.operation);

      if (fs.lstatSync(published, { throwIfNoEntry: false })) {
        requireValue(
          isDeepStrictEqual(verifyPair(published, this.target.identity), pair),
          'remote-backup-conflict',
        );
        fs.rmSync(stage, { recursive: true });
      } else {
        fs.renameSync(stage, published);
      }

      durableDirectory(path.dirname(stage));
      durableDirectory(path.dirname(published));
      requireValue(
        isDeepStrictEqual(verifyPair(published, this.target.identity), pair),
        'remote-backup-readback-failed',
      );
      updateCatalog(this.target, pair);
    });
  }
}
