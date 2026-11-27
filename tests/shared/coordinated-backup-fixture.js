'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { crc32 } = require('node:zlib');
const checksum = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const date = '2026-01-01T00:00:00.000Z';

function zip(entries) {
  const content = [];
  const directory = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(value);
    const local = Buffer.alloc(30);
    const central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    local.copy(central, 16, 14, 26);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    content.push(local, filename, bytes);
    directory.push(central, filename);
    offset += local.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...content, central, end]);
}

function pairedZip(association, environment) {
  const recovery = { format: 'system-configuration-recovery-v1', seed: association };
  return zip([
    ['bootstrapper.json', JSON.stringify({ recovery })],
    ['recovery.json', JSON.stringify(recovery)],
    ['RECOVERY.md', 'Recovery instructions'],
    ...environment,
  ]);
}

function exportFixture(input, output) {
  const capture = JSON.parse(fs.readFileSync(input));
  const environment = [
    ['.docker.env', capture.main.data],
    ...capture.projects.map((file) => ['.projects.env/' + file.filename, file.data]),
  ];
  fs.writeFileSync(output, pairedZip(capture.seedAssociation, environment), { mode: 0o600 });
}

function readyFixture(id, options = {}) {
  const {
    generation = 'fixture',
    manifestSha256 = 'a'.repeat(64),
    completedAt = date,
    retention,
  } = options;
  const environment = [['.docker.env', 'fixture live settings']];
  const seed = {
    generation,
    manifest: `snapshots/${generation}/manifest.json`,
    completedAt,
    manifestSha256,
    gitlabImage: 'gitlab/test:1',
    gitlabImageId: 'sha256:' + 'b'.repeat(64),
  };
  const association = {
    format: 'system-backup-pair-v1',
    status: 'matched-completed-seed',
    verified: true,
    operation: id,
    ...seed,
    capturedAt: date,
    configurationFiles: environment.map(([filename, data]) => ({ filename, sha256: checksum(data) })),
  };
  const bytes = pairedZip(association, environment);
  const status = {
    format: 'system-coordinated-backup-v1',
    id,
    state: 'ready',
    phase: 'awaiting-download',
    startedAt: date,
    completedAt,
    seed: { ...seed, status: 'completed', location: '/backup/snapshots/' + generation },
    configuration: { status: 'ready', filename: 'bootstrapper.zip', sha256: checksum(bytes) },
    ...(retention ? { retention, pairAvailability: 'available' } : {}),
  };
  return { status, bytes, association, environment };
}

module.exports = { checksum, pairedZip, exportFixture, readyFixture };
