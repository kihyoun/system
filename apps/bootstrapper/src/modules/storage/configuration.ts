import { environmentAssignments } from '../../common/runtime/environmentAssignments';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ProcessRunner, nativeProcess } from '../../common/runtime/process';
import {
  canonicalWizardEntry,
  systemBetaBindingEntry,
} from '../project-lifecycle/canonicalWizardReceipt';
import { managed } from '../projects-routing/managedProject';
import { readRecordFile, sha256 } from './backupRecord';
import {
  readSystemBetaBackupBinding,
  verifySystemBetaBackupBinding,
  type SystemBetaBackupBinding,
} from './systemBetaBackupBinding';
import { StorageError, StorageSpec, requireValue } from './types';
import { durableDirectory } from './manifest';

const fields = [
  'PERSISTENCE_MODE',
  'PERSISTENT_MOUNT',
  'PERSISTENT_DIR',
  'PERSISTENT_UUID',
  'SEED_DIR',
  'SEED_MOUNT',
  'SEED_UUID',
  'SEED_RETENTION',
  'GITLAB_IMAGE',
  'SYSTEM_WIZARD_CANONICAL_CONTROLLER',
] as const;
export function cube(raw: Buffer): void {
  requireValue(
    raw[807] === 36 &&
      crypto.createHash('md5').update(raw.subarray(0, 1184)).digest('hex') ===
        'bd4a8426355824593a5e21ad759830c1',
    'configuration-cube-mismatch',
  );
}
/** Select declarative configuration values without executing operator input. */
export function readAssignments(
  filename: string,
  names: readonly string[],
  inherited: NodeJS.ProcessEnv,
  _runner: ProcessRunner = nativeProcess,
): Record<string, string> {
  requireValue(
    names.every((name) => /^[A-Z][A-Z0-9_]*$/.test(name)),
    'invalid-configuration-selector',
  );
  const values = { ...inherited, ...environmentAssignments(fs.readFileSync(filename, 'utf8')) };
  return Object.fromEntries(names.map((key) => [key, values[key] || '']));
}
export function configuration(
  environment: NodeJS.ProcessEnv = process.env,
  host = false,
  runner: ProcessRunner = nativeProcess,
): StorageSpec {
  const filename = host
    ? '/host' + (environment.PERSISTENCE_ENV_FILE || '/etc/system-bootstrapper/persistence.env')
    : path.join(environment.SYSTEM_CONFIG_DIR || '/state', '.docker.env');
  const spec: StorageSpec = fs.existsSync(filename)
    ? readAssignments(filename, fields, environment, runner)
    : Object.fromEntries(fields.map((key) => [key, environment[key] || '']));
  requireValue(!host || fs.existsSync(filename), 'storage-selector-unavailable');
  for (const key of fields.filter((key) => key !== 'GITLAB_IMAGE')) {
    if (!host && (key === 'SEED_RETENTION' ? environment[key] : Object.hasOwn(environment, key))) {
      spec[key] = environment[key];
    }
  }
  spec.PERSISTENCE_MODE ||= spec.PERSISTENT_MOUNT ? 'volume' : 'local';

  if (spec.PERSISTENCE_MODE === 'local') {
    spec.PERSISTENT_MOUNT ||= '/';
    spec.PERSISTENT_DIR ||= '/var/lib/system-bootstrapper/platform';
  }

  return spec;
}
export function imageFromConfiguration(
  raw: Buffer,
  fallback = '',
  _runner: ProcessRunner = nativeProcess,
): string {
  cube(raw);
  const value = environmentAssignments(raw.toString('utf8')).GITLAB_IMAGE ?? fallback;
  requireValue(
    !value || /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(value),
    'matching-configuration-backup-required',
  );
  return value;
}
export function validateBackup(filename: string, runner: ProcessRunner = nativeProcess): string[] {
  const options = { maxBuffer: 1024 * 1024, timeout: 10000 };
  const listed = runner.run('unzip', ['-Z1', filename], options).stdout.trim().split('\n');
  requireValue(
    listed.length <= 1000 &&
      new Set(listed).size === listed.length &&
      listed.includes('.docker.env') &&
      listed.every((name) =>
        /^(?:bootstrapper\.json|recovery\.json|RECOVERY\.md|\.docker\.env|\.projects\.env\/(?:[A-Za-z0-9_.-]+\.env)?)$/.test(
          name,
        ),
      ),
    'invalid-configuration-backup',
  );
  const entries = runner
    .run('unzip', ['-Z', '-l', filename], options)
    .stdout.split('\n')
    .map((line) =>
      /^(\S[rwxstST-]{6}(?:[rwxstST-]{3})?)\s+\d+\.\d+\s+(\S+)\s+([0-9]+)\s/.exec(line),
    )
    .filter((entry): entry is RegExpExecArray => entry !== null);
  requireValue(
    entries.length === listed.length &&
      entries.every(
        (entry) => entry[1].length === 10 || (entry[1].length === 7 && entry[2] === 'fat'),
      ) &&
      entries.every((entry) => ['-', 'd', '?'].includes(entry[1][0])),
    'unsafe-configuration-backup-entry',
  );
  const total = entries.reduce((sum, entry) => sum + Number(entry[3]), 0);
  requireValue(Number.isFinite(total) && total <= 50000000, 'configuration-backup-is-too-large');
  return listed;
}
function priorWizard(state: string): Buffer | undefined {
  try {
    return readRecordFile(path.join(state, canonicalWizardEntry), 5_000_000, false);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }

    throw new StorageError('unsafe-existing-configuration', false, { cause: error });
  }
}

export interface RestoreConfigurationSelection {
  archiveSha256: string;
  systemBetaBinding?: SystemBetaBackupBinding;
}

export function assertRestoreSystemBetaBinding(
  state: string,
  incomingWizard: Buffer | undefined,
  replaceProjects: boolean,
  selected?: SystemBetaBackupBinding,
) {
  const existing = readSystemBetaBackupBinding(state);
  const prior = priorWizard(state);
  const preserveWizard = prior !== undefined && managed(prior.toString('utf8'));
  const effectiveWizard = preserveWizard || !replaceProjects ? prior : incomingWizard;
  const conflict = 'restore-system-beta-binding-conflict';

  if (selected || existing) {
    const incoming = selected && verifySystemBetaBackupBinding(selected, incomingWizard);
    requireValue(!incoming || !existing || isDeepStrictEqual(selected, existing), conflict);
    try {
      const effective = verifySystemBetaBackupBinding(selected ?? existing, effectiveWizard);
      requireValue(!incoming || isDeepStrictEqual(incoming.receipt, effective.receipt), conflict);
    } catch (cause) {
      throw new StorageError(conflict, false, { cause });
    }
  }

  return { preserveWizard, existing };
}

function writePrivate(filename: string, bytes: Buffer) {
  const next = filename + '.' + crypto.randomBytes(8).toString('hex');
  try {
    fs.writeFileSync(next, bytes, { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(next, filename);
    durableDirectory(path.dirname(filename));
  } finally {
    if (fs.existsSync(next)) {
      fs.unlinkSync(next);
    }
  }
}
/** Restore-only import: caller owns the live and environment leases, and no
 * service writers may run. Ordinary Push/routing is a separate configuration use case. */
export function importFreshConfiguration(
  archive: string | Buffer,
  state: string,
  runner: ProcessRunner = nativeProcess,
  selection?: RestoreConfigurationSelection,
): void {
  requireValue(
    !fs.lstatSync(path.join(state, '.docker.env'), { throwIfNoEntry: false }),
    'restore-configuration-already-exists',
  );
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'system-restore-config-'));
  try {
    let source: string;

    if (typeof archive !== 'string' || selection) {
      requireValue(selection, 'configuration-backup-changed');
      const bytes =
        typeof archive === 'string' ? readRecordFile(archive, 50 * 1024 ** 2, false) : archive;
      requireValue(sha256(bytes) === selection.archiveSha256, 'configuration-backup-changed');
      // Use the bytes verified above for extraction even if the bind source changes.
      source = path.join(temporary, 'selected.zip');
      fs.writeFileSync(source, bytes, { mode: 0o600, flag: 'wx' });
    } else {
      source = archive;
    }

    const names = validateBackup(source, runner);
    const stage = path.join(temporary, 'configuration');
    runner.run('unzip', ['-q', source, '-d', stage], { timeout: 10000 });
    for (const name of names) {
      const stat = fs.lstatSync(path.join(stage, name));
      requireValue(
        !stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory()),
        'unsafe-configuration-backup-entry',
      );
    }
    const main = fs.readFileSync(path.join(stage, '.docker.env'));
    cube(main);
    const stagedProjects = path.join(stage, '.projects.env');
    const replaceProjects = fs.existsSync(stagedProjects);
    const importWizard = names.includes(canonicalWizardEntry)
      ? fs.readFileSync(path.join(stage, canonicalWizardEntry))
      : undefined;
    const binding = selection?.systemBetaBinding;
    const { preserveWizard, existing } = assertRestoreSystemBetaBinding(
      state,
      importWizard,
      replaceProjects,
      binding,
    );
    const projects = path.join(state, '.projects.env');
    fs.mkdirSync(projects, { recursive: true, mode: 0o700 });

    if (replaceProjects) {
      const wizard = path.basename(canonicalWizardEntry);
      const retained = fs.readdirSync(stagedProjects);
      const existingEnvs = fs.readdirSync(projects).filter((name) => name.endsWith('.env'));
      for (const name of existingEnvs) {
        const selected = path.join(projects, name);
        requireValue(fs.lstatSync(selected).isFile(), 'unsafe-existing-configuration');
      }
      for (const name of retained) {
        if (name !== wizard || !preserveWizard) {
          writePrivate(path.join(projects, name), fs.readFileSync(path.join(stagedProjects, name)));
        }
      }
      for (const name of existingEnvs) {
        if (!retained.includes(name) && (name !== wizard || !preserveWizard)) {
          fs.unlinkSync(path.join(projects, name));
        }
      }
      durableDirectory(projects);
    }

    if (binding && !existing) {
      writePrivate(path.join(state, systemBetaBindingEntry), Buffer.from(binding.content));
    }

    // Publish main last: absence remains the retry signal for an interrupted import.
    writePrivate(path.join(state, '.docker.env'), main);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
