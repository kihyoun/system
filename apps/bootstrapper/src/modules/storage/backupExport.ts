import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readBackupPair, type BackupPair } from './backupPair';
import { readRecordFile } from './backupRecord';
import { durableDirectory } from './manifest';
import { requireValue } from './types';

function sameFile(filename: string, expected: Buffer): boolean {
  try {
    requireValue(
      readRecordFile(filename, expected.length).equals(expected),
      'backup-export-conflicts-with-existing-file',
    );
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }

    throw Error('backup-export-conflicts-with-existing-file', { cause: error });
  }
}

function publish(filename: string, expected: Buffer) {
  if (sameFile(filename, expected)) {
    return;
  }

  const parent = path.dirname(filename);
  const temporary = path.join(parent, '.backup-export-' + randomBytes(12).toString('hex'));
  fs.writeFileSync(temporary, expected, { mode: 0o600, flag: 'wx', flush: true });
  try {
    try {
      fs.linkSync(temporary, filename);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !sameFile(filename, expected)) {
        throw error;
      }
    }
  } finally {
    fs.unlinkSync(temporary);
  }
  durableDirectory(parent);
}

export function exportBackupPair(
  state: string,
  id: string,
  seed: string,
  output: string,
): {
  pair: BackupPair;
  destination: { configuration: string; descriptor: string };
} {
  requireValue(
    path.isAbsolute(output) &&
      path.resolve(output) === output &&
      output !== '/' &&
      output.endsWith('.zip'),
    'absolute-backup-zip-destination-required',
  );

  const parent = path.dirname(output);
  requireValue(
    fs.realpathSync(parent) === parent && fs.lstatSync(parent).isDirectory(),
    'unsafe-backup-export-directory',
  );
  const descriptor = output + '.json';
  const { pair, bytes } = readBackupPair(state, id, seed);
  const manifest = Buffer.from(JSON.stringify(pair, null, 2) + '\n');
  sameFile(output, bytes);
  const existingDescriptor = sameFile(descriptor, manifest);
  requireValue(
    !existingDescriptor || sameFile(output, bytes),
    'incomplete-backup-export-destination',
  );
  publish(output, bytes);
  publish(descriptor, manifest);
  return { pair, destination: { configuration: output, descriptor } };
}
