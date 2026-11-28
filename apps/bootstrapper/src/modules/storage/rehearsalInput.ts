import fs from 'node:fs';
import path from 'node:path';
import { ConfigurationBackupArchive } from '../../common/runtime/configurationBackupArchive';
import { systemBetaBindingEntry } from '../project-lifecycle/canonicalWizardReceipt';
import { signature } from '../projects-routing/wizardAliases';
import { parseBackupPair, verifyBackupArchive } from './backupPair';
import { readRecordFile, sha256 } from './backupRecord';
import { inspectGeneration } from './manifest';
import { absolute, disjoint } from './validation';
import { requireValue } from './types';

export interface RehearsalInput {
  configuration: string;
  descriptor: string;
  seed: string;
  work: string;
  project?: string;
  commit?: string;
}

export function selectRehearsal(input: RehearsalInput) {
  for (const value of [input.configuration, input.descriptor, input.seed, input.work]) {
    requireValue(
      fs.realpathSync(absolute(value)) === value,
      'restore-rehearsal-path-not-canonical',
    );
  }
  for (const value of [input.configuration, input.descriptor, input.seed]) {
    requireValue(disjoint(input.work, value), 'restore-rehearsal-source-overlap');
  }
  for (let current = input.work; current !== '/'; current = path.dirname(current)) {
    const parent = fs.lstatSync(current);
    requireValue(
      parent.isDirectory() &&
        parent.uid === 0 &&
        ((parent.mode & 0o022) === 0 || (parent.mode & 0o1000) !== 0),
      'unsafe-restore-rehearsal-ancestor',
    );
  }
  const work = fs.lstatSync(input.work);
  requireValue(
    work.isDirectory() && work.uid === 0 && (work.mode & 0o777) === 0o700,
    'private-restore-work-directory-required',
  );
  requireValue(
    (input.project === undefined && input.commit === undefined) ||
      (typeof input.project === 'string' &&
        /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(input.project) &&
        input.project.length <= 255 &&
        typeof input.commit === 'string' &&
        /^[a-f0-9]{40}$/.test(input.commit)),
    'invalid-restore-project-commit',
  );
  const pair = parseBackupPair(JSON.parse(readRecordFile(input.descriptor, 16384).toString()));
  const archiveBytes = readRecordFile(input.configuration, 50 * 1024 ** 2);
  requireValue(
    sha256(archiveBytes) === pair.configuration.sha256,
    'configuration-backup-checksum-mismatch',
  );
  const archive = new ConfigurationBackupArchive(archiveBytes);
  const { files, systemBetaBinding } = verifyBackupArchive(archive, pair.operation, pair.seed);
  for (const file of files) {
    signature(archive.read(file.filename).toString('utf8'));
  }
  const { identity, record } = inspectGeneration(input.seed, pair.seed.generation);
  requireValue(
    identity.manifestSha256 === pair.seed.manifestSha256 &&
      identity.gitlabImageId === pair.seed.gitlabImageId &&
      identity.gitlabImage === pair.seed.gitlabImage &&
      identity.completedAt === pair.seed.completedAt,
    'completed-seed-manifest-mismatch',
  );
  const needed = record.entries.reduce((sum, entry) => sum + BigInt(entry.size ?? 0), 0n);
  const disk = fs.statfsSync(input.work, { bigint: true });
  requireValue(
    disk.bavail * disk.bsize >= needed + 2n * 1024n ** 3n,
    'restore-rehearsal-capacity-insufficient',
  );
  return { pair, archive, files, systemBetaBinding };
}

export function restoreRehearsalConfiguration(
  directory: string,
  selected: ReturnType<typeof selectRehearsal>,
) {
  const state = path.join(directory, 'configuration');
  fs.mkdirSync(state, { mode: 0o700 });
  fs.mkdirSync(path.join(state, '.projects.env'), { mode: 0o700 });
  for (const file of selected.files) {
    const name = path.join(state, file.filename);
    fs.writeFileSync(name, selected.archive.read(file.filename), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    requireValue(
      sha256(readRecordFile(name, 5_000_000)) === file.sha256,
      'restore-rehearsal-configuration-changed',
    );
  }

  const binding = selected.systemBetaBinding;

  if (binding) {
    const filename = path.join(state, systemBetaBindingEntry);
    fs.writeFileSync(filename, binding.content, {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    requireValue(
      sha256(readRecordFile(filename, Buffer.byteLength(binding.content))) === binding.sha256,
      'restore-rehearsal-configuration-changed',
    );
  }
}
