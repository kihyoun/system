import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { StorageError, requireValue } from './types';
import { mountRows } from './validation';

export const payloadRoots = ['srv', 'ssl', 'letsencrypt'] as const;
export type SeedPayloadPaths = Record<(typeof payloadRoots)[number], string>;
const generationName = /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/;
const managedName = /^g-[a-f0-9]{32}-[A-Za-z0-9]{6}$/;
const sha256 = /^[a-f0-9]{64}$/;
const repositoryName = /^[a-f0-9]{32}$/;
const imageRef = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
export const restoreMarker = '.system-bootstrapper-restore-incomplete';
const certificateLock = '.system-bootstrapper-certificate-lock';
const noFollowRead = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

export interface SeedEntry {
  path: string;
  mode: number;
  uid: number;
  gid: number;
  type: 'link' | 'directory' | 'file';
  target?: string;
  size?: number;
  sha256?: string;
}
export interface SeedPublication {
  generation: string;
  repository: string;
  owner: 'standalone' | 'coordinated';
}
export interface SeedManifest {
  format: 'system-bootstrapper-seed-v2';
  completedAt: string;
  consistency: 'gitlab-stopped';
  gitlabImage: string;
  gitlabImageId: string;
  runnerImage: string;
  entries: SeedEntry[];
  // A top-level extension preserves the v2 inventory read by older recovery tools.
  publication?: SeedPublication & { mtimeNs: string[] };
}
export interface VerifiedSeedGeneration {
  generation: string;
  manifest: string;
  manifestSha256: string;
  completedAt: string;
  gitlabImage: string;
  gitlabImageId: string;
  runnerImage: string;
  root: string;
}
export type SeedGenerationStatus =
  | { status: 'verified'; generation: string; identity: VerifiedSeedGeneration }
  | { status: 'incomplete' | 'corrupt'; generation: string; reason: string };

function fileMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export function seedDirectory(directory: string, device?: bigint): fs.BigIntStats {
  const stat = fs.lstatSync(directory, { bigint: true });
  requireValue(
    stat.isDirectory() &&
      fs.realpathSync(directory) === path.resolve(directory) &&
      (device === undefined || stat.dev === device),
    'unsafe-seed-generation',
  );
  return stat;
}

export function assertNoNestedSeedMount(directory: string, includeDescendants = true): void {
  const selected = path.resolve(directory);
  requireValue(
    !mountRows(fs.readFileSync('/proc/self/mountinfo', 'utf8')).some(
      ({ target }) =>
        target === selected || (includeDescendants && target.startsWith(selected + '/')),
    ),
    'nested-seed-generation-mount',
  );
}

function stableFile(before: fs.BigIntStats, after: fs.BigIntStats): boolean {
  return (
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.ctimeNs === after.ctimeNs
  );
}

function seedPaths(root: string): SeedPayloadPaths {
  return {
    srv: path.join(root, 'srv'),
    ssl: path.join(root, 'ssl'),
    letsencrypt: path.join(root, 'letsencrypt'),
  };
}

function inventoryPayload(
  roots: SeedPayloadPaths,
  options: { device?: bigint; restored?: boolean } = {},
): { entries: SeedEntry[]; mtimeNs: string[] } {
  const entries: SeedEntry[] = [];
  const mtimeNs: string[] = [];
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  function visit(full: string, relative: string) {
    const stat = fs.lstatSync(full, { bigint: true });
    requireValue(
      options.device === undefined || options.device === stat.dev,
      'unsafe-seed-generation',
    );
    const base = {
      path: relative,
      mode: Number(stat.mode & 0o7777n),
      uid: Number(stat.uid),
      gid: Number(stat.gid),
    };

    if (stat.isSymbolicLink()) {
      entries.push({ ...base, type: 'link', target: fs.readlinkSync(full) });
    } else if (stat.isDirectory()) {
      entries.push({ ...base, type: 'directory' });
    } else if (stat.isFile()) {
      const size = Number(stat.size);
      requireValue(Number.isSafeInteger(size), 'seed-payload-invalid');
      const digest = crypto.createHash('sha256');
      const descriptor = fs.openSync(full, noFollowRead);
      try {
        requireValue(
          stableFile(stat, fs.fstatSync(descriptor, { bigint: true })),
          'seed-payload-changed',
        );
        let count;
        while ((count = fs.readSync(descriptor, buffer, 0, buffer.length, null))) {
          digest.update(buffer.subarray(0, count));
        }
        requireValue(
          stableFile(stat, fs.lstatSync(full, { bigint: true })),
          'seed-payload-changed',
        );
      } finally {
        fs.closeSync(descriptor);
      }
      entries.push({ ...base, type: 'file', size, sha256: digest.digest('hex') });
    } else {
      throw new StorageError('unsupported-seed-entry');
    }

    mtimeNs.push(stat.mtimeNs.toString());

    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full).sort()) {
        const entry = relative + '/' + name;

        if (
          options.restored &&
          (entry === 'srv/gitlab/data/' + restoreMarker ||
            entry === 'letsencrypt/' + certificateLock)
        ) {
          continue;
        }

        requireValue(entry !== 'srv/gitlab/data/' + restoreMarker, 'incomplete-seed-generation');
        visit(path.join(full, name), entry);
      }
    }
  }

  for (const name of payloadRoots) {
    seedDirectory(roots[name], options.device);
    visit(roots[name], name);
  }

  return { entries, mtimeNs };
}

export function inventory(root: string): SeedEntry[] {
  const { dev } = seedDirectory(root);
  return inventoryPayload(seedPaths(root), { device: dev }).entries;
}

export function durableDirectory(directory: string) {
  const descriptor = fs.openSync(
    directory,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function create(root: string, publication?: SeedPublication): SeedManifest {
  const { dev } = seedDirectory(root);
  const { entries, mtimeNs } = inventoryPayload(seedPaths(root), { device: dev });
  const manifest: SeedManifest = {
    format: 'system-bootstrapper-seed-v2',
    completedAt: new Date().toISOString(),
    consistency: 'gitlab-stopped',
    gitlabImage: process.env.GITLAB_IMAGE || '',
    gitlabImageId: process.env.GITLAB_IMAGE_ID || '',
    runnerImage: process.env.GITLAB_RUNNER_IMAGE || '',
    entries,
    ...(publication ? { publication: { ...publication, mtimeNs } } : {}),
  };
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest) + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  });
  manifest.entries
    .filter((entry) => entry.type === 'directory')
    .reverse()
    .forEach((entry) => durableDirectory(path.join(root, entry.path)));
  durableDirectory(root);
  return manifest;
}

function record(value: unknown): Record<string, unknown> {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), 'seed-payload-invalid');
  return value as Record<string, unknown>;
}

function counts(value: unknown, max: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function readEntry(value: unknown, directories: Set<string>, seen: Set<string>): void {
  const entry = record(value);
  const { path: relative, mode, uid, gid, type, target, size, sha256: digest } = entry;
  requireValue(
    typeof relative === 'string' &&
      !relative.includes('\0') &&
      relative.split('/').every((part) => part && part !== '.' && part !== '..') &&
      !seen.has(relative) &&
      counts(mode, 0o7777) &&
      counts(uid, 0xffffffff) &&
      counts(gid, 0xffffffff),
    'seed-payload-invalid',
  );
  const parent = path.posix.dirname(relative);
  const root = payloadRoots.some((name) => name === relative);
  requireValue(root ? type === 'directory' : directories.has(parent), 'seed-payload-invalid');
  requireValue(relative !== 'srv/gitlab/data/' + restoreMarker, 'incomplete-seed-generation');
  requireValue(
    (type === 'directory' && Object.keys(entry).length === 5) ||
      (type === 'file' &&
        counts(size, Number.MAX_SAFE_INTEGER) &&
        typeof digest === 'string' &&
        sha256.test(digest) &&
        Object.keys(entry).length === 7) ||
      (type === 'link' &&
        typeof target === 'string' &&
        target.length > 0 &&
        !target.includes('\0') &&
        Object.keys(entry).length === 6),
    'seed-payload-invalid',
  );
  seen.add(relative);

  if (type === 'directory') {
    directories.add(relative);
  }
}

function readManifest(root: string): { record: SeedManifest; digest: string } {
  let bytes: Buffer;
  let descriptor: number;
  const filename = path.join(root, 'manifest.json');
  try {
    descriptor = fs.openSync(filename, noFollowRead);
  } catch (error) {
    throw new StorageError(
      fileMissing(error) ? 'incomplete-seed-generation' : 'seed-payload-invalid',
      false,
      { cause: error },
    );
  }
  try {
    const before = fs.fstatSync(descriptor, { bigint: true });
    requireValue(
      before.isFile() && before.nlink === 1n && before.size <= 128n * 1024n * 1024n,
      'seed-payload-invalid',
    );
    bytes = Buffer.allocUnsafe(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(descriptor, bytes, offset, bytes.length - offset, null);
      requireValue(read > 0, 'seed-payload-invalid');
      offset += read;
    }
    requireValue(
      stableFile(before, fs.lstatSync(filename, { bigint: true })),
      'seed-payload-changed',
    );
  } finally {
    fs.closeSync(descriptor);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new StorageError('seed-payload-invalid', false, { cause: error });
  }

  const value = record(parsed);
  const { completedAt, gitlabImage, gitlabImageId, runnerImage } = value;
  requireValue(
    value.format === 'system-bootstrapper-seed-v2' &&
      value.consistency === 'gitlab-stopped' &&
      typeof completedAt === 'string' &&
      Number.isFinite(Date.parse(completedAt)) &&
      typeof gitlabImage === 'string' &&
      (!gitlabImage || imageRef.test(gitlabImage)) &&
      typeof gitlabImageId === 'string' &&
      (!gitlabImageId || /^sha256:[a-f0-9]{64}$/.test(gitlabImageId)) &&
      typeof runnerImage === 'string' &&
      (!runnerImage || imageRef.test(runnerImage)) &&
      Array.isArray(value.entries),
    'seed-payload-invalid',
  );
  const directories = new Set<string>();
  const seen = new Set<string>();
  value.entries.forEach((entry) => readEntry(entry, directories, seen));
  requireValue(
    payloadRoots.every((name) => directories.has(name)),
    'incomplete-seed-generation',
  );

  if (value.publication !== undefined) {
    const { generation, repository, owner, mtimeNs } = record(value.publication);
    requireValue(
      gitlabImage &&
        gitlabImageId &&
        typeof generation === 'string' &&
        managedName.test(generation) &&
        typeof repository === 'string' &&
        repositoryName.test(repository) &&
        (owner === 'standalone' || owner === 'coordinated') &&
        Array.isArray(mtimeNs) &&
        mtimeNs.length === value.entries.length &&
        mtimeNs.every((time) => typeof time === 'string' && /^-?\d{1,22}$/.test(time)),
      'seed-payload-invalid',
    );
  }

  return {
    record: value as unknown as SeedManifest,
    digest: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

function verifyInventory(
  expected: SeedManifest,
  actual: { entries: SeedEntry[]; mtimeNs: string[] },
): void {
  const fields = ['path', 'type', 'mode', 'uid', 'gid', 'target', 'size', 'sha256'] as const;
  requireValue(
    actual.entries.length === expected.entries.length &&
      actual.entries.every((entry, index) =>
        fields.every((field) => entry[field] === expected.entries[index][field]),
      ) &&
      expected.publication?.mtimeNs.every((time, index) => time === actual.mtimeNs[index]) !==
        false,
    'seed-payload-invalid',
  );
}

function verifySnapshot(expected: SeedManifest, root: string, device: bigint): void {
  try {
    verifyInventory(expected, inventoryPayload(seedPaths(root), { device }));
  } catch (error) {
    if (fileMissing(error)) {
      throw new StorageError('incomplete-seed-generation', false, { cause: error });
    }

    throw error;
  }
}

export function verifyRestoredPayload(expected: SeedManifest, roots: SeedPayloadPaths): void {
  verifyInventory(expected, inventoryPayload(roots, { restored: true }));
}

export function verify(root: string, verifyImage = true): SeedManifest {
  const { dev } = seedDirectory(root);
  assertNoNestedSeedMount(root);
  const { record } = readManifest(root);
  verifySnapshot(record, root, dev);

  if (verifyImage && record.gitlabImage && record.gitlabImage !== process.env.GITLAB_IMAGE) {
    throw new StorageError('seed-image-identity-mismatch');
  }

  return record;
}

export function stageGeneration(stage: string): string {
  const name = path.basename(stage);
  requireValue(
    name.startsWith('.harvest-') && generationName.test(name.slice(9)),
    'invalid-seed-generation',
  );
  return name.slice(9);
}

export function currentGenerationName(seed: string): string {
  const link = path.join(seed, 'current');
  const stat = fs.lstatSync(link, { throwIfNoEntry: false });
  requireValue(stat, 'incomplete-seed-generation');
  requireValue(stat.isSymbolicLink(), 'unsafe-seed-generation');
  const relative = fs.readlinkSync(link);
  const generation = relative.slice('snapshots/'.length);
  requireValue(
    relative.startsWith('snapshots/') && generationName.test(generation),
    'invalid-seed-generation',
  );
  return generation;
}

export function inspectGeneration(
  seed: string,
  generation = currentGenerationName(seed),
  payload = false,
) {
  requireValue(generationName.test(generation), 'invalid-seed-generation');
  const { dev } = seedDirectory(seed);
  const snapshots = path.join(seed, 'snapshots');
  const root = path.join(snapshots, generation);
  try {
    seedDirectory(snapshots, dev);
    seedDirectory(root, dev);
  } catch (error) {
    if (fileMissing(error)) {
      throw new StorageError('incomplete-seed-generation');
    }

    throw error;
  }
  assertNoNestedSeedMount(snapshots, false);
  assertNoNestedSeedMount(root);
  const { record, digest } = readManifest(root);
  requireValue(
    !record.publication || record.publication.generation === generation,
    'invalid-seed-generation',
  );

  if (payload) {
    verifySnapshot(record, root, dev);
  }

  const identity: VerifiedSeedGeneration = {
    generation,
    manifest: 'snapshots/' + generation + '/manifest.json',
    manifestSha256: digest,
    completedAt: record.completedAt,
    gitlabImage: record.gitlabImage,
    gitlabImageId: record.gitlabImageId,
    runnerImage: record.runnerImage,
    root: path.resolve(root),
  };
  return { identity, record };
}

export function seedGenerationIdentity(seed: string, generation?: string): VerifiedSeedGeneration {
  return inspectGeneration(seed, generation).identity;
}

export function verifiedGeneration(seed: string, generation?: string): VerifiedSeedGeneration {
  return inspectGeneration(seed, generation, true).identity;
}

export function listSeedGenerations(seed: string): SeedGenerationStatus[] {
  const { dev } = seedDirectory(seed);
  const snapshots = path.join(seed, 'snapshots');

  const names = new Set<string>();
  const staged = fs
    .readdirSync(seed)
    .filter((name) => name.startsWith('.harvest-') && generationName.test(name.slice(9)));

  if (fs.lstatSync(snapshots, { throwIfNoEntry: false })) {
    seedDirectory(snapshots, dev);
    assertNoNestedSeedMount(snapshots, false);
    fs.readdirSync(snapshots)
      .filter((name) => generationName.test(name))
      .forEach((name) => names.add(name));
  }

  if (fs.lstatSync(path.join(seed, 'current'), { throwIfNoEntry: false })) {
    names.add(currentGenerationName(seed));
  }

  const results = [...names].map((generation): SeedGenerationStatus => {
    try {
      return { status: 'verified', generation, identity: verifiedGeneration(seed, generation) };
    } catch (error) {
      const incomplete =
        fileMissing(error) ||
        (error instanceof StorageError && error.code === 'incomplete-seed-generation');
      return incomplete
        ? { status: 'incomplete', generation, reason: 'incomplete-seed-generation' }
        : { status: 'corrupt', generation, reason: 'seed-payload-invalid' };
    }
  });
  for (const name of staged) {
    const generation = name.slice(9);

    if (!names.has(generation)) {
      results.push({ status: 'incomplete', generation, reason: 'incomplete-seed-generation' });
    }
  }
  return results.sort((a, b) => a.generation.localeCompare(b.generation));
}

export function publish(seed: string, stage: string): VerifiedSeedGeneration {
  const { dev } = seedDirectory(seed);
  requireValue(path.dirname(stage) === seed, 'unsafe-seed-generation');
  seedDirectory(stage, dev);
  const generation = stageGeneration(stage);
  const manifest = verify(stage);
  requireValue(
    !manifest.publication || manifest.publication.generation === generation,
    'invalid-seed-generation',
  );
  const snapshots = path.join(seed, 'snapshots');
  const target = path.join(snapshots, generation);
  const current = path.join(seed, 'current');
  const next = path.join(seed, '.current-' + generation);

  if (fs.lstatSync(current, { throwIfNoEntry: false })) {
    currentGenerationName(seed);
  }

  if (!fs.lstatSync(snapshots, { throwIfNoEntry: false })) {
    fs.mkdirSync(snapshots, { mode: 0o700 });
  }

  seedDirectory(snapshots, dev);
  assertNoNestedSeedMount(snapshots);
  requireValue(!fs.lstatSync(target, { throwIfNoEntry: false }), 'seed-generation-already-exists');

  fs.symlinkSync('snapshots/' + generation, next);
  let moved = false;
  try {
    fs.renameSync(stage, target);
    moved = true;
    durableDirectory(snapshots);
    const identity = seedGenerationIdentity(seed, generation);
    fs.renameSync(next, current);
    durableDirectory(seed);
    return identity;
  } catch (error) {
    if (moved) {
      throw new StorageError('seed-publication-unconfirmed', true, { cause: error });
    }

    fs.unlinkSync(next);
    throw error;
  }
}

export function current(seed: string, verifyImage = true): string {
  const { identity, record } = inspectGeneration(seed, undefined, true);

  if (verifyImage && record.gitlabImage && record.gitlabImage !== process.env.GITLAB_IMAGE) {
    throw new StorageError('seed-image-identity-mismatch');
  }

  return identity.root;
}
export function markRestore(srv: string, io = fs) {
  return writeRestoreMarker(path.join(srv, 'gitlab/data'), io);
}

export function writeRestoreMarker(directory: string, io = fs, exclusive = false) {
  const marker = path.join(directory, restoreMarker);
  const descriptor = io.openSync(
    marker,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_NOFOLLOW |
      fs.constants.O_NONBLOCK |
      (exclusive ? fs.constants.O_EXCL : 0),
    0o600,
  );
  let owner;
  try {
    const stat = io.fstatSync(descriptor);
    requireValue(stat.isFile() && stat.nlink === 1, 'unsafe-restore-marker');
    io.ftruncateSync(descriptor, 0);
    io.writeFileSync(descriptor, 'system-bootstrapper-restore-incomplete\n');
    io.fsyncSync(descriptor);
    owner = io.fstatSync(descriptor, { bigint: true });
  } finally {
    io.closeSync(descriptor);
  }
  const parent = io.openSync(directory, 'r');
  try {
    io.fsyncSync(parent);
  } finally {
    io.closeSync(parent);
  }
  return owner;
}

export function syncRestoredDirectories(expected: SeedManifest, roots: SeedPayloadPaths, io = fs) {
  // rsync --fsync persists file bytes; persist destination directory entries,
  // including symlinks and removals, before clearing the restore barrier.
  for (const entry of expected.entries.filter((entry) => entry.type === 'directory').reverse()) {
    const [root, ...relative] = entry.path.split('/');

    if (
      !Object.hasOwn(roots, root) ||
      relative.some((part) => part === '..' || part === '.' || !part)
    ) {
      throw new Error('Invalid restore directory');
    }

    const descriptor = io.openSync(
      path.join(roots[root as keyof SeedPayloadPaths], ...relative),
      fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
    );
    try {
      io.fsyncSync(descriptor);
    } finally {
      io.closeSync(descriptor);
    }
  }
}

export function finishRestore(
  source: string,
  srv: string,
  ssl: string,
  certbot: string,
  io = fs,
  verified?: SeedManifest,
) {
  const expected: SeedManifest =
    verified ?? JSON.parse(io.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  syncRestoredDirectories(expected, { srv, ssl, letsencrypt: certbot }, io);
  const directory = path.join(srv, 'gitlab/data');
  io.unlinkSync(path.join(directory, restoreMarker));
  const descriptor = io.openSync(directory, 'r');
  try {
    io.fsyncSync(descriptor);
  } finally {
    io.closeSync(descriptor);
  }
}
