// Export committed blobs only; never copy the active Wizard working directory.
import {
  isMonorepoSourceLayout,
  sourceWizardPath,
  sourceWizardPaths,
} from '../../common/runtime/sourceLayout';
import { readTrackedWizardSource } from '../release/sourceIdentity';
import { cliRecipeFiles } from '../project-ci/cliRecipe';
import { Injectable } from '@nestjs/common';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cliArtifactFiles,
  selectedCliArtifact,
  validateCliCompanion,
  type CliArtifact,
  type CliCompanion,
} from '../project-ci/cliArtifact';
export const cliArtifactPath = '.gitlab/cli/system-bootstrapper.tgz';
export const cliReceiptPath = cliArtifactPath + '.json';
import type { SourceFile, SourceIdentity, SourceSnapshot } from '../project-lifecycle/upgradeTypes';
export interface SourceGitDirectories {
  system?: string;
  wizard?: string;
}
const hash = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
export const safePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[A-Za-z0-9_.@+/-]+$/.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git');
export const excluded = (value: string): boolean =>
  /^\.system-bootstrapper\/build-v[12]\//.test(value) ||
  (value !== '.system-bootstrapper/preflight.env' &&
    value
      .split('/')
      .some(
        (part) =>
          /(?:^|\.)env(?:\.|$)/i.test(part) ||
          /^(?:node_modules|build|dist|coverage|seed|seeds|\.npmrc|\.netrc|credentials(?:\..*)?|id_rsa|id_ed25519)$/i.test(
            part,
          ) ||
          /\.(?:key|pem|p12|pfx)$/i.test(part),
      ));
export function validate(value: unknown): SourceSnapshot {
  const snapshot = value as SourceSnapshot;

  if (!snapshot || typeof snapshot !== 'object') {
    throw Error('Invalid Wizard source manifest.');
  }

  if (
    ![1, 2, 3].includes(snapshot.version) ||
    !/^[a-f0-9]{40}$/.test(snapshot.sourceRevision) ||
    !Array.isArray(snapshot.files)
  ) {
    throw Error('Invalid Wizard source manifest.');
  }

  if (
    snapshot.version === 1
      ? snapshot.sourceLayout !== undefined || snapshot.wizardSourceTree !== undefined
      : !isMonorepoSourceLayout(snapshot.sourceLayout) ||
        !/^[a-f0-9]{40}$/.test(snapshot.wizardSourceTree || '')
  ) {
    throw Error('Invalid Wizard source layout.');
  }

  if (snapshot.version === 3) {
    const companion = validateCliCompanion(snapshot.cliArtifact);
    const artifact = snapshot.files.find((file) => file.path === cliArtifactPath);
    const receipt = snapshot.files.find((file) => file.path === cliReceiptPath);
    const checksum = snapshot.files.find((file) => file.path === cliArtifactPath + '.sha256');
    const producer = snapshot.files.find((file) => file.path === '.gitlab/producer-v3.json');

    if (
      companion.sourceRevision !== snapshot.sourceRevision ||
      artifact?.sha256 !== companion.sha256 ||
      !producer ||
      !receipt ||
      !Buffer.from(receipt.content, 'base64').equals(
        Buffer.from(JSON.stringify(companion) + '\n'),
      ) ||
      !checksum ||
      !Buffer.from(checksum.content, 'base64').equals(
        Buffer.from(companion.sha256 + '  system-bootstrapper.tgz\n'),
      )
    ) {
      throw Error('Source CLI companion does not match its source-bound package.');
    }
  } else if (snapshot.cliArtifact !== undefined) {
    throw Error('Historical source snapshots cannot select a CLI companion.');
  }

  const paths = new Set();
  for (const file of snapshot.files) {
    if (
      !safePath(file.path) ||
      excluded(file.path) ||
      paths.has(file.path) ||
      !['100644', '100755'].includes(file.mode) ||
      typeof file.content !== 'string' ||
      Buffer.from(file.content, 'base64').toString('base64') !== file.content ||
      hash(Buffer.from(file.content, 'base64')) !== file.sha256
    ) {
      throw Error('Invalid Wizard source file.');
    }

    paths.add(file.path);
  }

  if (
    !paths.has('package.json') ||
    !paths.has('src/api/Helper.tsx') ||
    !paths.has('.gitlab-ci.yml')
  ) {
    throw Error('Incomplete Wizard source.');
  }

  const manifest = {
    version: snapshot.version,
    sourceRevision: snapshot.sourceRevision,
    ...(snapshot.version >= 2
      ? { sourceLayout: snapshot.sourceLayout, wizardSourceTree: snapshot.wizardSourceTree }
      : {}),
    ...(snapshot.version === 3 ? { cliArtifact: snapshot.cliArtifact } : {}),
    files: snapshot.files.map(({ path, mode, sha256 }) => ({ path, mode, sha256 })),
  };

  if (hash(JSON.stringify(manifest)) !== snapshot.manifestHash) {
    throw Error('Wizard source manifest hash mismatch.');
  }

  return snapshot;
}
export function pack(
  root: string,
  directories: SourceGitDirectories = {},
  companion?: CliArtifact,
): SourceSnapshot {
  const git = (cwd: string, args: string[]) => {
    const gitdir =
      cwd === root
        ? (directories.system ?? process.env.SYSTEM_SOURCE_GIT_DIR)
        : (directories.wizard ?? process.env.WIZARD_SOURCE_GIT_DIR);
    return execFileSync(
      'git',
      [
        '--no-replace-objects',
        '-c',
        'safe.directory=' + cwd,
        '-C',
        cwd,
        ...(gitdir ? ['--git-dir=' + gitdir] : []),
        ...args,
      ],
      { maxBuffer: 16000000 },
    );
  };
  const source = readTrackedWizardSource(
    git(root, ['ls-tree', 'HEAD', ...sourceWizardPaths])
      .toString()
      .trim(),
  );
  const shared = source.sourceLayout !== undefined;
  const sourceRevision = shared
    ? git(root, ['rev-parse', 'HEAD']).toString().trim()
    : source.wizardRevision;
  const wizard = shared ? root : path.join(root, sourceWizardPath());
  let identity: SourceIdentity & {
    version: number;
    sourceRevision: string;
    cliArtifact?: CliCompanion;
  } = shared
    ? {
        version: 2,
        sourceRevision,
        sourceLayout: source.sourceLayout,
        wizardSourceTree: source.wizardSourceTree,
      }
    : { version: 1, sourceRevision };
  const files: SourceFile[] = [];
  for (const entry of git(wizard, [
    'ls-tree',
    '-rz',
    shared ? source.wizardSourceTree : sourceRevision,
  ])
    .toString()
    .split('\0')
    .filter(Boolean)) {
    const match = /^(\d+) (\w+) ([a-f0-9]{40})\t(.+)$/.exec(entry);

    if (!match || !safePath(match[4])) {
      throw Error('Unsafe Wizard source path.');
    }

    const [, mode, type, oid, filename] = match;

    if (!['100644', '100755'].includes(mode) || type !== 'blob') {
      throw Error('Wizard source links and nested submodules are unsupported.');
    }

    if (excluded(filename)) {
      continue;
    }

    const content = git(wizard, ['cat-file', 'blob', oid]);
    files.push({
      path: filename === 'README.md' ? '.system-bootstrapper/SOURCE_README.md' : filename,
      mode,
      sha256: hash(content),
      content: content.toString('base64'),
    });
  }

  if (files.some((file) => file.path === '.gitlab/producer-v3.json')) {
    if (!shared) {
      throw Error('CLI companion export requires the shared source layout.');
    }

    const artifact = companion ?? selectedCliArtifact();
    const sourceTree = git(root, ['rev-parse', 'HEAD^{tree}']).toString().trim();

    if (artifact.sourceRevision !== sourceRevision || artifact.sourceTree !== sourceTree) {
      throw Error('CLI companion differs from the committed System source.');
    }

    const { bytes, ...receipt } = artifact;
    const derivedFiles = [
      ...cliArtifactFiles(artifact),
      ...cliRecipeFiles.map((relative) => ({
        path: '.gitlab/build-v3/' + relative,
        bytes: Buffer.from(
          git(root, [
            'show',
            sourceRevision + ':templates/project-bootstrap/wizard-build/cli-v7/' + relative,
          ])
            .toString('utf8')
            .replaceAll('.system-bootstrapper/build-v3', '.gitlab/build-v3'),
        ),
      })),
    ];

    if (files.some((file) => derivedFiles.some((derived) => derived.path === file.path))) {
      throw Error('Derived CLI companion must not be committed into its own source.');
    }

    for (const { path: filename, bytes: content } of derivedFiles) {
      files.push({
        path: filename,
        mode: '100644',
        sha256: hash(content),
        content: content.toString('base64'),
      });
    }

    identity = { ...identity, version: 3, cliArtifact: receipt };
  }

  // The committed dotenv only supplies this known safe build setting. No dotenv is imported.
  const content = Buffer.from('SKIP_PREFLIGHT_CHECK=true\n');
  files.push({
    path: '.system-bootstrapper/preflight.env',
    mode: '100644',
    sha256: hash(content),
    content: content.toString('base64'),
  });
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const manifest = {
    ...identity,
    files: files.map(({ path, mode, sha256 }) => ({ path, mode, sha256 })),
  };
  return validate({ ...manifest, manifestHash: hash(JSON.stringify(manifest)), files });
}
export function verifyCommitted(root: string, snapshot: unknown): SourceSnapshot {
  const value = validate(snapshot);
  // A self-consistent content hash proves integrity, not provenance. Re-read
  // committed Wizard Git objects so a dirty generated snapshot cannot claim a pin.
  const committed = pack(root);

  if (
    value.sourceRevision !== committed.sourceRevision ||
    value.manifestHash !== committed.manifestHash
  ) {
    throw Error('Wizard snapshot differs from committed source objects. Regenerate it.');
  }

  return value;
}
export function sourceMetadata(snapshot: SourceIdentity): SourceIdentity {
  return isMonorepoSourceLayout(snapshot.sourceLayout)
    ? { sourceLayout: snapshot.sourceLayout, wizardSourceTree: snapshot.wizardSourceTree }
    : {};
}

@Injectable()
export class WizardSourceService {
  pack(
    root: string,
    directories: SourceGitDirectories = {},
    companion?: CliArtifact,
  ): SourceSnapshot {
    return pack(root, directories, companion);
  }

  validate(value: unknown): SourceSnapshot {
    return validate(value);
  }

  verifyCommitted(root: string, snapshot: unknown): SourceSnapshot {
    return verifyCommitted(root, snapshot);
  }
}
