'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const {
  readSourceIdentity,
  verifyCheckout,
  wizardTreeEntry,
} = require('../../apps/bootstrapper/dist/modules/release/sourceIdentity');
const { sourceWizardPaths } = require('../../apps/bootstrapper/dist/common/runtime/sourceLayout');

function prepare(checkout, output, expected) {
  const execute = (binary, args, options = {}) => execFileSync(binary, args, {
    ...options,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const git = (...args) => execute('git', ['--no-replace-objects', ...args], { cwd: checkout });

  if (git('rev-parse', '--is-shallow-repository') !== 'false') {
    throw Error('Complete non-shallow shared System source required. Fetch the full Git history before preparation.');
  }

  try {
    const source = readSourceIdentity(expected);
    if (!source.sourceLayout) throw Error('Committed System Wizard tree required.');
    verifyCheckout(source, checkout, execute);
  } catch {
    throw Error('Exact committed shared System source required.');
  }

  const target = path.resolve(output, 'shared-source.bundle');
  if (fs.existsSync(target)) throw Error('Shared source bundle already exists.');
  git('bundle', 'create', target, 'HEAD');
  fs.chmodSync(target, 0o600);
  git('bundle', 'verify', target);
  return target;
}

function sourceProof(expected) {
  const source = readSourceIdentity(expected);
  if (!source.sourceLayout) throw Error('Committed System Wizard tree required.');
  return {
    source: source.sourceRevision,
    tree: source.sourceTree,
    wizardEntry: wizardTreeEntry(source),
    wizardPaths: sourceWizardPaths,
  };
}

// Runs inside the owned fixture controller. All values crossing the boundary
// are explicit inputs because the driver serializes this function for Node.
function push(input) {
  const { spawnSync } = require('node:child_process');
  const run = (args, env = {}) => {
    const result = spawnSync('git', ['--no-replace-objects', ...args], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) throw Error('system-beta-shared-source-identity-changed');
    return result.stdout.trim();
  };
  run(['clone', '--bare', '--', input.temporary + '.bundle', input.temporary]);
  const git = (...args) => run(['--git-dir', input.temporary, ...args]);

  if (
    git('rev-parse', 'HEAD^{commit}') !== input.source ||
    git('rev-parse', 'HEAD^{tree}') !== input.tree ||
    git('rev-parse', '--is-shallow-repository') !== 'false' ||
    git('ls-tree', 'HEAD', ...input.wizardPaths) !== input.wizardEntry
  ) {
    throw Error('system-beta-shared-source-identity-changed');
  }

  run(['--git-dir', input.temporary, 'push', '-o', 'ci.skip', '--', input.url, input.source + ':refs/heads/' + input.branch], {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + Buffer.from('oauth2:' + input.token).toString('base64'),
    GIT_TERMINAL_PROMPT: '0',
  });
}

module.exports = { prepare, sourceProof, push };
