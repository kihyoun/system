'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { moduleDeclarations } = require('../bootstrapper/backup-receiver-guest');

const version = '6.1.0-57-amd64';
const modules = '/lib/modules/' + version + '/kernel/drivers/virtio/';

test('offline SSH guest accepts Bookworm kmod separators, compressed modules and valid built-ins', () => {
  const output = 'insmod ' + modules + 'virtio_ring.ko \n' +
    '\tinsmod\t' + modules + 'virtio_pci.ko.xz\t\r\nbuiltin virtio-blk \r\n';
  assert.deepEqual(moduleDeclarations(output, version), [
    { name: 'virtio_ring', filename: modules + 'virtio_ring.ko' },
    { name: 'virtio_pci', filename: modules + 'virtio_pci.ko.xz' },
    { name: 'virtio_blk' },
  ]);
  assert.deepEqual(moduleDeclarations('builtin ext4\n', version), [{ name: 'ext4' }]);
});

test('offline SSH guest rejects other kernels, traversal, options and shell syntax in kmod output', () => {
  for (const row of [
    '', 'builtin', 'builtin ext4 option',
    'install /bin/sh -c true', 'insmod ' + modules + 'module.ko debug=1',
    'insmod ' + modules + '../virtio.ko', 'insmod ' + modules + 'foo;echo.ko',
    'insmod ' + modules + '`id`.ko', 'insmod ' + modules + '$(id).ko',
    'insmod ' + modules + 'foo*.ko', 'insmod ' + modules + 'foo|true.ko',
    'insmod ' + modules + 'foo.ko\0', 'insmod ' + modules + 'foo .ko',
    'insmod /tmp/virtio.ko', 'insmod /lib/modules/6.1.0-99-amd64/kernel/virtio.ko',
  ]) assert.throws(() => moduleDeclarations(row, version));
  assert.throws(() => moduleDeclarations('builtin ext4', '../../tmp'));
});
