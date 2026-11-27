import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ControllerLeaseService } from './controllerLease.service';
import { requireValue as ensure, writePrivate } from './install';
import { record } from '../release/sourceIdentity';
import { assertOperationActive } from './operationCancellation';

const copyLabel = 'org.system-bootstrapper.controller-copy';
const containerId = /^[a-f0-9]{64}$/;
const docker = ['docker', '--host=unix:///var/run/docker.sock'];
const transportSeconds = 30;
interface CopyHelper {
  name: string;
  owner: string;
  image?: string;
  id?: string;
  source?: string;
  destination?: string;
}

export function readCopyHelper(value: Record<string, unknown>): CopyHelper {
  const { name, owner, image, id, source, destination } = value;
  ensure(
    typeof name === 'string' &&
      /^system-controller-copy-[a-f0-9]{32}$/.test(name) &&
      owner === name &&
      (image === undefined
        ? id === undefined && source === undefined && destination === undefined
        : typeof image === 'string' &&
          /^sha256:[a-f0-9]{64}$/.test(image) &&
          (id === undefined || (typeof id === 'string' && containerId.test(id))) &&
          typeof source === 'string' &&
          path.isAbsolute(source) &&
          typeof destination === 'string' &&
          path.isAbsolute(destination)),
    'controller-checkpoint-helper-record-invalid',
  );
  return value as unknown as CopyHelper;
}

export function verifyCopyHelper(helper: CopyHelper, row: Record<string, unknown>): string {
  const id = row.Id;
  ensure(
    typeof id === 'string' &&
      containerId.test(id) &&
      (helper.id === undefined || helper.id === id) &&
      row.Name === '/' + helper.name &&
      record(record(row.Config).Labels)[copyLabel] === helper.owner,
    'checkpoint-helper-ownership-changed',
  );

  if (helper.image !== undefined) {
    ensure(
      row.Image === helper.image &&
        Array.isArray(row.Mounts) &&
        row.Mounts.length === 2 &&
        [
          { source: helper.source, target: '/source', writable: false },
          { source: helper.destination, target: '/destination', writable: true },
        ].every(({ source, target, writable }) =>
          (row.Mounts as unknown[])
            .map(record)
            .some(
              (mount) =>
                mount.Type === 'bind' &&
                mount.Source === source &&
                mount.Destination === target &&
                mount.RW === writable,
            ),
        ),
      'checkpoint-helper-image-or-mounts-changed',
    );
  }

  return id as string;
}

type Entry = {
  path: string;
  mode: number;
  uid: number;
  gid: number;
  type: string;
  target?: string;
  bytes?: number;
  sha256?: string;
};
const excluded = ['.gitlab-upgrade-lock', '.wizard.env.environments.lock'];
const hash = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
function fileHash(filename: string): string {
  const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const digest = crypto.createHash('sha256'),
      buffer = Buffer.alloc(1024 ** 2);
    let count: number;
    while ((count = fs.readSync(descriptor, buffer)) > 0) {
      digest.update(buffer.subarray(0, count));
    }
    return digest.digest('hex');
  } finally {
    fs.closeSync(descriptor);
  }
}
function barrier(directory: string): void {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}
/** Byte, ownership and mode inventory intentionally excludes volatile sockets and devices. */
export function controllerInventory(root: string): Entry[] {
  const entries: Entry[] = [];
  function walk(directory: string): void {
    for (const name of fs.readdirSync(directory).sort()) {
      const filename = path.join(directory, name),
        stat = fs.lstatSync(filename);

      if (stat.isDirectory() && excluded.includes(name)) {
        continue;
      }

      const common = {
        path: path.relative(root, filename),
        mode: stat.mode & 0o7777,
        uid: stat.uid,
        gid: stat.gid,
      };

      if (stat.isSymbolicLink()) {
        entries.push({ ...common, type: 'link', target: fs.readlinkSync(filename) });
      } else if (stat.isDirectory()) {
        entries.push({ ...common, type: 'directory' });
        walk(filename);
      } else if (stat.isFile()) {
        entries.push({ ...common, type: 'file', bytes: stat.size, sha256: fileHash(filename) });
      }
    }
  }
  walk(root);
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
export class ControllerCheckpointService {
  constructor(
    readonly lease: ControllerLeaseService,
    private readonly poll = () => sleep(1000),
  ) {}

  verify(checkpoint: string, expected: string): void {
    const filename = path.join(checkpoint, 'cold-checkpoint.json'),
      stat = fs.lstatSync(filename);
    ensure(
      stat.isFile() && !(stat.mode & 0o077) && stat.size <= 128 * 1024 ** 2,
      'private-controller-checkpoint-required',
    );
    const raw = fs.readFileSync(filename);
    ensure(
      /^[a-f0-9]{64}$/.test(expected) && hash(raw) === expected,
      'controller-cold-checkpoint-hash-mismatch',
    );
    const value = record(JSON.parse(raw.toString())),
      entries = record(value.entries);
    ensure(
      value.format === 'system-controller-cold-checkpoint-v1' &&
        Object.keys(entries).sort().join(',') === 'configuration,gitlab',
      'controller-cold-checkpoint-format-invalid',
    );
    for (const name of ['gitlab', 'configuration']) {
      const directory = path.join(checkpoint, name),
        stat = fs.lstatSync(directory);
      ensure(
        stat.isDirectory() && !stat.isSymbolicLink(),
        'controller-cold-checkpoint-directory-required',
      );
      ensure(
        equal(controllerInventory(directory), entries[name]),
        'controller-cold-checkpoint-content-mismatch',
      );
    }
  }

  async copy(
    root: string,
    checkpoint: string,
    image: string,
    signal?: AbortSignal,
  ): Promise<string> {
    ensure(
      path.isAbsolute(root) && path.isAbsolute(checkpoint) && /^sha256:[a-f0-9]{64}$/.test(image),
      'controller-checkpoint-inputs-required',
    );
    // A valid lease is required before taking even the first inventory.
    this.lease.guardFd;
    assertOperationActive(signal);
    const sources = ['gitlab', 'configuration'].map((name) => ({
      name,
      source: path.join(root, name),
    }));
    ensure(
      fs.realpathSync(checkpoint) === checkpoint &&
        sources.every(({ source }) => fs.realpathSync(source) === source),
      'controller-checkpoint-path-changed',
    );
    const initial = sources.map(({ source }) => controllerInventory(source));
    const size = initial.flat().reduce((sum, entry) => sum + (entry.bytes ?? 0), 0),
      space = fs.statfsSync(checkpoint);
    ensure(
      space.bavail * space.bsize > size * 1.25 + 100 * 1024 ** 2,
      'controller-cold-checkpoint-space-insufficient',
    );
    const entries: Record<string, Entry[]> = {};
    for (const [index, { name, source }] of sources.entries()) {
      const destination = path.join(checkpoint, name);
      fs.mkdirSync(destination, { mode: 0o700 });
      const before = initial[index],
        helper = 'system-controller-copy-' + crypto.randomUUID().replaceAll('-', '');
      const copy: CopyHelper = { name: helper, owner: helper, image, source, destination };
      const saveHelper = () =>
        writePrivate(
          path.join(checkpoint, 'copy-helper.json'),
          Buffer.from(JSON.stringify(copy) + '\n'),
        );
      const command = async (args: string[]) => {
        assertOperationActive(signal);
        return (await this.lease.command([...docker, ...args], transportSeconds)).toString().trim();
      };
      const inspect = async () => {
        const rows: unknown = JSON.parse(await command(['inspect', copy.id!]));
        ensure(Array.isArray(rows) && rows.length === 1, 'exact-container-inspection-required');
        const row = record(rows[0]);
        verifyCopyHelper(copy, row);
        return record(row.State);
      };

      // Record a unique name before contacting Docker and a full ID before giving
      // that container permission to start. Failed or interrupted requests leave
      // the receipt for explicit recovery under the same live-state barriers.
      saveHelper();
      const id = await command([
        'create',
        '--name',
        helper,
        '--label',
        copyLabel + '=' + helper,
        '--network',
        'none',
        '--read-only',
        '--user',
        '0',
        '--memory',
        '256m',
        '--cpus',
        '1',
        '--pids-limit',
        '64',
        '--mount',
        'type=bind,src=' + source + ',dst=/source,readonly',
        '--mount',
        'type=bind,src=' + destination + ',dst=/destination',
        '--entrypoint',
        'rsync',
        image,
        '-a',
        '--numeric-ids',
        '--no-specials',
        '--no-devices',
        '--fsync',
        ...excluded.map((name) => '--exclude=' + name),
        '/source/',
        '/destination/',
      ]);
      ensure(containerId.test(id), 'checkpoint-helper-identity-required');
      copy.id = id;
      saveHelper();
      const created = await inspect();
      ensure(
        created.Status === 'created' && created.Running === false,
        'controller-checkpoint-helper-start-state-invalid',
      );
      await command(['start', id]);

      // Bound each daemon query. Running is an ownership observation. It says
      // nothing about byte progress, which only the verified copy can prove.
      while (true) {
        const state = await inspect();
        ensure(
          state.OOMKilled === false &&
            state.Dead === false &&
            state.Paused === false &&
            state.Restarting === false,
          'controller-checkpoint-helper-state-invalid',
        );

        if (state.Status === 'exited' && state.Running === false) {
          ensure(state.ExitCode === 0, 'controller-checkpoint-copy-failed');
          break;
        }

        ensure(
          state.Status === 'running' && state.Running === true,
          'controller-checkpoint-helper-state-invalid',
        );
        await this.poll();
      }
      await command(['rm', id]);
      assertOperationActive(signal);
      const after = controllerInventory(source),
        copied = controllerInventory(destination);
      ensure(
        equal(before, after) && equal(before, copied),
        'controller-cold-checkpoint-content-mismatch',
      );
      entries[name] = copied;
      for (const entry of [...copied].reverse()) {
        if (entry.type === 'directory') {
          barrier(path.join(destination, entry.path));
        }
      }
      barrier(destination);
    }
    for (const directory of [
      checkpoint,
      path.dirname(checkpoint),
      path.dirname(path.dirname(checkpoint)),
    ]) {
      barrier(directory);
    }
    const raw = Buffer.from(
      JSON.stringify({
        format: 'system-controller-cold-checkpoint-v1',
        at: new Date().toISOString(),
        entries,
      }) + '\n',
    );
    ensure(raw.length <= 128 * 1024 ** 2, 'controller-checkpoint-size-limit');
    writePrivate(path.join(checkpoint, 'cold-checkpoint.json'), raw);
    const digest = hash(raw);
    this.verify(checkpoint, digest);
    return digest;
  }
}
function equal(left: unknown, right: unknown): boolean {
  // Object key order is not part of historical Python JSON receipt identity.
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => equal(value, right[index]));
  }

  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const a = left as Record<string, unknown>,
      b = right as Record<string, unknown>;
    return (
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]))
    );
  }

  return left === right;
}
