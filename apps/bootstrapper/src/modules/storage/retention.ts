import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  assertNoNestedSeedMount,
  durableDirectory,
  inspectGeneration,
  payloadRoots,
  seedDirectory,
  seedGenerationIdentity,
  verifiedGeneration,
  type VerifiedSeedGeneration,
} from './manifest';
import { StorageError, preserveStorageFailure, requireValue } from './types';

const repositoryFile = '.system-bootstrapper-seed-repository';
const protectedFile = 'keep-generations';
const repositoryPattern = /^[a-f0-9]{32}\n$/;
const privateRead = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

type SeedIdentity = Pick<VerifiedSeedGeneration, 'generation' | 'manifestSha256'>;
export interface ManagedSeedPair {
  manifestSha256: string;
  expire(): void;
}
export interface SeedRetentionProtections {
  paired?: ReadonlyMap<string, ManagedSeedPair>;
  protectedGenerations?: ReadonlySet<string>;
}

/** Guard the selected medium against concurrent native copy, restore and retirement. */
export function holdSeedMedium(seed: string): () => void {
  const { dev } = seedDirectory(seed);
  const lock = path.join(seed, '.operation-lock');
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    throw new StorageError('seed-operation-busy', false, { cause: error });
  }
  const owner = seedDirectory(lock, dev);
  return () => {
    const observed = seedDirectory(lock, dev);
    requireValue(
      observed.ino === owner.ino && observed.ctimeNs === owner.ctimeNs,
      'seed-medium-lease-ownership-changed',
    );
    fs.rmdirSync(lock);
  };
}

export function seedRetention(raw?: string): number | undefined {
  if (!raw || raw === 'all') {
    return;
  }

  const keep = Number(raw);
  requireValue(/^[1-9][0-9]*$/.test(raw) && Number.isSafeInteger(keep), 'invalid-seed-retention');
  return keep;
}

function readControlFile(seed: string, file: string): string | undefined {
  const filename = path.join(seed, file);

  if (!fs.lstatSync(filename, { throwIfNoEntry: false })) {
    return;
  }

  const descriptor = fs.openSync(filename, privateRead);
  try {
    const before = fs.fstatSync(descriptor, { bigint: true });
    requireValue(
      before.isFile() &&
        before.nlink === 1n &&
        before.size <= 64n * 1024n &&
        before.dev === seedDirectory(seed).dev &&
        (before.mode & 0o022n) === 0n,
      'unsafe-seed-retention-control',
    );
    const bytes = Buffer.allocUnsafe(Number(before.size) + 1);
    const size = fs.readSync(descriptor, bytes);
    const after = fs.lstatSync(filename, { bigint: true });
    requireValue(
      before.ino === after.ino &&
        before.dev === after.dev &&
        before.ctimeNs === after.ctimeNs &&
        size === Number(before.size),
      'unsafe-seed-retention-control',
    );
    return bytes.subarray(0, size).toString('utf8');
  } finally {
    fs.closeSync(descriptor);
  }
}

function repositoryId(seed: string): string | undefined {
  const saved = readControlFile(seed, repositoryFile);

  if (saved === undefined) {
    return;
  }

  requireValue(repositoryPattern.test(saved), 'invalid-seed-repository');
  return saved.trim();
}

/** Called under the live-state and existing per-medium locks by native Harvest. */
export function ensureSeedRepository(seed: string): string {
  const saved = repositoryId(seed);

  if (saved) {
    return saved;
  }

  const id = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(seed, repositoryFile), id + '\n', {
    mode: 0o600,
    flag: 'wx',
    flush: true,
  });
  durableDirectory(seed);
  return id;
}

export function reusableSeed(seed: string, repository: string): string | undefined {
  try {
    const { identity, record } = inspectGeneration(seed);

    if (record.publication?.repository === repository) {
      return verifiedGeneration(seed, identity.generation).root;
    }
  } catch {
    // The existing generation remains untouched. A fresh transfer can replace current.
  }
}

function mediumPins(seed: string): Set<string> {
  const data = readControlFile(seed, protectedFile) ?? '';
  const pins = data.split('\n').filter(Boolean);
  requireValue(
    pins.every((name) => /^[A-Za-z0-9][A-Za-z0-9.-]{0,127}$/.test(name)),
    'invalid-seed-retention-pins',
  );
  return new Set(pins);
}

function candidate(seed: string, generation: string, repository: string) {
  try {
    const selected = inspectGeneration(seed, generation);

    if (selected.record.publication?.repository === repository) {
      return selected;
    }
  } catch {
    // Corrupt, incomplete and foreign generations have no deletion authority.
  }
}

function managedPayload(root: string): boolean {
  const expected = new Set<string>([...payloadRoots, 'manifest.json']);
  const children = fs.readdirSync(root);
  return children.length === expected.size && children.every((name) => expected.has(name));
}

function assertReplacement(seed: string, expected: SeedIdentity) {
  const current = seedGenerationIdentity(seed);
  requireValue(
    current.generation === expected.generation &&
      current.manifestSha256 === expected.manifestSha256,
    'seed-retention-replacement-changed',
  );
}

function pruneGeneration(
  seed: string,
  replacement: SeedIdentity,
  old: SeedIdentity,
  directory: string,
  protections: SeedRetentionProtections,
  pair?: ManagedSeedPair,
): boolean {
  let verified;
  try {
    verified = verifiedGeneration(seed, old.generation);
  } catch {
    return false;
  }

  const original = seedDirectory(verified.root, seedDirectory(seed).dev);

  if (
    verified.manifestSha256 !== old.manifestSha256 ||
    !managedPayload(verified.root) ||
    protections.protectedGenerations?.has(old.generation) ||
    mediumPins(seed).has(old.generation)
  ) {
    return false;
  }

  assertReplacement(seed, replacement);
  const retired = path.join(
    directory,
    '.retired-' + old.generation + '-' + crypto.randomBytes(8).toString('hex'),
  );
  assertNoNestedSeedMount(verified.root);
  requireValue(
    !fs.lstatSync(retired, { throwIfNoEntry: false }),
    'seed-retention-destination-changed',
  );
  pair?.expire();
  const observed = seedDirectory(verified.root, original.dev);
  requireValue(
    observed.ino === original.ino &&
      observed.ctimeNs === original.ctimeNs &&
      seedGenerationIdentity(seed, old.generation).manifestSha256 === old.manifestSha256,
    'seed-retention-candidate-changed',
  );
  fs.renameSync(verified.root, retired);
  durableDirectory(directory);
  assertNoNestedSeedMount(retired);
  fs.rmSync(retired, { recursive: true });
  durableDirectory(directory);
  return true;
}

/** The native helper owns the live-state lease for the entire replacement and sweep. */
export function applySeedRetention(
  seed: string,
  replacement: SeedIdentity,
  keep: number | undefined,
  protections: SeedRetentionProtections = {},
): string[] {
  if (keep === undefined) {
    return [];
  }

  requireValue(Number.isSafeInteger(keep) && keep > 0, 'invalid-seed-retention');
  const { dev } = seedDirectory(seed);
  const releaseMedium = holdSeedMedium(seed);

  const removed: string[] = [];
  let failure: unknown;
  try {
    assertReplacement(seed, replacement);
    const current = inspectGeneration(seed, undefined, true);
    const repository = repositoryId(seed);
    requireValue(
      repository &&
        current.record.publication?.repository === repository &&
        current.identity.manifestSha256 === replacement.manifestSha256,
      'seed-retention-replacement-unverified',
    );
    const snapshots = path.join(seed, 'snapshots');
    seedDirectory(snapshots, dev);
    assertNoNestedSeedMount(snapshots);
    const pins = mediumPins(seed);
    const names = fs
      .readdirSync(snapshots)
      .filter(
        (name) =>
          name.startsWith('g-') &&
          name !== current.identity.generation &&
          !pins.has(name) &&
          !protections.protectedGenerations?.has(name),
      );
    const selected = names
      .map((name) => candidate(seed, name, repository))
      .filter((row) => row !== undefined);
    const eligible = selected
      .flatMap(({ identity, record }) => {
        const pair =
          record.publication?.owner === 'coordinated'
            ? protections.paired?.get(identity.generation)
            : undefined;

        if (
          Date.parse(identity.completedAt) >= Date.parse(current.identity.completedAt) ||
          !managedPayload(identity.root) ||
          (record.publication?.owner === 'coordinated' &&
            pair?.manifestSha256 !== identity.manifestSha256)
        ) {
          return [];
        }

        return [{ identity, pair }];
      })
      .sort(
        (a, b) =>
          Date.parse(b.identity.completedAt) - Date.parse(a.identity.completedAt) ||
          a.identity.generation.localeCompare(b.identity.generation),
      );

    // Count only verified kept history toward the limit. Missing, unbound and
    // protected history cannot cause a valid recovery point to be discarded.
    let kept = 1;
    for (const { identity, pair } of eligible) {
      if (kept < keep) {
        try {
          if (
            verifiedGeneration(seed, identity.generation).manifestSha256 === identity.manifestSha256
          ) {
            kept++;
          }
        } catch {
          // A corrupt retained candidate cannot be counted as a verified generation.
        }
      } else if (pruneGeneration(seed, replacement, identity, snapshots, protections, pair)) {
        removed.push(identity.generation);
      }
    }
  } catch (error) {
    failure = error;
  }

  try {
    releaseMedium();
  } catch (error) {
    failure = preserveStorageFailure(
      failure,
      new StorageError('seed-retention-cleanup-failed', true, { cause: error }),
      true,
    );
  }

  if (failure !== undefined) {
    throw failure;
  }

  return removed;
}
