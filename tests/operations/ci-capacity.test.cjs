'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { ManagedChildFailure } = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const { cleanupAuthority } = require('../../apps/bootstrapper/dist/modules/cleanup/authority');
const { checkCapacity, measureDockerStorage } = require('../../apps/bootstrapper/dist/modules/cleanup/capacity');

const gib = 1024 ** 3;
const context = {
  root: __dirname,
  projectId: '27',
  phase: 'pre',
  now: 0,
  retentionHours: 24,
  env: {
    CI_SERVER_URL: 'https://example.test',
    SYSTEM_CI_MIN_MEMORY_GIB: '0',
    SYSTEM_CI_MIN_WORKSPACE_GIB: '0',
    SYSTEM_CI_MIN_DOCKER_GIB: '40',
  },
};
const authority = cleanupAuthority(context.env);
const volume = 'system-ci-capacity-' + authority.slice(0, 24) + '-27';
const owner = volume + '|local|local|0|' + authority + '/27';
const validProbe = JSON.stringify({
  volume: String(80 * gib),
  snapshot: String(32 * gib),
  memory: 'MemAvailable: 1048576 kB\n',
});
const privateOutput = 'private-daemon-output';

function childFailure(kind, { status = null, uncertain = false } = {}) {
  return new ManagedChildFailure('docker', status, null, uncertain, privateOutput, kind, []);
}

function dockerFixture(steps) {
  const requests = [];
  return {
    requests,
    async run(binary, args, options) {
      assert.equal(binary, 'docker');
      const operation =
        args[0] === 'volume' ? 'volume-' + (args[1] === 'ls' ? 'list' : args[1]) : args[0];
      requests.push({ operation, args, options });
      assert.ok(options.timeout > 0 && options.timeout <= (operation === 'run' ? 120000 : 45000));
      assert.ok(options.maxBuffer <= 64 * 1024);
      const [expected, outcome] = steps.shift() || [];
      assert.equal(operation, expected, 'unexpected Docker request');

      if (typeof outcome === 'function') return outcome(args, options);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}

function verifyProbe(args, options) {
  assert.ok(args.includes('--rm'));
  assert.ok(args.includes('--read-only'));
  assert.ok(
    args.includes('type=volume,source=' + volume + ',target=/ci-storage,readonly,volume-nocopy'),
  );
  assert.equal(
    args.some((arg) => arg.includes('type=bind')),
    false,
  );
  assert.ok(args[args.indexOf('--network') + 1] === 'none');
  assert.ok(args.some((arg) => arg.includes('@sha256:')));
  assert.equal(args.at(-2), '-e');
  assert.match(args.at(-1), /statfsSync/);
  assert(!args.includes('--interactive'));
  assert.equal(options.input, undefined);
  assert(fs.statSync(path.dirname(args[args.indexOf('--cidfile') + 1])).isDirectory());
  return validProbe;
}

function assertDiagnostic(report, operation, failureKind) {
  assert.equal(report.ready, false);
  for (const verdict of [report.daemonMemory, report.dockerVolumes, report.dockerSnapshots]) {
    assert.equal(verdict.status, 'unverified');
    assert.equal(verdict.availableBytes, undefined);
    assert.deepEqual(verdict.diagnostic, { operation, failureKind });
  }
  assert.ok(!JSON.stringify(report).includes(privateOutput));
}

test('four parallel measurements of an existing owned volume require only one read per call before the probe', async () => {
  const calls = [];
  const process = {
    async run(binary, args, options) {
      assert.equal(binary, 'docker');
      calls.push(args);
      if (args[0] === 'volume') {
        assert.equal(args[1], 'inspect');
        assert.equal(args.at(-1), volume);
        return owner;
      }
      assert.equal(args[0], 'run');
      return verifyProbe(args, options);
    },
  };
  const lowerThreshold = {
    ...context,
    env: { ...context.env, SYSTEM_CI_MIN_DOCKER_GIB: '32' },
  };
  const reports = await Promise.all(
    [context, lowerThreshold, lowerThreshold, lowerThreshold].map((selected) =>
      checkCapacity(selected, 'platform', process),
    ),
  );
  assert.equal(calls.filter((args) => args[1] === 'inspect').length, 4);
  assert.equal(calls.filter((args) => args[0] === 'run').length, 4);
  for (const [index, report] of reports.entries()) {
    const requiredBytes = (index === 0 ? 40 : 32) * gib;
    assert.equal(report.memory.status, 'ready');
    assert.equal(report.workspace.status, 'ready');
    assert.deepEqual(report.dockerVolumes, {
      status: 'ready',
      availableBytes: 80 * gib,
      requiredBytes,
    });
    assert.deepEqual(report.dockerSnapshots, {
      status: index === 0 ? 'insufficient' : 'ready',
      availableBytes: 32 * gib,
      requiredBytes,
    });
    assert.equal(report.ready, index !== 0);
    assert.equal(report.daemonMemory.availableBytes, gib);
  }
});

test('positive absence may create once, and a competing creator is adopted only after exact readback', async () => {
  const absent = childFailure('nonzero-exit', { status: 1 });
  for (const [listed, creation] of [
    [volume, []],
    [
      '',
      [
        [
          'volume-create',
          (args) => {
            assert.deepEqual(args.slice(2), [
              '--driver',
              'local',
              '--label',
              'org.system-bootstrapper.capacity-owner=' + authority + '/27',
              volume,
            ]);
            return volume;
          },
        ],
      ],
    ],
    ['', [['volume-create', childFailure('timeout', { uncertain: true })]]],
  ]) {
    const steps = [
      ['volume-inspect', absent],
      [
        'volume-list',
        (args) => {
          assert.deepEqual(args.slice(2), [
            '--filter',
            'name=^' + volume + '$',
            '--format',
            '{{.Name}}',
          ]);
          return listed;
        },
      ],
      ...creation,
      ['volume-inspect', owner],
      ['run', verifyProbe],
    ];
    const fixture = dockerFixture(steps);
    const result = await measureDockerStorage(context, fixture);
    assert.deepEqual(result, { volumeAvailableBytes: 80 * gib, snapshotAvailableBytes: 32 * gib });
    assert.deepEqual(steps, []);
  }
});

test('wrong ownership, uncertain inspection and conflicting selection do not permit a mount', async () => {
  const absent = childFailure('nonzero-exit', { status: 1 });
  for (const [steps, operation, kind] of [
    [[['volume-inspect', owner.replace('|0|', '|1|')]], 'volume-inspect', 'ownership-unverified'],
    [[['volume-inspect', privateOutput]], 'volume-inspect', 'ownership-unverified'],
    [
      [['volume-inspect', childFailure('nonzero-exit', { status: 1, uncertain: true })]],
      'volume-inspect',
      'nonzero-exit',
    ],
    [
      [
        ['volume-inspect', absent],
        ['volume-list', volume + '\n' + privateOutput],
      ],
      'volume-list',
      'invalid-output',
    ],
    [
      [
        ['volume-inspect', absent],
        ['volume-list', volume],
        ['volume-inspect', privateOutput],
      ],
      'volume-inspect',
      'ownership-unverified',
    ],
    [
      [
        ['volume-inspect', absent],
        ['volume-list', ''],
        ['volume-create', volume],
        ['volume-inspect', privateOutput],
      ],
      'volume-inspect',
      'ownership-unverified',
    ],
  ]) {
    const fixture = dockerFixture(steps);
    const report = await checkCapacity(context, 'platform', fixture);
    assertDiagnostic(report, operation, kind);
    assert.equal(
      fixture.requests.some((row) => row.operation === 'run'),
      false,
    );
    assert.deepEqual(steps, []);
  }
});

test('reports the failed create without retrying when readback cannot confirm its outcome', async () => {
  const absent = childFailure('nonzero-exit', { status: 1 });
  const steps = [
    ['volume-inspect', absent],
    ['volume-list', ''],
    ['volume-create', childFailure('timeout', { uncertain: true })],
    ['volume-inspect', absent],
  ];
  const fixture = dockerFixture(steps);
  assertDiagnostic(await checkCapacity(context, 'platform', fixture), 'volume-create', 'timeout');
  assert.equal(fixture.requests.filter((row) => row.operation === 'volume-create').length, 1);
  assert.deepEqual(steps, []);
});

test('the original metadata deadline bounds the absence and readback path', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const steps = [
    [
      'volume-inspect',
      () => {
        elapsed = 45000;
        throw childFailure('nonzero-exit', { status: 1 });
      },
    ],
    [
      'volume-list',
      (_args, { timeout }) => {
        assert.equal(timeout, 45000);
        elapsed = 90000;
        return volume;
      },
    ],
  ];
  const fixture = dockerFixture(steps);
  assertDiagnostic(await checkCapacity(context, 'platform', fixture), 'volume-inspect', 'timeout');
  assert.deepEqual(
    fixture.requests.map(({ operation }) => operation),
    ['volume-inspect', 'volume-list'],
  );
  assert.deepEqual(steps, []);
});

test('the injected native probe reads the mounted volume, container overlay and daemon memory', async () => {
  const reads = [], phases = [];
  const fixture = dockerFixture([
    ['volume-inspect', owner],
    [
      'run',
      (args) => {
        let output;
        runInNewContext(args.at(-1), {
          require(name) {
            assert.equal(name, 'node:fs');
            return {
              statfsSync(path, options) {
                reads.push(path);
                assert.equal(options.bigint, true);
                return { bavail: path === '/ci-storage' ? 2n : -1n, bsize: 4096n };
              },
              readFileSync(path, encoding) {
                reads.push(path);
                assert.equal(encoding, 'utf8');
                return 'MemAvailable: 1048576 kB\n';
              },
            };
          },
          process: {
            stderr: { write: (value) => phases.push(value.trim()) },
            stdout: {
              write(value) {
                output = value;
              },
            },
          },
        });
        return output;
      },
    ],
  ]);
  const report = await checkCapacity(context, 'platform', fixture);
  assert.deepEqual(reads, ['/ci-storage', '/', '/proc/meminfo']);
  assert.deepEqual(phases, ['started', 'volume', 'snapshot', 'memory', 'reported']
    .map(phase => 'system-capacity-probe:' + phase));
  assert.equal(report.daemonMemory.availableBytes, gib);
  assert.equal(report.dockerVolumes.availableBytes, 8192);
  assert.deepEqual(report.dockerSnapshots.diagnostic, {
    operation: 'probe-read',
    failureKind: 'invalid-output',
  });
  assert.equal(report.ready, false);
});

test('failed and malformed probes use fixed diagnostics and preserve any valid independent measurements', async () => {
  for (const [error, kind] of [
    [childFailure('timeout', { uncertain: true }), 'timeout'],
    [childFailure('output-limit'), 'output-limit'],
    [new Error(privateOutput), 'process-failed'],
    [childFailure(privateOutput), 'process-failed'],
  ]) {
    const steps = [
      ['volume-inspect', owner],
      ['run', error],
    ];
    const fixture = dockerFixture(steps);
    assertDiagnostic(await checkCapacity(context, 'platform', fixture), 'probe-run', kind);
    assert.equal(fixture.requests.filter((row) => row.operation === 'run').length, 1);
    assert.deepEqual(steps, []);
  }

  for (const output of [privateOutput, 'null', '[]', '{}']) {
    const steps = [
      ['volume-inspect', owner],
      ['run', output],
    ];
    const zeroThreshold = {
      ...context,
      env: { ...context.env, SYSTEM_CI_MIN_DOCKER_GIB: '0' },
    };
    assertDiagnostic(
      await checkCapacity(zeroThreshold, 'platform', dockerFixture(steps)),
      'probe-read',
      'invalid-output',
    );
    assert.deepEqual(steps, []);
  }

  const partial = JSON.stringify({
    volume: String(80 * gib),
    snapshot: String(2 ** 53),
    memory: privateOutput,
  });
  const report = await checkCapacity(
    context,
    'platform',
    dockerFixture([
      ['volume-inspect', owner],
      ['run', partial],
    ]),
  );
  assert.equal(report.ready, false);
  assert.equal(report.dockerVolumes.status, 'ready');
  assert.deepEqual(report.daemonMemory.diagnostic, {
    operation: 'probe-read',
    failureKind: 'invalid-output',
  });
  assert.deepEqual(report.dockerSnapshots.diagnostic, {
    operation: 'probe-read',
    failureKind: 'invalid-output',
  });
  assert.ok(!JSON.stringify(report).includes(privateOutput));
});

test('a cancelled probe stays unverified, and an already cancelled or invalid selection performs no Docker work', async () => {
  const controller = new AbortController();
  const selected = { ...context, signal: controller.signal };
  const fixture = dockerFixture([
    ['volume-inspect', owner],
    [
      'run',
      () => {
        controller.abort(Error(privateOutput));
        return validProbe;
      },
    ],
  ]);
  assertDiagnostic(await checkCapacity(selected, 'platform', fixture), 'probe-run', 'cancelled');
  const noCall = dockerFixture([]);
  assertDiagnostic(await checkCapacity(selected, 'platform', noCall), 'selector', 'cancelled');
  assertDiagnostic(
    await checkCapacity({ ...context, projectId: privateOutput }, 'platform', noCall),
    'selector',
    'invalid-selector',
  );
  assertDiagnostic(
    await checkCapacity({ ...context, env: { CI_SERVER_URL: privateOutput } }, 'platform', noCall),
    'selector',
    'invalid-selector',
  );
  assert.deepEqual(noCall.requests, []);
  assert.deepEqual(
    await measureDockerStorage(context, dockerFixture([['volume-inspect', privateOutput]])),
    {},
  );
});


test('probe timeout retains only positive milestones and exact container events after auto-removal', async () => {
  const id = 'a'.repeat(64), foreign = 'b'.repeat(64);
  let cidfile;
  const fixture = dockerFixture([
    ['volume-inspect', owner],
    ['run', (args, options) => {
      verifyProbe(args, options);
      cidfile = args[args.indexOf('--cidfile') + 1];
      fs.writeFileSync(cidfile, id);
      options.output(Buffer.from('system-capacity-probe:reported\n'), 'stdout');
      options.output(Buffer.from('system-capacity-probe:start'), 'stderr');
      options.output(Buffer.from('ed\nsystem-capacity-probe:volume\nprivate-system-capacity-probe:snapshot\n'), 'stderr');
      options.output(Buffer.from('system-capacity-probe:memory'), 'stderr'); // Incomplete marker.
      throw childFailure('timeout', { uncertain: true });
    }],
    ['events', (args, options) => {
      assert(args.includes('container=' + id));
      assert(args.includes('type=container'));
      assert.equal(options.timeout, 3000);
      assert.equal(options.maxBuffer, 8192);
      return [
        'container|' + id + '|create',
        'container|' + id + '|start',
        'container|' + foreign + '|die',
        'container|' + id + '|die',
        'container|' + id + '|destroy',
        'image|' + id + '|die',
        'container|' + id + '|die|bogus',
        'container|' + id + '|private-daemon-output',
      ].join('\n');
    }],
  ]);
  const report = await checkCapacity(context, 'platform', fixture);
  assert.equal(report.ready, false);
  assert.deepEqual(report.daemonMemory.diagnostic, {
    operation: 'probe-run', failureKind: 'timeout',
    probe: { creationAcknowledged: true, milestone: 'volume', events: ['created', 'started', 'exited', 'removed'] },
  });
  const serialized = JSON.stringify(report);
  for (const detail of [id, foreign, cidfile, privateOutput]) assert(!serialized.includes(detail));
  assert(!fs.existsSync(path.dirname(cidfile)));
});

test('pre-create pull notice and event loss do not infer container state or authorize capacity', async () => {
  const pull = dockerFixture([
    ['volume-inspect', owner],
    ['run', (args, options) => {
      options.output(Buffer.from("Unable to find image '" + args.at(-3) + "' locally\n"), 'stderr');
      throw childFailure('timeout');
    }],
  ]);
  const pulling = await checkCapacity(context, 'isolated', pull);
  assert.deepEqual(pulling.dockerVolumes.diagnostic, {
    operation: 'probe-run', failureKind: 'timeout', probe: { pullRequested: true },
  });
  assert.equal(pull.requests.at(-1).operation, 'run');
  for (const evidence of ['', childFailure('timeout')]) {
    const fixture = dockerFixture([
      ['volume-inspect', owner],
      ['run', (args) => {
        fs.writeFileSync(args[args.indexOf('--cidfile') + 1], 'a'.repeat(64));
        throw childFailure('timeout');
      }],
      ['events', evidence],
    ]);
    const report = await checkCapacity(context, 'isolated', fixture);
    assert.equal(report.ready, false);
    assert.deepEqual(report.daemonMemory.diagnostic, {
      operation: 'probe-run', failureKind: 'timeout', probe: { creationAcknowledged: true },
    });
  }
});
