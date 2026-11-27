import fs from 'node:fs';
import path from 'node:path';
import { nativeProcess } from '../../common/runtime/process';
import { materializeInstalledPayload } from '../../common/publicPayload';

function identical(expected: string, actual: string): boolean {
  const first = fs.lstatSync(expected);
  const second = fs.lstatSync(actual, { throwIfNoEntry: false });

  if (!second || first.mode !== second.mode || first.uid !== second.uid) {
    return false;
  }

  if (first.isFile()) {
    return fs.readFileSync(expected).equals(fs.readFileSync(actual));
  }

  if (first.isSymbolicLink()) {
    return fs.readlinkSync(expected) === fs.readlinkSync(actual);
  }

  if (!first.isDirectory()) {
    return false;
  }

  const expectedNames = fs.readdirSync(expected).sort();
  const actualNames = fs.readdirSync(actual).sort();
  return (
    expectedNames.length === actualNames.length &&
    expectedNames.every(
      (name, index) =>
        name === actualNames[index] &&
        identical(path.join(expected, name), path.join(actual, name)),
    )
  );
}

/** Publish only complete generated directories and reuse byte-identical prior output. */
export function prepareCheckoutRuntimeFiles(
  packageRoot: string,
  destination: string,
  gitDirectory: string,
  nested: boolean,
  signal?: AbortSignal,
): void {
  const checkout = fs.lstatSync(destination);
  const git = fs.lstatSync(gitDirectory);

  if (
    !checkout.isDirectory() ||
    !git.isDirectory() ||
    checkout.dev !== git.dev ||
    checkout.uid !== process.geteuid?.() ||
    git.uid !== checkout.uid ||
    (checkout.mode & 0o022) !== 0 ||
    (git.mode & 0o022) !== 0
  ) {
    throw Error('checkout-runtime-shared-filesystem-and-ownership-required');
  }

  const staging = fs.mkdtempSync(path.join(gitDirectory, 'system-bootstrapper-runtime-'));
  try {
    for (const name of ['dist', 'node_modules', 'assets']) {
      signal?.throwIfAborted();
      const origin = path.join(packageRoot, name);

      if (!fs.lstatSync(origin).isDirectory()) {
        throw Error('checkout-runtime-compiled-directory-required');
      }

      fs.cpSync(origin, path.join(staging, name), {
        recursive: true,
        preserveTimestamps: true,
        verbatimSymlinks: true,
        errorOnExist: true,
        force: false,
      });
    }

    if (nested) {
      materializeInstalledPayload(packageRoot, staging);
    }

    const missing = fs.readdirSync(staging).filter((name) => {
      const current = path.join(destination, name);

      if (!fs.lstatSync(current, { throwIfNoEntry: false })) {
        return true;
      }

      if (!identical(path.join(staging, name), current)) {
        throw Error('checkout-runtime-destination-conflict');
      }

      return false;
    });
    for (const name of missing) {
      signal?.throwIfAborted();
      const prepared = path.join(staging, name);
      const current = path.join(destination, name);
      nativeProcess.run('mv', ['-nT', '--', prepared, current], { timeout: 10000 });

      if (fs.lstatSync(prepared, { throwIfNoEntry: false })) {
        throw Error('checkout-runtime-destination-changed');
      }
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
