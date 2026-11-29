import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { imageId, record, revision } from '../release/sourceIdentity';
import { ControllerLeaseService } from '../host/controllerLease.service';
import { readPrivateInput } from '../host/privateInput';
import { bytesSha } from '../host/releaseSelection.service';
import {
  inventory as gitlabInventory,
  checkpointJsonMaxBytes,
} from '../gitlab-upgrade/checkpointFiles';
import { assertNoNestedSeedMount, durableDirectory, seedDirectory } from './manifest';
import { cube } from './configuration';
import { StorageError, requireValue } from './types';

const checkpointName = /^[A-Za-z0-9][A-Za-z0-9.-]{0,95}$/;
const digest = /^[a-f0-9]{64}$/;
const families = {
  gitlab: 'configuration/gitlab-upgrades',
  paired: 'recovery/controller-updates',
} as const;
type Family = keyof typeof families;
const lockPaths = [
  'configuration/.storage-operation-lock',
  'configuration/.gitlab-upgrade-lock',
  'configuration/.projects.env/.wizard.env.environments.lock',
  'host/letsencrypt/.system-bootstrapper-certificate-lock',
];
const pairedFiles = new Set([
  'operation.json',
  'main-before.env',
  'main-after.env',
  'baseline-before.json',
  'baseline-after.json',
  'verification.json',
  'rollback-verification.json',
  'accepted-public-release.json',
  '.release-images.json.before',
  '.release-images.json.after',
  '.release-images.env.before',
  '.release-images.env.after',
]);

interface CheckpointRecord {
  id: string;
  location: string;
  state: 'obsolete' | 'protected' | 'incomplete' | 'ambiguous';
  reason: string;
  phase?: string;
  completedAt?: string;
  identity?: string;
}

export interface CheckpointPlan {
  format: 'system-storage-checkpoints-v1';
  root: string;
  checkpoints: CheckpointRecord[];
  selected?: string;
  confirmSha256?: string;
}

type Lease = Pick<ControllerLeaseService, 'describe' | 'assertIdle' | 'release' | 'detach'>;
interface CatalogPorts {
  acquire(root: string): Lease;
}
const exists = (filename: string) => fs.lstatSync(filename, { throwIfNoEntry: false });
function json(filename: string, maximum?: number) {
  const bytes = readPrivateInput(filename, maximum, { owner: process.geteuid?.(), mode: 0o600 });
  return { value: record(JSON.parse(bytes.toString('utf8'))), sha256: bytesSha(bytes) };
}

function privateDirectory(directory: string, device: bigint): fs.BigIntStats {
  const stat = seedDirectory(directory, device);
  requireValue(
    stat.uid === BigInt(process.geteuid?.() ?? -1) && (stat.mode & 0o077n) === 0n,
    'private-checkpoint-directory-required',
  );
  return stat;
}

function knownFolders(base: string, device: bigint): string[] {
  if (!exists(base)) {
    return [];
  }

  seedDirectory(base, device);
  assertNoNestedSeedMount(base, false);
  return fs.readdirSync(base).sort();
}

function verifyGitlab(directory: string, name: string, operation: Record<string, unknown>) {
  requireValue(
    ['promoted', 'restored-checkpoint'].includes(String(operation.phase)) &&
      typeof operation.checkpointSha256 === 'string' &&
      digest.test(operation.checkpointSha256) &&
      fs
        .readdirSync(directory)
        .every((file) =>
          ['checkpoint.json', 'operation.json', 'gitlab', 'configuration'].includes(file),
        ),
    'gitlab-checkpoint-unverified',
  );
  const manifest = json(path.join(directory, 'checkpoint.json'), checkpointJsonMaxBytes);
  const { format, createdAt, sourceRevision, plan, entries } = manifest.value;
  const selected = record(plan);
  requireValue(
    manifest.sha256 === operation.checkpointSha256 &&
      format === 'system-gitlab-cold-checkpoint-v1' &&
      typeof createdAt === 'string' &&
      Number.isFinite(Date.parse(createdAt)) &&
      revision(sourceRevision) &&
      selected.format === 'system-gitlab-upgrade-plan-v1' &&
      selected.sourceRevision === sourceRevision &&
      imageId(selected.fromImageId) &&
      imageId(selected.toImageId) &&
      selected.fromImageId !== selected.toImageId &&
      (operation.phase !== 'promoted' ||
        (operation.sourceRevision === sourceRevision && typeof operation.toImage === 'string')) &&
      (selected.checkpointDir === '/state/gitlab-upgrades/' + name ||
        selected.checkpointDir === directory) &&
      Array.isArray(entries),
    'gitlab-checkpoint-unverified',
  );
  for (const payload of ['configuration', 'gitlab']) {
    seedDirectory(path.join(directory, payload));
  }
  requireValue(
    JSON.stringify(entries) === JSON.stringify(gitlabInventory(directory)),
    'gitlab-checkpoint-unverified',
  );
  return { completedAt: createdAt, identity: manifest.sha256 };
}

function verifyPaired(directory: string, operation: Record<string, unknown>, receipt: string) {
  const completed = operation.phase === 'completed';
  const completedAt = completed ? operation.completedAt : operation.rolledBackAt;
  requireValue(
    typeof operation.leaseOperation === 'string' &&
      /^[a-f0-9]{32}$/.test(operation.leaseOperation) &&
      typeof completedAt === 'string' &&
      Number.isFinite(Date.parse(completedAt)) &&
      operation.databaseRewound === false &&
      fs.readdirSync(directory).every((file) => pairedFiles.has(file)),
    'paired-checkpoint-unverified',
  );
  const before = readPrivateInput(path.join(directory, 'main-before.env'));
  const after = readPrivateInput(path.join(directory, 'main-after.env'));
  cube(before);
  cube(after);
  requireValue(
    bytesSha(before) === operation.configurationBeforeSha256 &&
      bytesSha(after) === operation.configurationAfterSha256,
    'paired-checkpoint-unverified',
  );
  const base = json(path.join(directory, 'baseline-before.json'));
  const verification = json(
    path.join(directory, completed ? 'verification.json' : 'rollback-verification.json'),
  );
  requireValue(
    base.value.schemaVersion === 1 &&
      record(base.value.configurationFiles)['configuration/.docker.env'] ===
        operation.configurationBeforeSha256 &&
      verification.value.passed === true &&
      verification.value.authenticatedFetchMatchesSavedBytes === true &&
      verification.value.cubeExact === true,
    'paired-checkpoint-unverified',
  );
  const retained: Record<string, string> = {};
  for (const file of fs.readdirSync(directory).sort()) {
    retained[file] = bytesSha(readPrivateInput(path.join(directory, file)));
  }
  const identity = bytesSha(
    Buffer.from(
      JSON.stringify({ receipt, retained, base: base.sha256, check: verification.sha256 }),
    ),
  );
  return { completedAt, identity };
}

function inspectCheckpoint(
  root: string,
  family: Family,
  name: string,
  device: bigint,
): CheckpointRecord {
  const directory = path.join(root, families[family], name);
  const row = { id: family + ':' + name, location: directory };

  if (/^\.retired-[A-Za-z0-9.-]+-[a-f0-9]{16}$/.test(name)) {
    return { ...row, state: 'incomplete', reason: 'checkpoint-retirement-unconfirmed' };
  }

  if (!checkpointName.test(name)) {
    return { ...row, state: 'ambiguous', reason: 'unrecognized-checkpoint-name' };
  }

  try {
    const guarded = privateDirectory(directory, device);
    assertNoNestedSeedMount(directory);
    const filename = path.join(directory, 'operation.json');

    if (!exists(filename)) {
      return { ...row, state: 'incomplete', reason: 'missing-checkpoint-operation' };
    }

    const { value, sha256 } = json(filename);
    const phase =
      typeof value.phase === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(value.phase)
        ? value.phase
        : undefined;
    const expected =
      family === 'gitlab'
        ? 'system-gitlab-upgrade-operation-v1'
        : 'system-public-controller-update-v1';
    const terminal =
      family === 'gitlab' ? ['promoted', 'restored-checkpoint'] : ['completed', 'rolled-back'];

    requireValue(value.format === expected && phase, 'checkpoint-operation-unverified');

    if (!terminal.includes(phase)) {
      return { ...row, phase, state: 'incomplete', reason: 'checkpoint-operation-not-settled' };
    }

    const verified =
      family === 'gitlab'
        ? verifyGitlab(directory, name, value)
        : verifyPaired(directory, value, sha256);
    const identity = bytesSha(
      Buffer.from(
        JSON.stringify({
          receipt: sha256,
          verified: verified.identity,
          inode: guarded.ino.toString(),
        }),
      ),
    );
    return {
      ...row,
      ...verified,
      identity,
      phase,
      state: 'obsolete',
      reason: 'verified-older-checkpoint',
    };
  } catch {
    return { ...row, state: 'ambiguous', reason: 'checkpoint-ownership-or-integrity-unverified' };
  }
}

function referencedCheckpoint(target: unknown, family: Family): string {
  requireValue(
    typeof target === 'string' && path.isAbsolute(target) && path.resolve(target) === target,
    'unverified-checkpoint-dependency',
  );
  const name = path.basename(target);
  const parent = path.dirname(target);
  const expected =
    family === 'gitlab'
      ? ['/' + families.gitlab, '/state/gitlab-upgrades']
      : ['/' + families.paired];
  requireValue(
    checkpointName.test(name) && expected.some((tail) => parent.endsWith(tail)),
    'unverified-checkpoint-dependency',
  );
  return family + ':' + name;
}

function dependencies(root: string, device: bigint) {
  const protectedIds = new Set<string>();
  let ambiguous = false;
  try {
    const pins = path.join(root, 'recovery/checkpoint-pins');

    if (exists(pins)) {
      requireValue(fs.realpathSync(pins) === pins, 'invalid-checkpoint-pins');
      for (const value of readPrivateInput(pins, 64 * 1024, {
        owner: process.geteuid?.(),
        mode: 0o600,
      })
        .toString('utf8')
        .split('\n')
        .filter(Boolean)) {
        const [family, name, ...extra] = value.split(':');
        requireValue(
          Object.hasOwn(families, family) && checkpointName.test(name) && !extra.length,
          'invalid-checkpoint-pins',
        );
        protectedIds.add(value);
      }
    }

    for (const [base, file, format] of [
      ['recovery/public-upgrades', 'plan.json', 'system-public-upgrade-plan-v1'],
      [
        'configuration/gitlab-prerequisites',
        'preparation.json',
        'system-public-gitlab-prerequisite-v1',
      ],
    ]) {
      const location = path.join(root, base);
      for (const name of knownFolders(location, device)) {
        requireValue(checkpointName.test(name), 'unverified-checkpoint-dependency');
        const folder = path.join(location, name);
        privateDirectory(folder, device);
        assertNoNestedSeedMount(folder);
        const filename = path.join(folder, file);

        requireValue(exists(filename), 'unverified-checkpoint-dependency');

        const { value } = json(filename);
        requireValue(value.format === format, 'unverified-checkpoint-dependency');

        if (file === 'preparation.json') {
          protectedIds.add(referencedCheckpoint(value.checkpointDir, 'gitlab'));
        } else {
          protectedIds.add(referencedCheckpoint(value.checkpoint, 'paired'));

          if (value.gitlabPrerequisite !== null && value.gitlabPrerequisite !== undefined) {
            protectedIds.add(
              referencedCheckpoint(record(value.gitlabPrerequisite).checkpoint, 'gitlab'),
            );
          }
        }
      }
    }
  } catch {
    // Unknown journals may contain recovery dependencies in either family.
    ambiguous = true;
  }
  return { protectedIds, ambiguous };
}

function inspectCatalog(
  root: string,
  selected?: string,
  ownLocks = new Set<string>(),
): CheckpointPlan {
  requireValue(
    path.isAbsolute(root) && path.resolve(root) === root && root !== '/',
    'invalid-checkpoint-installation',
  );
  const { dev, ino } = seedDirectory(root);
  const marker = path.join(root, '.system-bootstrapper-volume');
  requireValue(
    readPrivateInput(marker, 128, { owner: process.geteuid?.() }).toString('utf8') ===
      'system-bootstrapper-persistence-v1\n',
    'unrecognized-live-storage',
  );
  const active = lockPaths.some((name) => {
    const filename = path.join(root, name);
    return !ownLocks.has(filename) && !!exists(filename);
  });
  const { protectedIds, ambiguous } = dependencies(root, dev);
  const checkpoints: CheckpointRecord[] = [];

  for (const family of ['gitlab', 'paired'] as const) {
    const base = path.join(root, families[family]);
    const candidates = knownFolders(base, dev).map((name) =>
      inspectCheckpoint(root, family, name, dev),
    );
    const completed = candidates.filter((row) => row.state === 'obsolete');
    const newest = completed.reduce(
      (latest, row) => Math.max(latest, Date.parse(row.completedAt!)),
      0,
    );

    for (const row of completed) {
      const reason = active
        ? 'live-operation-active'
        : ambiguous
          ? 'dependency-inventory-unverified'
          : protectedIds.has(row.id)
            ? 'pinned-or-referenced'
            : row.phase === 'restored-checkpoint'
              ? 'restored-checkpoint-retained'
              : Date.parse(row.completedAt!) === newest
                ? 'latest-verified-recovery'
                : undefined;

      if (reason) {
        row.state = 'protected';
        row.reason = reason;
      }
    }

    checkpoints.push(...candidates);
  }

  const plan: CheckpointPlan = {
    format: 'system-storage-checkpoints-v1',
    root,
    checkpoints,
    selected,
  };

  if (
    selected &&
    checkpoints.some((entry) => entry.id === selected && entry.state === 'obsolete')
  ) {
    plan.confirmSha256 = bytesSha(
      Buffer.from(JSON.stringify({ plan, device: dev.toString(), inode: ino.toString() })),
    );
  }

  return plan;
}

export class CheckpointRetention {
  constructor(
    private readonly ports: CatalogPorts = {
      acquire(root) {
        const held = new ControllerLeaseService();
        held.acquire({ root });
        return held;
      },
    },
  ) {}

  plan(root: string, selected?: string): CheckpointPlan {
    return inspectCatalog(root, selected);
  }

  apply(root: string, selected: string, confirmation: string) {
    requireValue(
      digest.test(confirmation) && this.plan(root, selected).confirmSha256 === confirmation,
      'checkpoint-plan-changed-or-protected',
    );
    const lease = this.ports.acquire(root);
    let renamed = false;
    try {
      const selectedRoot = seedDirectory(root);
      const locks = lease.describe().held;
      locks.forEach((directory) => lease.assertIdle(directory));
      const current = inspectCatalog(root, selected, new Set(locks));
      requireValue(current.confirmSha256 === confirmation, 'checkpoint-plan-changed-or-protected');
      const candidate = current.checkpoints.find(
        (row) => row.id === selected && row.state === 'obsolete',
      );
      requireValue(candidate, 'checkpoint-plan-changed-or-protected');
      const parent = path.dirname(candidate.location);
      const retired = path.join(
        parent,
        '.retired-' +
          path.basename(candidate.location) +
          '-' +
          crypto.randomBytes(8).toString('hex'),
      );
      requireValue(!exists(retired), 'checkpoint-retirement-destination-changed');
      const currentRoot = seedDirectory(root, selectedRoot.dev);
      requireValue(currentRoot.ino === selectedRoot.ino, 'checkpoint-installation-changed');
      const original = privateDirectory(candidate.location, selectedRoot.dev);
      assertNoNestedSeedMount(candidate.location);
      try {
        fs.renameSync(candidate.location, retired);
      } catch (error) {
        let unchanged = false;
        try {
          const observed = privateDirectory(candidate.location, original.dev);
          unchanged = observed.ino === original.ino && !exists(retired);
        } catch {
          // An unconfirmed rename must retain ownership and the original error.
        }
        renamed = !unchanged;
        throw error;
      }
      renamed = true;
      durableDirectory(parent);
      assertNoNestedSeedMount(retired);
      requireValue(
        privateDirectory(retired, original.dev).ino === original.ino,
        'checkpoint-retirement-owner-changed',
      );
      fs.rmSync(retired, { recursive: true });
      durableDirectory(parent);
      renamed = false;
      return { status: 'removed', checkpoint: selected };
    } catch (error) {
      if (renamed) {
        throw new StorageError('checkpoint-retirement-unconfirmed', true, { cause: error });
      }

      throw error;
    } finally {
      if (renamed) {
        lease.detach();
      } else {
        lease.release();
      }
    }
  }
}
