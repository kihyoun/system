import { upgradeProcess, NativeUpgradeProcessFailure, type UpgradeProcess } from './nativeProcess';
import { upgradeCommandStage } from './commandFailurePolicy';
import { fileLock } from '../../common/runtime/fileLock';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Injectable, Inject } from '@nestjs/common';
import type { UpgradeSession } from './session';
import { childJournal, parseOwner, parseChild, type CommandOptions } from './types';
import { atomic, json } from './policy';

@Injectable()
export class UpgradeGuardianService {
  constructor(@Inject(upgradeProcess) private readonly process: UpgradeProcess) {}

  ownedRun(
    session: UpgradeSession,
    binary: string,
    args: string[],
    opts: CommandOptions = {},
  ): string {
    try {
      if (!session.owner) {
        return this.process.run(binary, args, opts);
      }

      const started = performance.now();
      this.assertChildSettled(session.state, session.owner.operation);
      const timeout = opts.timeout === null ? null : opts.timeout || 180000,
        allowance =
          opts.watchdogTimeout === undefined
            ? undefined
            : opts.watchdogTimeout - Math.floor(performance.now() - started),
        overhead = allowance === undefined ? 5000 : Math.min(5000, Math.floor(allowance / 2)),
        workerBudget =
          timeout === null ? null : Math.min(timeout, (allowance ?? Infinity) - overhead);

      if (workerBudget !== null && workerBudget < 1) {
        throw new NativeUpgradeProcessFailure({
          kind: 'timeout',
          exitCode: null,
          signal: null,
          systemCode: 'ETIMEDOUT',
        });
      }

      return this.process.run(
        process.execPath,
        [
          path.join(__dirname, 'childEntry.js'),
          'watchdog',
          path.join(session.state, '.gitlab-upgrade-lock'),
        ],
        {
          timeout: workerBudget === null ? null : workerBudget + overhead,
          detached: true,
          input: JSON.stringify({
            binary,
            args,
            timeout: workerBudget,
            cwd: opts.cwd,
            env: opts.env,
            input: opts.input,
          }),
        },
      );
    } catch (error) {
      if (!(error instanceof NativeUpgradeProcessFailure)) {
        throw error;
      }

      const stage = upgradeCommandStage(binary, args);
      throw Object.assign(Error(`upgrade-command-${stage}-${error.failureKind}`), {
        stage,
        failureKind: error.failureKind,
        exitCode: error.exitCode,
        signal: error.signal,
        ...(error.systemCode ? { systemCode: error.systemCode } : {}),
      });
    }
  }

  private transition(session: UpgradeSession, action: () => void): void {
    let release: () => void;
    try {
      // Share the stable inode with the native host coordinator. The durable
      // directory leases still cover execution after this short transition.
      release = fileLock(path.join(session.state, '.controller-host-guard.lock'));
    } catch (error) {
      throw Error('upgrade-operation-still-running', { cause: error });
    }

    try {
      action();
    } catch (error) {
      try {
        release();
      } catch {
        // Preserve the original ownership-transition failure.
      }

      throw error;
    }
    release();
  }

  lock(session: UpgradeSession, planSha256?: string): void {
    this.transition(session, () => this.acquire(session, planSha256));
  }

  private acquire(session: UpgradeSession, planSha256?: string): void {
    session.operation = crypto.randomBytes(16).toString('hex');
    session.held = [];
    const start = this.currentStart();
    session.owner = {
      format: 'system-gitlab-upgrade-lock-v1',
      operation: session.operation,
      pid: process.pid,
      start,
      planSha256,
    };
    const locks = [
      path.join(session.state, '.gitlab-upgrade-lock'),
      path.join(session.state, '.storage-operation-lock'),
      path.join(session.certbot, '.system-bootstrapper-certificate-lock'),
      path.join(session.state, '.projects.env/.wizard.env.environments.lock'),
    ];
    try {
      for (const lock of locks) {
        fs.mkdirSync(lock, { mode: 0o700 });
        session.held.push(lock);
        atomic(path.join(lock, 'upgrade-owner.json'), JSON.stringify(session.owner));
      }
    } catch (error) {
      try {
        this.release(session);
      } catch {
        // Retain any unresolved leases and preserve the lock acquisition failure.
      }

      throw error;
    }
  }

  updateOwner(session: UpgradeSession, checkpointSha256?: string): void {
    session.owner.checkpointSha256 = checkpointSha256;
    for (const lock of session.held) {
      atomic(path.join(lock, 'upgrade-owner.json'), JSON.stringify(session.owner));
    }
  }

  private currentStart(): string {
    const start = childJournal.stat(process.pid)?.start;

    if (!start || !/^\d+$/.test(start)) {
      throw Error('upgrade-operation-owner-identity-unavailable');
    }

    return start;
  }

  private assertChildSettled(state: string, operation: string): string | undefined {
    const file = path.join(state, '.gitlab-upgrade-lock/child.json');

    if (!fs.existsSync(file)) {
      return;
    }

    const child = parseChild(json(file));

    if (
      child.format !== 'system-gitlab-upgrade-child-v1' ||
      child.operation !== operation ||
      !Number.isSafeInteger(child.group) ||
      child.group < 1 ||
      !Number.isSafeInteger(child.watchdogPid) ||
      child.watchdogPid < 1 ||
      !/^\d+$/.test(child.watchdogStart) ||
      childJournal.activeGroup(child.group)
    ) {
      throw Error('upgrade-operation-child-still-running');
    }

    const watcher = childJournal.stat(child.watchdogPid);

    if (watcher && watcher.state !== 'Z' && watcher.start === child.watchdogStart) {
      throw Error('upgrade-operation-child-still-running');
    }

    return file;
  }

  unlock(session: UpgradeSession): void {
    this.transition(session, () => this.release(session));
  }

  private release(session: UpgradeSession): void {
    if (!session.held.length) {
      return;
    }

    const childFile = this.assertChildSettled(session.state, session.operation);

    const entries = [...session.held].reverse().map((directory) => {
      const file = path.join(directory, 'upgrade-owner.json');
      const hasOwner = fs.existsSync(file);

      if (hasOwner && json(file).operation !== session.operation) {
        throw Error('upgrade-lock-ownership-mismatch');
      }

      return { directory, file, hasOwner };
    });

    if (childFile) {
      fs.unlinkSync(childFile);
    }

    for (const { directory, file, hasOwner } of entries) {
      if (hasOwner) {
        fs.unlinkSync(file);
      }

      fs.rmdirSync(directory);
    }
    session.held = [];
  }

  adopt(session: UpgradeSession, expected: string, field: 'planSha256' | 'checkpointSha256'): void {
    this.transition(session, () => this.takeOwnership(session, expected, field));
  }

  private takeOwnership(
    session: UpgradeSession,
    expected: string,
    field: 'planSha256' | 'checkpointSha256',
  ): void {
    const root = path.join(session.state, '.gitlab-upgrade-lock');

    if (!fs.existsSync(root)) {
      this.acquire(session, field === 'planSha256' ? expected : undefined);

      if (field === 'checkpointSha256') {
        session.updateOwner(expected);
      }

      return;
    }

    const owner = parseOwner(json(path.join(root, 'upgrade-owner.json')));

    if (
      owner.format !== 'system-gitlab-upgrade-lock-v1' ||
      owner[field] !== expected ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid < 1 ||
      typeof owner.start !== 'string' ||
      !/^\d+$/.test(owner.start) ||
      !/^[a-f0-9]{32}$/.test(owner.operation || '')
    ) {
      throw Error('upgrade-interrupted-operation-requires-inspection');
    }

    this.assertOwnerStopped(owner);
    this.assertChildSettled(session.state, owner.operation);

    const held = [
      root,
      path.join(session.state, '.storage-operation-lock'),
      path.join(session.certbot, '.system-bootstrapper-certificate-lock'),
      path.join(session.state, '.projects.env/.wizard.env.environments.lock'),
    ];
    for (const lock of held.slice(1)) {
      const peer = parseOwner(json(path.join(lock, 'upgrade-owner.json')));

      if (
        peer.format !== owner.format ||
        peer.operation !== owner.operation ||
        !Number.isSafeInteger(peer.pid) ||
        peer.pid < 1 ||
        typeof peer.start !== 'string' ||
        !/^\d+$/.test(peer.start)
      ) {
        throw Error('upgrade-lock-ownership-mismatch');
      }

      this.assertOwnerStopped(peer);
    }
    session.operation = owner.operation;
    session.owner = owner;
    session.held = held;
    session.owner.pid = process.pid;
    session.owner.start = this.currentStart();
    for (const lock of session.held) {
      atomic(path.join(lock, 'upgrade-owner.json'), JSON.stringify(session.owner));
    }
  }

  private assertOwnerStopped(owner: { pid: number; start?: string }): void {
    const current = childJournal.stat(owner.pid);

    if (current && current.state !== 'Z' && current.start === owner.start) {
      throw Error('upgrade-operation-still-running');
    }
  }

  async quiesceFinished(session: UpgradeSession): Promise<void> {
    if (session.owner?.quiesceDeadline) {
      const remaining = session.owner.quiesceDeadline - childJournal.uptime();

      if (remaining > 0) {
        await session.sleep((remaining + 2) * 1000);
      }
    }
  }
}
