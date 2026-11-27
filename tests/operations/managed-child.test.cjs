'use strict';

const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const {
  ManagedChildFailure,
  ManagedChildProcess,
} = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { ProcessFailure } = require('../../apps/bootstrapper/dist/common/runtime/process');
const {
  OwnedProcessGroup,
  ProcessGroupIdentityChanged,
  processIdentity,
} = require('../../apps/bootstrapper/dist/common/runtime/processGroup');

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-child-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const runner = new ManagedChildProcess();
  const options = { cwd, env: process.env, timeout: null };
  const start = (script, args = [], extra = {}) =>
    runner.start(process.execPath, ['-e', script, ...args], { ...options, ...extra });
  return { cwd, options, runner, start };
}

async function waitFor(read) {
  const deadline = performance.now() + 5000;

  do {
    const value = read();
    if (value) {
      return value;
    }
    await delay(10);
  } while (performance.now() < deadline);

  assert.fail('fixture did not reach its ready state');
}

async function failure(operation, kind) {
  let observed;
  await assert.rejects(operation.result, (error) => {
    observed = error;
    return (
      error instanceof ProcessFailure &&
      error instanceof ManagedChildFailure &&
      error.failureKind === kind
    );
  });
  return observed;
}

function follow(operation) {
  const events = [];
  let completed = false;
  const subscription = operation.events$.subscribe({
    next: (event) => events.push(event),
    complete: () => {
      completed = true;
    },
  });
  return { events, subscription, completed: () => completed };
}

test(
  'one eager command supports concurrent and late observers without replaying activity',
  { timeout: 10000 },
  async (t) => {
    const { cwd, start } = fixture(t);
    const started = path.join(cwd, 'started');
    const release = path.join(cwd, 'release');
    const signal = new AbortController().signal;
    const chunks = [];
    const operation = start(
      `
    const fs = require('node:fs');
    const [started, release, secret] = process.argv.slice(1);
    fs.appendFileSync(started, 'started\\n');
    process.stdout.write(secret);
    process.stderr.write('private-stderr');
    const tick = setInterval(() => {
      if (fs.existsSync(release)) {
        clearInterval(tick);
        process.stdout.write(' complete');
      }
    }, 10);
  `,
      [started, release, 'private-argument'],
      { signal, output: (chunk) => chunks.push(chunk) },
    );
    t.after(() => operation.cancel());
    await waitFor(() => fs.existsSync(started));
    const first = follow(operation);
    await waitFor(() => chunks.length === 2);
    const late = follow(operation);
    assert.deepEqual(late.events, [{ type: 'state', state: 'running' }]);
    first.subscription.unsubscribe();
    assert.equal(first.subscription.closed, true);

    const concurrent = start('process.stdout.write("independent")');
    assert.equal(await concurrent.result, 'independent');
    assert.equal(getEventListeners(signal, 'abort').length, 1);
    fs.writeFileSync(release, '');
    assert.equal(await operation.result, 'private-argument complete');
    assert.equal(fs.readFileSync(started, 'utf8'), 'started\n');
    assert.equal(first.completed(), false);
    assert.equal(late.completed(), true);
    assert.equal(late.subscription.closed, true);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    assert(late.events.some((event) => event.type === 'activity' && event.stream === 'stdout'));
    for (const event of late.events.filter((event) => event.type === 'activity')) {
      assert.deepEqual(Object.keys(event).sort(), ['bytes', 'stream', 'type']);
      assert(event.bytes > 0);
    }
    assert(!JSON.stringify([...first.events, ...late.events]).includes('private'));
    for (let index = 0; index < 20; index++) {
      const replay = follow(operation);
      assert.deepEqual(replay.events, [{ type: 'state', state: 'completed' }]);
      assert(replay.completed());
      assert(replay.subscription.closed);
    }
    operation.cancel();
    assert.equal(await operation.result, 'private-argument complete');
  },
);

test('fast native exits retain group identity and release observers, descriptors and abort listeners across batches', async (t) => {
  const { options, runner } = fixture(t);
  const { signal } = new AbortController();
  await runner.run('/bin/true', [], { ...options, signal });
  const descriptors = () => fs.readdirSync('/proc/self/fd').length;
  const baseline = descriptors();
  for (let batch = 0; batch < 5; batch++) {
    const commands = Array.from({ length: 10 }, () => runner.start('/bin/true', [], { ...options, signal }));
    const observers = commands.map(command => {
      const detached = follow(command);
      detached.subscription.unsubscribe();
      return follow(command);
    });
    const results = await Promise.all(commands.map(command => command.result));
    assert(results.every(result => result === ''));
    assert(observers.every(observer => observer.completed() && observer.subscription.closed));
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    await waitFor(() => descriptors() <= baseline);
  }
});

test('opt-in output and termination settings reject invalid combinations before spawning', async (t) => {
  const { cwd, start } = fixture(t);
  const marker = path.join(cwd, 'started');
  const program = 'require("node:fs").writeFileSync(process.argv[1], "started");';

  for (const extra of [
    { termination: { graceMs: -1 } },
    { termination: { graceMs: 2_147_483_648 } },
    { termination: { confirmationMs: 0 } },
    { termination: { confirmationMs: 2001 } },
  ]) {
    const refused = await failure(start(program, [marker], extra), 'cleanup-failure');
    assert.equal(refused.spawned, false);
  }

  for (const extra of [
    { discardOutput: true, output() {} },
    { discardOutput: true, inherit: true },
    { stdoutToStderr: true },
  ]) {
    await assert.rejects(start(program, [marker], extra).result, /ambiguous-process-output/);
  }

  assert(!fs.existsSync(marker));
});

test('denied proc inspection stops the direct child and reports unconfirmed group cleanup', async (t) => {
  const { start } = fixture(t);
  const read = fs.readFileSync.bind(fs);
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && /^\/proc\/\d+\/stat$/.test(file)) {
      throw Object.assign(Error('private-proc-detail'), { code: 'EACCES' });
    }
    return read(file, ...args);
  });
  const nativeKill = process.kill.bind(process);
  const groupSignals = [];
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid < 0) {
      groupSignals.push({ pid, signal });
      return true;
    }
    return nativeKill(pid, signal);
  });
  const operation = start('setInterval(() => {}, 1000);');
  const error = await failure(operation, 'cleanup-failure');
  assert.equal(error.signal, 'SIGTERM');
  assert.deepEqual(error.cleanupFailures, [
    'group-identity-unavailable',
    'group-drain-unconfirmed',
  ]);
  assert.equal(error.spawned, true);
  assert.equal(error.terminationConfirmed(), false);
  assert.deepEqual(groupSignals, []);
  assert(!JSON.stringify([error, ...follow(operation).events]).includes('private'));
});

test('spawn failure, native exit status and a signal have safe distinct terminal causes', async (t) => {
  const { cwd, options, runner, start } = fixture(t);
  const missing = runner.start(path.join(cwd, 'private-executable'), ['private-args'], options);
  const missingFailure = await failure(missing, 'spawn-failure');
  assert.equal(missingFailure.spawned, false);
  assert.equal(missingFailure.terminationConfirmed(), true);
  assert.equal(missingFailure.uncertain, true);
  assert(!JSON.stringify(follow(missing).events).includes('private'));

  const refused = start('process.stderr.write("refusal\\nsecret"); process.exitCode = 9;', [], {
    controlledFailureCodes: { refusal: 'safe-refusal' },
  });
  const refusedFailure = await failure(refused, 'nonzero-exit');
  assert.equal(refusedFailure.spawned, true);
  assert.equal(refusedFailure.terminationConfirmed(), true);
  assert.equal(refusedFailure.status, 9);
  assert.equal(refusedFailure.uncertain, false);
  assert.equal(refusedFailure.controlledCode, 'safe-refusal');
  assert.deepEqual(follow(refused).events, [
    {
      type: 'state',
      state: 'failed',
      cause: 'nonzero-exit',
      status: 9,
      signal: null,
      uncertain: false,
      cleanupFailures: [],
    },
  ]);

  const signalled = start('process.kill(process.pid, "SIGKILL");');
  const signalledFailure = await failure(signalled, 'signal');
  assert.equal(signalledFailure.status, null);
  assert.equal(signalledFailure.signal, 'SIGKILL');
  assert.equal(signalledFailure.uncertain, true);
});

test(
  'pre-abort skips spawn and an active timeout and cancellation remain distinct',
  { timeout: 10000 },
  async (t) => {
    const { cwd, start } = fixture(t);
    const marker = path.join(cwd, 'unexpected');
    const preAborted = AbortSignal.abort(new Error('private-reason'));
    const skipped = start(
      'require("node:fs").writeFileSync(process.argv[1], "started");',
      [marker],
      { signal: preAborted },
    );
    assert.equal((await failure(skipped, 'cancelled')).signal, 'SIGTERM');
    assert(!fs.existsSync(marker));
    assert.equal(getEventListeners(preAborted, 'abort').length, 0);
    assert(!JSON.stringify(follow(skipped).events).includes('private'));

    const timeout = start('setInterval(() => {}, 1000);', [], { timeout: 100 });
    const timeoutEvents = follow(timeout);
    const controller = new AbortController();
    const cancelled = start('setInterval(() => {}, 1000);', [], { signal: controller.signal });
    const cancelledEvents = follow(cancelled);
    await waitFor(() => cancelledEvents.events.some((event) => event.state === 'running'));
    controller.abort(new Error('private-reason'));
    cancelled.cancel();
    await Promise.all([failure(timeout, 'timeout'), failure(cancelled, 'cancelled')]);
    assert.deepEqual(
      timeoutEvents.events
        .filter((event) => event.state === 'stopping')
        .map((event) => event.cause),
      ['timeout'],
    );
    assert.deepEqual(
      cancelledEvents.events
        .filter((event) => event.state === 'stopping')
        .map((event) => event.cause),
      ['cancelled'],
    );
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  },
);

test('synchronous observer cancellation preserves event order for other observers', async (t) => {
  const { start } = fixture(t);
  const operation = start('setInterval(() => {}, 1000);');
  operation.events$.subscribe((event) => {
    if (event.state === 'running') {
      operation.cancel();
    }
  });
  const other = follow(operation);
  await failure(operation, 'cancelled');
  assert.deepEqual(
    other.events.map((event) => event.state),
    ['starting', 'running', 'stopping', 'failed'],
  );
  assert(other.completed());
});

test(
  'bounded diagnostics distinguish overflow and a throwing output callback',
  { timeout: 10000 },
  async (t) => {
    const { start } = fixture(t);
    const lengths = [];
    const overflow = start(
      `
    process.stdout.write('ok');
    setTimeout(() => process.stderr.write('private-overflow'.repeat(256)), 80);
    setInterval(() => {}, 1000);
  `,
      [],
      { maxBuffer: 8, output: (chunk) => lengths.push(chunk.length) },
    );
    const overflowEvents = follow(overflow);
    await failure(overflow, 'output-limit');
    assert.deepEqual(lengths, [2]);
    assert(!JSON.stringify(overflowEvents.events).includes('private'));

    let calls = 0;
    const throwing = start(
      'process.stderr.write("private-stderr"); setInterval(() => {}, 1000);',
      [],
      {
        output: () => {
          calls++;
          throw Error('private-callback-failure');
        },
      },
    );
    const throwingFailure = await failure(throwing, 'output-handler');
    assert.equal(calls, 1);
    assert(!JSON.stringify(throwingFailure).includes('private'));
  },
);

const descendantScript = `
  const fs = require('node:fs');
  const [marker, ignore] = process.argv.slice(1);
  if (ignore === 'true') {
    process.on('SIGTERM', () => {});
  }
  fs.writeFileSync(marker, String(process.pid));
  setInterval(() => {}, 1000);
`;

const leaderScript = `
  const fs = require('node:fs');
  const { spawn } = require('node:child_process');
  const [program, marker, ignore, stdio, trigger, exit] = process.argv.slice(1);
  spawn(process.execPath, ['-e', program, marker, ignore], { stdio });
  if (trigger === 'signal') {
    process.on('SIGTERM', () => process.exit(Number(exit)));
  } else {
    setInterval(() => {
      if (fs.existsSync(trigger)) {
        process.exit(Number(exit));
      }
    }, 10);
  }
  setInterval(() => {}, 1000);
`;

async function tree(t, { stdio, trigger, exit = 0, ignore = false, inherited = false }) {
  const { cwd, start } = fixture(t);
  const marker = path.join(cwd, 'descendant');
  const release = path.join(cwd, 'release');
  const operation = start(
    leaderScript,
    [
      descendantScript,
      marker,
      String(ignore),
      stdio,
      trigger === 'signal' ? trigger : release,
      String(exit),
    ],
    { inheritGroup: inherited },
  );
  t.after(() => operation.cancel());
  const pid = await waitFor(() => fs.existsSync(marker) && Number(fs.readFileSync(marker, 'utf8')));
  const identity = processIdentity(pid);
  assert(identity);
  const killDescendant = () => {
    if (live(pid) && processIdentity(pid)?.start === identity.start) {
      process.kill(pid, 'SIGKILL');
    }
  };
  t.after(killDescendant);
  return { operation, pid, identity, release: () => fs.writeFileSync(release, ''), killDescendant };
}

function live(pid) {
  const state = processIdentity(pid)?.state;
  return state !== undefined && state !== 'Z' && state !== 'X';
}

test(
  'an early leader exit drains surviving descendants with or without inherited pipes',
  { timeout: 16000 },
  async (t) => {
    await Promise.all(
      ['ignore', 'inherit'].map(async (stdio) => {
        const instance = await tree(t, { stdio, ignore: true });
        instance.release();
        const error = await failure(instance.operation, 'descendants');
        assert.equal(error.status, 0);
        assert.deepEqual(error.cleanupFailures, []);
        assert.equal(
          live(instance.pid),
          false,
          'the result waits for verified descendant termination',
        );
      }),
    );
  },
);

test(
  'cancellation escalates the entire group after the leader exits on TERM',
  { timeout: 14000 },
  async (t) => {
    const instance = await tree(t, { stdio: 'inherit', trigger: 'signal', ignore: true });
    instance.operation.cancel();
    const error = await failure(instance.operation, 'cancelled');
    assert.equal(error.status, 0);
    assert.deepEqual(error.cleanupFailures, []);
    assert.equal(live(instance.pid), false);
  },
);

test(
  'signal cleanup failure preserves the primary native status and sanitizes diagnostics',
  { timeout: 10000 },
  async (t) => {
    const instance = await tree(t, { stdio: 'ignore', exit: 7 });
    const originalKill = process.kill.bind(process);
    t.mock.method(process, 'kill', (pid, signal) => {
      const result = originalKill(pid, signal);
      if (pid === -instance.identity.group && signal === 'SIGTERM') {
        throw Object.assign(Error('private-cleanup-detail'), { code: 'EIO' });
      }
      return result;
    });
    instance.release();
    const error = await failure(instance.operation, 'nonzero-exit');
    assert.equal(error.status, 7);
    assert.equal(error.uncertain, true);
    assert.deepEqual(error.cleanupFailures, ['signal-failed']);
    assert(!JSON.stringify([error, ...follow(instance.operation).events]).includes('private'));
    assert.equal(live(instance.pid), false);
  },
);

test(
  'an inherited group leaves group reconciliation to the supervisor and bounds local pipe drain',
  { timeout: 10000 },
  async (t) => {
    const instance = await tree(t, { stdio: 'inherit', trigger: 'signal', inherited: true });
    assert.equal(instance.identity.group, processIdentity(process.pid).group);
    const originalKill = process.kill.bind(process);
    const groupSignals = [];
    t.mock.method(process, 'kill', (pid, signal) => {
      if (pid < 0) {
        groupSignals.push({ pid, signal });
        return true;
      }
      return originalKill(pid, signal);
    });
    instance.operation.cancel();
    const error = await failure(instance.operation, 'cancelled');
    assert.equal(error.status, 0);
    assert.deepEqual(error.cleanupFailures, ['stdio-drain-unconfirmed']);
    assert.deepEqual(groupSignals, []);
    assert(live(instance.pid));
    instance.killDescendant();
  },
);

test('group signaling rejects a reused leader and lost member identity continuity', (t) => {
  const group = 400;
  const leader = `400 (replacement) S 1 400 400 ${Array(15).fill(0).join(' ')} 300 0`;
  let currentLeader = leader;
  let member = 501;
  const row = (pid) => `${pid} (member) S 1 400 400 ${Array(15).fill(0).join(' ')} 150 0`;
  t.mock.method(fs, 'readdirSync', () => [String(member)]);
  t.mock.method(fs, 'readFileSync', (file) => {
    if (currentLeader && file === '/proc/400/stat') {
      return currentLeader;
    }
    if (file === '/proc/' + member + '/stat') {
      return row(member);
    }
    throw Object.assign(Error('exited'), { code: 'ENOENT' });
  });
  const observedSignals = [];
  t.mock.method(process, 'kill', (pid, signal) => {
    if (signal !== 0) {
      observedSignals.push({ pid, signal });
    }
    return true;
  });
  const owned = new OwnedProcessGroup(group, '100');
  assert.throws(() => owned.signal('SIGTERM'), ProcessGroupIdentityChanged);
  currentLeader = undefined;
  assert.equal(owned.active(), true);
  member = 502;
  assert.throws(() => owned.signal('SIGKILL'), ProcessGroupIdentityChanged);
  assert.deepEqual(observedSignals, []);
});

test('a timed-out binary output sink has a bounded independent settlement result', { timeout: 10000 }, async t => {
  const { start } = fixture(t);
  let outputSignal;
  const started = performance.now();
  const active = start('process.stdout.write("binary fixture")', [], {
    timeout: 250,
    streamStdout(_source, signal) {
      outputSignal = signal;
      return new Promise(() => {});
    },
  });
  const error = await failure(active, 'timeout');
  assert(outputSignal.aborted);
  assert(error.cleanupFailures.includes('output-drain-unconfirmed'));
  assert(error.terminationConfirmed());
  assert(performance.now() - started < 7500);
});
