import {
  gitLabControlArguments,
  gitLabServiceArguments,
  gitLabServicesDown,
} from '../gitlab-upgrade/serviceControl';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ProcessRunner, nativeProcess, ProcessFailure } from '../../common/runtime/process';
import { uncertainFailure } from '../../common/runtime/operationError';
import { StorageError, preserveStorageFailure, requireValue } from './types';
import * as manifest from './manifest';
import { covering, mountRows } from './validation';
import { ensureSeedRepository, holdSeedMedium, reusableSeed } from './retention';

const certificateLockName = '.system-bootstrapper-certificate-lock';

export interface CopyPaths {
  seed: string;
  srv: string;
  ssl: string;
  certbot: string;
  gitlab: string;
}
export interface CopyRuntime {
  process: ProcessRunner;
  monotonicSeconds(): number;
  log(message: string): void;
}
export const nativeCopyRuntime: CopyRuntime = {
  process: nativeProcess,
  monotonicSeconds: () => Math.floor(Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0])),
  log: (message) => console.error(message),
};
export function copyPaths(environment: NodeJS.ProcessEnv = process.env): CopyPaths {
  return {
    seed: environment.SEED_ROOT || '/seed',
    srv: environment.SERVICE_DATA_DIR || '/srv',
    ssl: environment.TLS_DATA_DIR || '/ssl',
    certbot: environment.LETSENCRYPT_DATA_DIR || '/host-letsencrypt',
    gitlab: environment.GITLAB_CONTAINER || 'system_gitlab_1',
  };
}
function state(text: string) {
  const match = /^(true|false) ([0-9]{1,3}) (true|false)$/.exec(text.trim());
  requireValue(match && Number(match[2]) <= 255, 'gitlab-state-unavailable');
  return {
    running: match[1] === 'true',
    exitCode: Number(match[2]),
    oomKilled: match[3] === 'true',
  };
}
function copy(
  runtime: CopyRuntime,
  source: string,
  destination: string,
  options: { exclude?: string; reuse?: string } = {},
) {
  runtime.process.run(
    'rsync',
    [
      '-aAX',
      '--numeric-ids',
      '--modify-window=-1',
      '--no-specials',
      '--no-devices',
      '--fsync',
      '--delete',
      ...(options.exclude ? ['--exclude=' + options.exclude] : []),
      ...(options.reuse ? ['--checksum', '--link-dest=' + options.reuse] : []),
      '--',
      source + '/',
      destination + '/',
    ],
    // A local copy can spend arbitrarily long in filesystem calls. The native
    // transfer result, followed by payload verification, owns completion.
    { timeout: 0 },
  );
}
export function harvest(
  paths: CopyPaths = copyPaths(),
  runtime: CopyRuntime = nativeCopyRuntime,
  certificateToken?: string,
): manifest.VerifiedSeedGeneration {
  const { seed, srv, ssl, certbot, gitlab } = paths;
  for (const directory of [srv, ssl, certbot]) {
    requireValue(fs.lstatSync(directory).isDirectory(), 'harvest-source-missing');
  }
  requireValue(
    !fs.existsSync(path.join(srv, 'gitlab/data', manifest.restoreMarker)),
    'restore-incomplete',
  );
  // The outer storage preflight must have validated an existing backup filesystem.
  const releaseMedium = holdSeedMedium(seed),
    certificateLock = path.join(certbot, certificateLockName);
  let stage = '',
    resume = false,
    touched = false,
    quiesced = false,
    stopPending = false,
    certificateHeld = false;
  let quiesceDeadline = 0,
    phase = 'certificate-lock',
    failure: unknown,
    uncertain = false,
    published: manifest.VerifiedSeedGeneration | undefined;
  const run = (args: string[], timeout = 15000) =>
    runtime.process.run('docker', args, { timeout }).stdout.trim();
  try {
    if (certificateToken) {
      requireValue(
        /^[a-f0-9]{48}$/.test(certificateToken) &&
          fs.readFileSync(path.join(certificateLock, 'coordinated-owner'), 'utf8') ===
            certificateToken,
        'certificate-lease-unavailable',
      );
    } else {
      fs.mkdirSync(certificateLock, { mode: 0o700 });
      certificateHeld = true;
    }

    phase = 'seed-repository';

    if (fs.lstatSync(path.join(seed, 'current'), { throwIfNoEntry: false })) {
      manifest.currentGenerationName(seed);
    }

    const repository = ensureSeedRepository(seed);
    const previous = reusableSeed(seed, repository);
    const deadline = runtime.monotonicSeconds() + 120;
    const stop = (args: string[]) => {
      const remaining = deadline - runtime.monotonicSeconds() - 1;
      requireValue(remaining > 0, 'gitlab-stop-deadline');
      return run(args, remaining * 1000);
    };
    phase = 'gitlab-inspect';
    const running = stop(['inspect', '--format', '{{.State.Running}}', gitlab]);
    requireValue(['true', 'false'].includes(running), 'gitlab-state-unavailable');
    process.env.GITLAB_IMAGE_ID = stop(['inspect', '--format', '{{.Image}}', gitlab]);
    process.env.GITLAB_IMAGE = stop(['inspect', '--format', '{{.Config.Image}}', gitlab]);

    if (running === 'true') {
      resume = true;
      phase = 'gitlab-quiesce';
      const budget = deadline - runtime.monotonicSeconds() - 8;
      requireValue(budget > 3, 'gitlab-stop-deadline');
      quiesceDeadline = deadline - 12;
      touched = true;
      try {
        run(
          gitLabControlArguments(gitlab, 'stop', quiesceDeadline - runtime.monotonicSeconds()),
          budget * 1000,
        );
        quiesced = true;
      } catch (error) {
        // Docker's generic/launch errors do not prove that its remote worker ended.
        // A native command exit (including timeout 124) is a completion witness.
        quiesced =
          error instanceof ProcessFailure &&
          !error.uncertain &&
          error.status !== null &&
          error.status > 1 &&
          ![125, 126, 127].includes(error.status);
        throw error;
      }
      phase = 'gitlab-services-down';
      requireValue(
        gitLabServicesDown(stop(gitLabServiceArguments(gitlab, 'status', 5))),
        'gitlab-services-not-all-down',
      );
      phase = 'gitlab-stop';
      const remaining = deadline - runtime.monotonicSeconds() - 3;
      requireValue(remaining > 0, 'gitlab-stop-deadline');
      stopPending = true;
      stop(['stop', '--time', String(remaining), gitlab]);
      stopPending = false;
    }

    phase = 'gitlab-stopped-check';
    const terminal = state(
      stop([
        'inspect',
        '--format',
        '{{.State.Running}} {{.State.ExitCode}} {{.State.OOMKilled}}',
        gitlab,
      ]),
    );
    runtime.log(
      `Harvest GitLab state: running=${terminal.running} exitCode=${terminal.exitCode} oomKilled=${terminal.oomKilled}.`,
    );
    requireValue(!terminal.running, 'gitlab-still-running');
    phase = 'gitlab-clean-exit';
    requireValue(terminal.exitCode === 0 && !terminal.oomKilled, 'gitlab-unclean-exit');
    phase = 'stage-create';
    stage = fs.mkdtempSync(
      path.join(seed, '.harvest-g-' + crypto.randomBytes(16).toString('hex') + '-'),
    );
    for (const name of manifest.payloadRoots) {
      fs.mkdirSync(path.join(stage, name), { mode: 0o700 });
    }
    phase = 'srv-copy';
    copy(runtime, srv, path.join(stage, 'srv'), { reuse: previous && path.join(previous, 'srv') });
    phase = 'ssl-copy';
    copy(runtime, ssl, path.join(stage, 'ssl'), { reuse: previous && path.join(previous, 'ssl') });
    phase = 'certbot-copy';
    copy(runtime, certbot, path.join(stage, 'letsencrypt'), {
      exclude: certificateLockName,
      reuse: previous && path.join(previous, 'letsencrypt'),
    });
    phase = 'manifest-create';
    manifest.create(stage, {
      generation: manifest.stageGeneration(stage),
      repository,
      owner: certificateToken ? 'coordinated' : 'standalone',
    });
    phase = 'snapshot-publish';
    published = manifest.publish(seed, stage);
    stage = '';
  } catch (error) {
    failure = error;

    if (phase === 'gitlab-stopped-check') {
      runtime.log('Harvest GitLab state: unavailable.');
    }

    uncertain = uncertainFailure(error) || (touched && !quiesced) || stopPending;
    runtime.log('Harvest phase failed: ' + phase + '.');
  } finally {
    // A duration-based remote timeout may start after a delayed Docker request.
    // Never resume against an unconfirmed worker; preserve its barriers for recovery.
    if (resume && !uncertain) {
      try {
        const running = run(['inspect', '--format', '{{.State.Running}}', gitlab], 4000);

        if (running === 'false') {
          run(['start', gitlab], 14000);
          requireValue(
            run(['inspect', '--format', '{{.State.Running}}', gitlab], 4000) === 'true',
            'gitlab-restart-unconfirmed',
          );
        } else {
          requireValue(running === 'true', 'gitlab-state-unavailable');

          if (touched) {
            const resumed = run(gitLabServiceArguments(gitlab, 'u', 10), 14000);
            requireValue(
              resumed.split('\n').some((line) => /^\/opt\/gitlab\/service\/[^/\s]+$/.test(line)),
              'gitlab-service-resume-unconfirmed',
            );
          }
        }
      } catch (error) {
        uncertain = true;
        runtime.log('GitLab restart failed after Harvest.');
        failure = preserveStorageFailure(
          failure,
          new StorageError('gitlab-restart-failed', true, { cause: error }),
          true,
        );
      }
    }

    // In-flight rsync may still own files on a killed worker. Do not erase its stage or barriers.
    if (!uncertain) {
      try {
        if (stage) {
          fs.rmSync(stage, { recursive: true });
        }

        if (certificateHeld) {
          fs.rmdirSync(certificateLock);
        }

        releaseMedium();
      } catch (error) {
        failure = preserveStorageFailure(
          failure,
          new StorageError('harvest-cleanup-failed', true, { cause: error }),
          true,
        );
      }
    }
  }

  if (failure !== undefined) {
    if (uncertain && !uncertainFailure(failure)) {
      throw preserveStorageFailure(failure, new StorageError('harvest-completion-uncertain'), true);
    }

    throw failure;
  }

  requireValue(published, 'incomplete-seed-generation');
  runtime.log('Harvest completed and the replacement snapshot verified.');
  return published;
}
function sameInode(expected: fs.BigIntStats, actual: fs.BigIntStats) {
  return expected.dev === actual.dev && expected.ino === actual.ino;
}

function assertRestoreOwner(filename: string, owner: fs.BigIntStats) {
  const current = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false });
  requireValue(
    current && sameInode(owner, current) && owner.ctimeNs === current.ctimeNs,
    'restore-barrier-ownership-changed',
  );
}

function withRestoreDirectory(
  directory: string,
  action: (descriptor: number, pinned: string, assertCurrent: () => void) => void,
  owner = manifest.seedDirectory(directory),
) {
  const assertCurrent = () =>
    requireValue(
      sameInode(owner, manifest.seedDirectory(directory)),
      'restore-directory-ownership-changed',
    );
  assertCurrent();
  const descriptor = fs.openSync(
    directory,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    requireValue(
      sameInode(owner, fs.fstatSync(descriptor, { bigint: true })),
      'restore-directory-ownership-changed',
    );
    assertCurrent();
    action(descriptor, '/proc/' + process.pid + '/fd/' + descriptor, assertCurrent);
  } finally {
    fs.closeSync(descriptor);
  }
}

function directoryMtime(descriptor: number, expected: string) {
  requireValue(
    fs.fstatSync(descriptor, { bigint: true }).mtimeNs.toString() === expected,
    'restore-directory-time-mismatch',
  );
}

function setRestoreDirectoryMtime(
  source: string,
  destination: string,
  descriptor: number,
  expected: string,
  runtime: CopyRuntime,
) {
  withRestoreDirectory(source, (sourceDescriptor, pinned, assertSource) => {
    directoryMtime(sourceDescriptor, expected);
    // Copy only the directory's mtime at native nanosecond precision. The
    // pinned descriptors keep the operation on the exact verified inodes.
    runtime.process.run(
      'rsync',
      ['-dt', '--modify-window=-1', '--exclude=*', '--', pinned + '/', destination + '/'],
      { timeout: 0 },
    );
    assertSource();
    directoryMtime(sourceDescriptor, expected);
  });
  fs.fsyncSync(descriptor);
  directoryMtime(descriptor, expected);
}

function finishManagedRestore(
  source: string,
  roots: manifest.SeedPayloadPaths,
  record: manifest.SeedManifest,
  publication: NonNullable<manifest.SeedManifest['publication']>,
  runtime: CopyRuntime,
  owners: { certificate: fs.BigIntStats; data: fs.BigIntStats; marker: fs.BigIntStats },
  releaseCertificate: (parent: string) => void,
) {
  manifest.syncRestoredDirectories(record, roots);
  const time = (relative: string) => {
    const index = record.entries.findIndex(
      (entry) => entry.path === relative && entry.type === 'directory',
    );
    requireValue(index >= 0, 'seed-payload-invalid');
    return publication.mtimeNs[index];
  };
  const certificateTime = time('letsencrypt');
  const dataTime = time('srv/gitlab/data');
  withRestoreDirectory(
    roots.letsencrypt,
    (certificateFd, certificateParent, assertCertificate) => {
      withRestoreDirectory(
        path.join(roots.srv, 'gitlab/data'),
        (dataFd, dataParent, assertData) => {
          const marker = path.join(dataParent, manifest.restoreMarker);
          const assertCertificateReleased = () => {
            assertCertificate();
            requireValue(
              !fs.lstatSync(path.join(certificateParent, certificateLockName), {
                throwIfNoEntry: false,
              }),
              'restore-barrier-ownership-changed',
            );
          };
          assertRestoreOwner(marker, owners.marker);
          releaseCertificate(certificateParent);
          assertCertificateReleased();
          setRestoreDirectoryMtime(
            path.join(source, 'letsencrypt'),
            certificateParent,
            certificateFd,
            certificateTime,
            runtime,
          );
          assertCertificateReleased();
          assertData();
          assertRestoreOwner(marker, owners.marker);
          fs.unlinkSync(marker);
          try {
            setRestoreDirectoryMtime(
              path.join(source, 'srv/gitlab/data'),
              dataParent,
              dataFd,
              dataTime,
              runtime,
            );
            assertData();
            assertCertificateReleased();
            directoryMtime(certificateFd, certificateTime);
            requireValue(
              !fs.lstatSync(marker, { throwIfNoEntry: false }),
              'restore-barrier-ownership-changed',
            );
          } catch (error) {
            try {
              manifest.writeRestoreMarker(dataParent, fs, true);
            } catch (rollback) {
              throw preserveStorageFailure(
                error,
                new StorageError('restore-marker-reestablishment-failed', true, {
                  cause: rollback,
                }),
                true,
              );
            }

            throw error;
          }
        },
        owners.data,
      );
    },
    owners.certificate,
  );
}

export function restore(
  paths: CopyPaths = copyPaths(),
  runtime: CopyRuntime = nativeCopyRuntime,
  expected?: Pick<manifest.VerifiedSeedGeneration, 'generation' | 'manifestSha256'>,
  beforeCopy?: () => void,
  allowReadOnlySeed = false,
): void {
  const { seed, srv, ssl, certbot, gitlab } = paths;
  const current = path.join(seed, 'current');

  if (
    !expected &&
    !fs.lstatSync(current, { throwIfNoEntry: false }) &&
    !fs.existsSync(path.join(seed, 'srv')) &&
    !fs.existsSync(path.join(seed, 'ssl'))
  ) {
    runtime.log('No seed found; continuing without restore.');
    return;
  }

  const readOnly =
    allowReadOnlySeed &&
    covering(mountRows(fs.readFileSync('/proc/self/mountinfo', 'utf8')), seed).options.includes(
      'ro',
    );
  const releaseMedium = readOnly ? undefined : holdSeedMedium(seed),
    certificateLock = path.join(certbot, certificateLockName);
  let certificateOwner: fs.BigIntStats | undefined,
    finalizing = false,
    failure: unknown;
  const releaseCertificate = (parent: string) => {
    if (certificateOwner) {
      const lock = path.join(parent, certificateLockName);
      assertRestoreOwner(lock, certificateOwner);
      fs.rmdirSync(lock);
      certificateOwner = undefined;
    }
  };
  const run = (args: string[]) => runtime.process.run('docker', args).stdout.trim();
  try {
    run(['info']);
    const container = run(['ps', '-aq', '--filter', 'name=^/' + gitlab + '$']);
    requireValue(
      !container || run(['inspect', '--format', '{{.State.Running}}', gitlab]) === 'false',
      'stop-gitlab-before-restore',
    );
    requireValue(
      expected || fs.lstatSync(current, { throwIfNoEntry: false }),
      'legacy-seed-incomplete',
    );
    const { identity, record } = manifest.inspectGeneration(seed, expected?.generation, true);
    const source = identity.root;
    requireValue(
      !expected || identity.manifestSha256 === expected.manifestSha256,
      'seed-manifest-checksum-mismatch',
    );
    requireValue(
      record.gitlabImageId &&
        process.env.GITLAB_IMAGE &&
        (!record.gitlabImage || record.gitlabImage === process.env.GITLAB_IMAGE) &&
        run(['image', 'inspect', '--format', '{{.Id}}', process.env.GITLAB_IMAGE]) ===
          record.gitlabImageId,
      'seed-image-identity-mismatch',
    );
    fs.mkdirSync(certbot, { recursive: true, mode: 0o700 });
    const certificateDirectory = manifest.seedDirectory(certbot);
    fs.mkdirSync(certificateLock, { mode: 0o700 });
    try {
      certificateOwner = manifest.seedDirectory(certificateLock, certificateDirectory.dev);
      requireValue(
        sameInode(certificateDirectory, manifest.seedDirectory(certbot)),
        'restore-directory-ownership-changed',
      );
    } catch (error) {
      throw new StorageError('restore-barrier-ownership-changed', true, { cause: error });
    }
    beforeCopy?.();
    fs.mkdirSync(path.join(srv, 'gitlab/data'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(ssl, { recursive: true, mode: 0o700 });
    const dataDirectory = manifest.seedDirectory(path.join(srv, 'gitlab/data'));
    const markerOwner = manifest.markRestore(srv);
    copy(runtime, path.join(source, 'srv'), srv, {
      exclude: manifest.restoreMarker,
    });
    copy(runtime, path.join(source, 'ssl'), ssl);
    copy(runtime, path.join(source, 'letsencrypt'), certbot, {
      exclude: certificateLockName,
    });
    const roots = { srv, ssl, letsencrypt: certbot };
    manifest.verifyRestoredPayload(record, roots);

    if (record.publication) {
      finalizing = true;
      finishManagedRestore(
        source,
        roots,
        record,
        record.publication,
        runtime,
        { certificate: certificateDirectory, data: dataDirectory, marker: markerOwner },
        releaseCertificate,
      );
    } else {
      manifest.finishRestore(source, srv, ssl, certbot, fs, record);
    }
  } catch (error) {
    failure =
      finalizing && !uncertainFailure(error)
        ? preserveStorageFailure(error, undefined, true)
        : error;
  } finally {
    if (!uncertainFailure(failure)) {
      try {
        if (certificateOwner) {
          manifest.seedDirectory(certbot);
          releaseCertificate(certbot);
        }

        releaseMedium?.();
      } catch (error) {
        failure = preserveStorageFailure(
          failure,
          new StorageError('restore-cleanup-failed', true, { cause: error }),
          true,
        );
      }
    }
  }

  if (failure !== undefined) {
    throw failure;
  }

  runtime.log('Ready. Install host TLS renewal integration before starting services.');
}
