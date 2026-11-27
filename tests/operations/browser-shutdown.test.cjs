'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {BrowserSmokeService} = require('../../apps/bootstrapper/dist/modules/project-ci/browserSmoke.service');

test('browser cancellation awaits one close and retains the verification failure if close also fails', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-ownership-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const modulePath = path.join(root, 'node_modules/playwright/index.js');
  fs.mkdirSync(path.dirname(modulePath), { recursive: true });
  fs.writeFileSync(modulePath, 'module.exports = {};');
  const driver = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  const controller = new AbortController();
  const pageStarted = Promise.withResolvers();
  const pendingPage = Promise.withResolvers();
  const pendingClose = Promise.withResolvers();
  const operationError = new Error('page failed');
  const closeError = new Error('close failed');
  let closes = 0;
  driver.chromium = { launch: async () => ({
    newPage() { pageStarted.resolve(); return pendingPage.promise; },
    close() { closes++; return pendingClose.promise; },
  }) };
  let settled = false;
  const result = new BrowserSmokeService().run(root, { WIZARD_EVIDENCE_DIR: root }, controller.signal)
    .finally(() => { settled = true; });
  const checked = assert.rejects(result, error => {
    assert.equal(error.cause, operationError);
    assert.deepEqual(error.errors, [operationError, closeError]);
    return true;
  });
  await pageStarted.promise;
  controller.abort();
  pendingPage.reject(operationError);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(closes, 1);
  pendingClose.reject(closeError);
  await checked;
  assert.equal(closes, 1);
});
