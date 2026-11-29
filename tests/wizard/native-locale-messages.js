'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {validate} = require('../../apps/bootstrapper/dist/modules/source-preparation/wizardSource.service');
const root = path.resolve(__dirname, '../..');
const cataloguePath = 'src/i18n/nativeOperationMessages.ts';
const args = process.argv.slice(2);
assert(args.length === 0 || args.length === 2 && args[0] === '--catalog', 'Use no arguments for the pinned snapshot, or --catalog FILE for an explicit local source check.');
const contents = args.length ? fs.readFileSync(path.resolve(args[1]), 'utf8') : (() => {
  const snapshot = validate(JSON.parse(fs.readFileSync(path.join(root, 'assets/wizard-source/snapshot.json'), 'utf8')));
  const file = snapshot.files.find(file => file.path === cataloguePath);
  assert(file, 'The pinned Wizard snapshot must contain the actual native operation message catalogue.');
  return Buffer.from(file.content, 'base64').toString('utf8');
})();
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-locale-messages-'));
try {
  const file = path.join(directory, 'nativeOperationMessages.mts');
  fs.writeFileSync(file, contents);
  const {nativeOperationGerman, nativeOperationKorean} = require(file);
  const messagesIn = filename => {
    const source = fs.readFileSync(path.join(root, filename), 'utf8');
    // Fixed public sentences, extracted from native producers rather than copied
    // fixture keys. Dynamic diagnostics and operator values are not translated.
    return [...source.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map(match => match[1])
      .filter(value => /^[A-Z]/.test(value) && value.includes(' ') && value.endsWith('.'));
  };
  const messages = new Set();
  for (const filename of [
    'apps/bootstrapper/src/modules/project-workflow/previewSetup.ts',
    'apps/bootstrapper/src/modules/project-workflow/systemBetaSetup.ts',
    'apps/bootstrapper/src/modules/project-lifecycle/previewSettings.ts',
    'apps/bootstrapper/src/modules/project-lifecycle/sourceTransfer.service.ts',
    'apps/bootstrapper/src/modules/gitlab-provision/previewSetup.service.ts',
    'apps/bootstrapper/src/modules/gitlab-provision/previewEvidence.ts',
    'apps/bootstrapper/src/modules/project-lifecycle/previewProducers.ts',
    'apps/bootstrapper/src/modules/project-lifecycle/adoptionSession.ts',
    'apps/bootstrapper/src/modules/project-lifecycle/sourcePrimaryBinding.ts',
    'apps/bootstrapper/src/modules/wizard-environments/settings.ts',
    'apps/bootstrapper/src/modules/wizard-environments/contextPolicy.ts',
    'apps/bootstrapper/src/modules/wizard-environments/environmentContext.service.ts',
    'apps/bootstrapper/src/modules/wizard-environments/environmentStore.service.ts',
    'apps/bootstrapper/src/modules/wizard-environments/environmentPreflight.service.ts',
    'apps/bootstrapper/src/modules/wizard-environments/wizardEnvironmentWorkflow.service.ts',
    'apps/bootstrapper/src/modules/wizard-environments/nativeEnvironment.adapter.ts'
  ]) {
    const extracted = messagesIn(filename);
    assert(extracted.length >= 2, 'No native public messages extracted from ' + filename);
    for (const message of extracted) messages.add(message);
  }
  // Public API messages can move between native Nest modules without changing
  // the Wizard translation contract. Read their actual producers recursively.
  const syncSources = fs.readdirSync(path.join(root, 'apps/bootstrapper/src/api'), {recursive: true})
    .filter(filename => filename.endsWith('.ts'))
    .map(filename => 'apps/bootstrapper/src/api/' + filename);
  const api = syncSources.flatMap(messagesIn);
  for (const prefix of ['A GitLab upgrade is in progress.', 'A backup or recovery operation is in progress.',
    'Wait for the current platform operation to finish.', 'Development preview setup status is unavailable.']) {
    const message = api.find(value => value.startsWith(prefix));
    assert(message, 'Native API fixture disappeared: ' + prefix);
    messages.add(message);
  }
  const environments = fs.readFileSync(path.join(root, 'apps/bootstrapper/src/modules/wizard-environments/environmentPreflight.service.ts'), 'utf8');
  const dynamic = /throw new Error\(\s*'([^'\n]+)'\s*\+\s*name\s*\+\s*'([^'\n]+)'\s*,?\s*\)/.exec(environments);
  assert(dynamic, 'Native exact-host certificate diagnostic changed.');
  for (const name of ['review', 'beta']) messages.add(dynamic[1] + name + dynamic[2]);
  for (const message of messages) {
    assert(nativeOperationGerman[message] && nativeOperationGerman[message] !== message, 'Missing German native message: ' + message);
    assert(nativeOperationKorean[message] && /[가-힣]/.test(nativeOperationKorean[message]), 'Missing Korean native message: ' + message);
  }
  assert.deepEqual(Object.keys(nativeOperationGerman).sort(), Object.keys(nativeOperationKorean).sort());
  console.log('PASS native preview public messages from actual Sync/Nest producers and the Wizard catalogue: ' + messages.size + ' messages.');
} finally { fs.rmSync(directory, {recursive: true, force: true}); }
