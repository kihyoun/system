'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const YAML = require('../../apps/bootstrapper/node_modules/yaml');
const root = path.resolve(__dirname, '../..');
const text = fs.readFileSync(path.join(root, '.gitlab-ci.yml'));
assert.equal(text[807], 36, 'Cube opening');
assert.equal(crypto.createHash('md5').update(text.subarray(0, 1184)).digest('hex'), 'bd4a8426355824593a5e21ad759830c1');
const document = YAML.parseDocument(text.toString(), {uniqueKeys: true, version: '1.1', merge: true});
assert.deepEqual(document.errors, [], 'CI YAML must parse without duplicate keys or unsupported tags');
const config = document.toJS({maxAliasCount: 1000});
const jobs = Object.fromEntries(Object.entries(config).filter(([name, job]) => !name.startsWith('.') && (job?.script || job?.extends)).map(([name, job]) => {
  assert(!job.extends || typeof job.extends === 'string', 'Expand the fixture adapter for multiple extends');
  assert(!job.extends || config[job.extends], 'Unknown inherited job');
  const inherited = job.extends ? config[job.extends] : {};
  return [name, {...inherited, ...job, variables: {...inherited.variables, ...job.variables}}];
}));

// GitLab changes:regexp uses Ruby anchors. JS $ also accepts final newlines,
// so translating \z to $ would silently put newline paths in the light lane.
// Support the grammar used by this repository and reject additions until their
// native semantics are represented; never silently approximate Ruby syntax.
function rubyRegexp(pattern) {
  assert.equal(typeof pattern, 'string');
  assert(!/\(\?(?![:!=])|\[[:.]|&&|[{}]|\*\+|\+\+|\?\+/.test(pattern), 'Unsupported Ruby regexp construct');
  let output = '', inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (pattern.startsWith('[\\s\\S]', index)) { output += '[\\s\\S]'; index += 5; continue; }
    if (character === '\\') {
      const escaped = pattern[++index];
      assert(escaped && /[Azrn.\/[\]{}()+*?^$|\\-]/.test(escaped), 'Unsupported Ruby regexp escape');
      if (escaped === 'A' || escaped === 'z') {
        assert(!inClass, 'Absolute anchors inside character classes are unsupported');
        output += escaped === 'A' ? '(?<![\\s\\S])' : '(?![\\s\\S])';
      } else output += '\\' + escaped;
    } else if (character === '[') { assert(!inClass, 'Nested Ruby character class unsupported'); inClass = true; output += character; }
    else if (character === ']') { assert(inClass, 'Unbalanced character class'); inClass = false; output += character; }
    else if (!inClass && character === '^') output += '(?:(?<![\\s\\S])|(?<=\\n))';
    else if (!inClass && character === '$') output += '(?=\\n|(?![\\s\\S]))';
    else if (!inClass && character === '.') output += '[^\\n]';
    else output += character;
  }
  assert(!inClass, 'Unclosed character class');
  return new RegExp(output);
}
assert(rubyRegexp('\\Aguide\\z').test('guide'));
for (const value of ['guide\n', '\nguide', 'guide\r', 'guide\u2028']) assert(!rubyRegexp('\\Aguide\\z').test(value));
assert(rubyRegexp('^guide$').test('before\nguide\nafter'));
assert(!rubyRegexp('^guide$').test('before\rguide\rafter'));
for (const pattern of ['\\Z', '\\K', '(?i)guide', '(?<=x)y', '(a)\\1', '[[:alpha:]]']) assert.throws(() => rubyRegexp(pattern));
function condition(expression, environment) {
  return expression.split('&&').map(term => {
    const regex = /^\s*\$([A-Z_]+) =~ \/(.*)\/\s*$/.exec(term);
    if (regex) { const compiled = rubyRegexp(regex[2]); return () => compiled.test(environment[regex[1]] ?? ''); }
    const match = /^\s*\$([A-Z_]+) == (?:\$([A-Z_]+)|"([^"]*)"|(null))\s*$/.exec(term);
    assert(match, 'Unknown CI condition syntax: ' + term);
    return () => (environment[match[1]] ?? null) === (match[2] ? environment[match[2]] ?? null : match[4] ? null : match[3]);
  }).every(evaluate => evaluate());
}
const baseline = {CI_PIPELINE_SOURCE: 'merge_request_event', CI_DEFAULT_BRANCH: 'master', GITHUB_BACKUP_ENABLED: 'true', CI_COMMIT_REF_PROTECTED: 'false'};
function select(paths, environment = baseline, changesAvailable = true) {
  return Object.entries(jobs).flatMap(([name, job]) => {
    const rule = job.rules.find(item => {
      if (item.if && !condition(item.if, environment)) return false;
      if (!item.changes || !changesAvailable || paths.length > 50000) return true;
      assert.deepEqual(Object.keys(item.changes), ['regexp'], 'Unsupported native change selector');
      assert(item.changes.regexp.length <= 255, 'Rule exceeds native length limit');
      const regex = rubyRegexp(item.changes.regexp);
      return paths.some(file => regex.test(file));
    });
    return rule && rule.when !== 'never' ? [name] : [];
  }).sort();
}
const full = ['prepare:wizard-source', 'test:codeql', 'test:isolated', 'test:candidate-image', 'test:wizard-browser', 'test:platform-candidate', 'test:npm-package', 'build'];
const light = ['check:documentation'], runtime = [...light, ...full], beta = ['deploy:wizard-beta', 'stop:wizard-beta'];
const push = {...baseline, CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'master', CI_COMMIT_REF_PROTECTED: 'true'};
const hub = {...push, DOCKERHUB_PUBLISH_ENABLED: 'true'};
const publication = {...hub, GITHUB_RELEASE_PUBLISH_ENABLED: 'true'};
const renovate = {...publication, CI_PIPELINE_SOURCE: 'schedule', RENOVATE_ENABLED: 'true', WIZARD_GITHUB_SOURCE_PUBLISH_ENABLED: 'true'};
const review = {...baseline, SYSTEM_REVIEW_ENABLED: 'true', CI_PROJECT_ID: '42', CI_MERGE_REQUEST_SOURCE_PROJECT_ID: '42'};
const betaMR = {
  ...review,
  CI_MERGE_REQUEST_PROJECT_ID: '42',
  CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'master',
  CI_MERGE_REQUEST_EVENT_TYPE: 'detached',
};
const cases = [];
// Real Git rename/deletion parsing is already covered by check-documentation.js.
// Here both sides are explicit inputs to the actual YAML selection contract.
for (const [name, paths] of [
  ['AGENTS', ['AGENTS.md']], ['root guides', ['README.md', 'Prepare-Host.md']],
  ['guides and images', ['docs/HANDBOOK.md', 'docs/images/new.png']], ['empty MR', []], ['documentation deletion', ['README.md']],
]) cases.push([name, paths, light]);
for (const [name, paths] of [
  ['mixed changes', ['README.md', 'system/start.js']], ['unknown location', ['future-component/new-format.xyz']],
  ['CI configuration', ['.gitlab-ci.yml']], ['CI helper', ['apps/bootstrapper/src/modules/ci/documentationPolicy.ts']], ['test guide', ['tests/README.md']],
  ['infrastructure', ['apps/bootstrapper/Dockerfile.runtime', 'infrastructure/system/docker-compose.yml']], ['submodule configuration', ['.gitmodules']], ['Wizard tree', ['apps/wizard']],
  ['code within docs', ['docs/execute.sh']], ['newline root path', ['README.md\nsystem/start.js']], ['newline docs path', ['docs/guide\nexecute.md']],
  ['trailing newline', ['README.md\n']], ['case mismatch', ['readme.md']], ['suffixed guide', ['README.md.js']],
  ['Wizard code', ['wizard/src/index.tsx']], ['operations code', ['apps/bootstrapper/src/cli/main.ts']],
  ['rename code to docs', ['runtime.js', 'docs/moved.md']], ['rename docs to code', ['docs/moved.md', 'runtime.js']], ['runtime deletion', ['runtime.js']],
]) cases.push([name, paths, runtime]);
cases.push(
  ['comparison limit', Array(50001).fill('README.md'), runtime],
  ['protected docs push', ['AGENTS.md'], [...light, 'deploy:github'], push],
  ['protected runtime push', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [...runtime, ...beta, 'deploy:github'], push],
  ['disabled mirror', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [...runtime, ...beta], {...push, GITHUB_BACKUP_ENABLED: 'false'}],
  ['public image push', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [...runtime, ...beta, 'deploy:github', 'deploy:dockerhub'], hub],
  ['docs cannot publish images', ['README.md'], [...light, 'deploy:github'], hub],
  ['MR cannot publish', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], runtime, {...baseline, DOCKERHUB_PUBLISH_ENABLED: 'true', CI_COMMIT_REF_PROTECTED: 'true'}],
  ['retired Review selector', ['wizard/src/index.tsx'], runtime, review],
  ['same-project MR Beta', ['apps/wizard/src/App.tsx'], [...runtime, ...beta], betaMR],
  ['docs-only MR cannot deploy Beta', ['docs/HANDBOOK.md'], light, betaMR],
  ['fork MR cannot deploy Beta', ['apps/wizard/src/App.tsx'], runtime, {...betaMR, CI_MERGE_REQUEST_SOURCE_PROJECT_ID: '43'}],
  ['fork CI cannot deploy target Beta', ['apps/wizard/src/App.tsx'], runtime, {...betaMR, CI_MERGE_REQUEST_PROJECT_ID: '43'}],
  ['other target branch cannot deploy Beta', ['apps/wizard/src/App.tsx'], runtime, {...betaMR, CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'release'}],
  ['merged-results pipeline cannot deploy Beta', ['apps/wizard/src/App.tsx'], runtime, {...betaMR, CI_MERGE_REQUEST_EVENT_TYPE: 'merged_result'}],
  ['merge train cannot deploy Beta', ['apps/wizard/src/App.tsx'], runtime, {...betaMR, CI_MERGE_REQUEST_EVENT_TYPE: 'merge_train'}],
  ['MR Beta cannot publish artifacts', ['apps/wizard/src/App.tsx'], [...runtime, ...beta], {
    ...betaMR, DOCKERHUB_PUBLISH_ENABLED: 'true', GITHUB_RELEASE_PUBLISH_ENABLED: 'true', NPM_PUBLISH_ENABLED: 'true',
  }],
  ['Review selector cannot alter Beta', ['wizard/src/index.tsx'], [...runtime, ...beta, 'deploy:github'], {...push, SYSTEM_REVIEW_ENABLED: 'true'}],
  ['unprotected push', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], runtime, {...push, CI_COMMIT_REF_PROTECTED: 'false'}],
  ['unavailable comparison', ['README.md'], [...runtime, ...beta, 'deploy:github'], push, false],
  ['feature push', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [], {...push, CI_COMMIT_BRANCH: 'feature'}],
  ['nonversion tag', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [], {...push, CI_COMMIT_BRANCH: null, CI_COMMIT_TAG: 'v1'}],
  ['protected release tag', ['README.md'], [...runtime, 'deploy:dockerhub'], {...hub, CI_COMMIT_BRANCH: null, CI_COMMIT_TAG: 'v1.2.3'}],
  ['tag without publishing selector', ['README.md'], runtime, {...push, CI_COMMIT_BRANCH: null, CI_COMMIT_TAG: 'v1.2.3'}],
  ['unprotected release tag', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [], {...hub, CI_COMMIT_BRANCH: null, CI_COMMIT_TAG: 'v1.2.3', CI_COMMIT_REF_PROTECTED: 'false'}],
  ['protected cleanup schedule', ['README.md'], ['cleanup:retention'], {...push, CI_PIPELINE_SOURCE:'schedule', SYSTEM_CLEANUP_MAINTENANCE:'true'}, false],
  ['tag cleanup schedule', ['README.md'], [], {...push, CI_PIPELINE_SOURCE:'schedule', CI_COMMIT_BRANCH:null, CI_COMMIT_TAG:'v1.2.3', SYSTEM_CLEANUP_MAINTENANCE:'true'}, false],
  ['unprotected cleanup schedule', ['README.md'], [], {...push, CI_PIPELINE_SOURCE:'schedule', SYSTEM_CLEANUP_MAINTENANCE:'true',CI_COMMIT_REF_PROTECTED:'false'}, false],
  ['Renovate discovery alone', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], ['renovate:discover'], renovate, false],
  ['unprotected schedule', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [], {...renovate, CI_COMMIT_REF_PROTECTED: 'false'}, false],
  ['MR cannot start bot', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], runtime, {...baseline, RENOVATE_ENABLED: 'true'}],
  ['accepted public metadata', ['apps/bootstrapper/src/modules/lifecycle/lifecycle.service.ts'], [...runtime, ...beta, 'deploy:github', 'deploy:dockerhub', 'deploy:github-release', 'cleanup:retention'], publication],
  ['npm accepted release', ['apps/bootstrapper/src/cli/main.ts'], [...runtime, ...beta, 'deploy:github', 'deploy:dockerhub', 'deploy:github-release', 'deploy:npm', 'cleanup:retention'], {...publication, NPM_PUBLISH_ENABLED: 'true'}],
  ['MR cannot publish npm', ['apps/bootstrapper/src/cli/main.ts'], runtime, {...baseline, NPM_PUBLISH_ENABLED: 'true', GITHUB_RELEASE_PUBLISH_ENABLED: 'true'}],
);
for (const source of ['web', 'api', 'trigger', 'pipeline', 'schedule']) cases.push([source + ' retains runtime gates', ['README.md'], runtime, {...push, CI_PIPELINE_SOURCE: source}, false]);
for (const [name, paths, expected, environment, available] of cases) assert.deepEqual(select(paths, environment, available), [...expected].sort(), name);

for (const name of full) {
  const job = jobs[name];
  assert.notEqual(job.allow_failure, true, name + ' must remain required');
  assert(!job.rules.some(rule => rule.when === 'manual'), name + ' must run automatically');
  assert((job.dependencies || []).every(dependency => full.includes(dependency)), name + ' artifact selection closure');
}
const equal = (name, fields) => { for (const [field, expected] of Object.entries(fields)) assert.deepEqual(jobs[name][field], expected, name + '.' + field); };
const cliBootstrap = [
  "echo '796f1389bfea13c0ed78f663b765baaff54a508e5483786bd6ece73c5e3e3cbe  infrastructure/ca/cacert-2026-10-20.crt' | sha256sum -c -",
  'npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund',
  'npm --prefix apps/bootstrapper run build',
  'mkdir -p .ci-cli-package',
  'npm pack ./apps/bootstrapper --offline --ignore-scripts --pack-destination .ci-cli-package',
  'npm install --offline --ignore-scripts --no-audit --no-fund --no-package-lock --prefix .ci-cli ./.ci-cli-package/systembootstrapper-cli-$(cat VERSION).tgz',
  'export PATH="$CI_PROJECT_DIR/.ci-cli/node_modules/.bin:$PATH"',
  'export SYSTEM_CLI_ARTIFACT="$CI_PROJECT_DIR/assets/cli-companion/systembootstrapper-cli-$(cat VERSION).tgz"',
  'system-bootstrapper host-bootstrap ca-check --checkout "$CI_PROJECT_DIR"'
];
const native = [cliBootstrap, 'system-bootstrapper host-bootstrap install-runtime --checkout "$CI_PROJECT_DIR"'];
const managed = [native, 'system-bootstrapper cleanup --phase pre --apply --json --report --capacity-profile "$SYSTEM_CI_CAPACITY_PROFILE"', 'TMPDIR="$(system-bootstrapper cleanup --scratch-path)"', 'export TMPDIR'];
const post = 'system-bootstrapper cleanup --phase post --apply --json --report';
const after = kind => ['export PATH="$CI_PROJECT_DIR/.ci-cli/node_modules/.bin:$PATH"', 'system-bootstrapper ci finish-job "$CI_PROJECT_DIR" '+kind];
const isolated = {services: [], tags: ['docker']};
equal('check:documentation', {...isolated, script: ['system-bootstrapper ci documentation "$CI_PROJECT_DIR"', post], after_script: after('documentation'), timeout: '30m', allow_failure: false, needs: undefined, dependencies: undefined});
assert.equal(jobs['check:documentation'].variables.RUNNER_SCRIPT_TIMEOUT, '20m');
assert.equal(jobs['check:documentation'].variables.RUNNER_AFTER_SCRIPT_TIMEOUT, '300s');
assert(!Object.keys(jobs).some(name => name.includes('wizard-review')), 'System Review jobs must not return');
assert.equal(config.variables.SYSTEM_BETA_RUNNER_TAG, 'wizard-beta-client');
assert.equal(config.variables.SYSTEM_BETA_ENVIRONMENT, 'wizard-beta/$CI_PROJECT_ID');
assert.deepEqual(config.workflow.rules, [
  {if: jobs['deploy:wizard-beta'].rules[0].if, variables: {SYSTEM_BETA_ENVIRONMENT: 'wizard-beta/$CI_PROJECT_ID/mr-$CI_MERGE_REQUEST_IID'}},
  {if: jobs['deploy:wizard-beta'].rules[1].if, variables: {SYSTEM_BETA_RUNNER_TAG: 'docker'}},
  {when: 'always'},
]);
for (const name of beta) {
  equal(name, {services: [], tags: ['$SYSTEM_BETA_RUNNER_TAG'], allow_failure: true, resource_group: 'wizard-beta', stage: 'deploy', before_script: [], timeout: '14m', dependencies: undefined});
  assert.equal(jobs[name].variables.RUNNER_SCRIPT_TIMEOUT, '12m');
  assert.equal(jobs[name].variables.SYSTEM_BETA_RUNNER_TAG, undefined);
  assert.equal(jobs[name].variables.DOCKER_HOST, undefined);
  assert.equal(jobs[name].variables.SYSTEM_BETA_ACTION, name.split(':')[0]);
  assert.equal(jobs[name].rules[0].variables, undefined);
  assert.deepEqual(jobs[name].rules[0].needs, [{job: 'build', artifacts: false}]);
  assert.equal(jobs[name].rules[0].when, 'manual');
  assert.equal(jobs[name].rules[1].when, 'manual');
  assert.deepEqual(jobs[name].rules.at(-1), {when: 'never'});
  assert.equal(jobs[name].artifacts.reports.dotenv, 'test-results/system-beta/environment.env');
  assert.match(jobs[name].script[0], /exec node apps\/bootstrapper\/src\/modules\/project-lifecycle\/wizardBetaClient\.mts/);
  assert.deepEqual(jobs[name].script.slice(1), [native, 'system-bootstrapper system-beta run "$SYSTEM_BETA_ACTION"']);
}
equal('deploy:wizard-beta', {needs: [{job: 'build', artifacts: false}, {job: 'test:platform-candidate', artifacts: true}]});
equal('stop:wizard-beta', {needs: [{job: 'build', artifacts: false}]});
equal('deploy:wizard-beta', {environment: {name: '$SYSTEM_BETA_ENVIRONMENT', url: '$SYSTEM_BETA_URL'}});
equal('stop:wizard-beta', {environment: {name: '$SYSTEM_BETA_ENVIRONMENT', action: 'stop'}});
for (const [environment, expected] of [
  [{...betaMR, CI_MERGE_REQUEST_IID: '3'}, 'wizard-beta/42/mr-3'],
  [{...betaMR, CI_MERGE_REQUEST_IID: '4'}, 'wizard-beta/42/mr-4'],
  [{...push, CI_PROJECT_ID: '42'}, 'wizard-beta/42'],
]) {
  const workflow = config.workflow.rules.find(rule => !rule.if || condition(rule.if, environment));
  const variables = {...config.variables, ...workflow.variables};
  for (const name of beta) {
    const template = variables[jobs[name].environment.name.slice(1)];
    const resolved = template.replace(/\$([A-Z_]+)/g, (_, key) => {
      assert.equal(typeof environment[key], 'string', 'Environment names must be fully expanded');
      return environment[key];
    });
    assert.equal(resolved, expected);
  }
}
const projectCI = fs.readFileSync(path.join(root, 'apps/bootstrapper/src/modules/project-lifecycle/environmentRecipe.service.ts'), 'utf8');
assert(projectCI.includes("['review', 'beta']") && projectCI.includes('review/$CI_PROJECT_ID/mr-$CI_MERGE_REQUEST_IID'), 'Generic project Review and Beta remain available');
// A free-space snapshot is not a reservation. Queue expensive builds before
// assigning a runner so simultaneous cold builders cannot saturate the daemon.
for (const name of ['test:isolated', 'test:codeql', 'test:candidate-image',
  'test:wizard-browser', 'test:platform-candidate', 'build']) {
  equal(name, {resource_group: 'system-disposable-candidate'});
}

equal('deploy:npm', {dependencies: ['test:npm-package', 'test:platform-candidate', 'deploy:dockerhub', 'deploy:github', 'deploy:github-release'], needs: undefined, allow_failure: false, interruptible: false, resource_group: 'npm-release'});
for (const name of ['deploy:npm', 'deploy:dockerhub']) {
  assert.deepEqual(jobs[name].rules.at(-1), {when: 'never'});
  for (const rule of jobs[name].rules.slice(0, -1)) for (const selector of ['$CI_COMMIT_REF_PROTECTED == "true"', '$CI_PIPELINE_SOURCE == "push"', name === 'deploy:npm' ? '$NPM_PUBLISH_ENABLED == "true"' : '$DOCKERHUB_PUBLISH_ENABLED == "true"']) assert(rule.if.includes(selector), name + ' protected publisher selectors');
}
equal('deploy:github', {dependencies: [], script: ['system-bootstrapper github-backup ci']});
assert.deepEqual(jobs['deploy:github'].artifacts.paths, ['test-results/github/']);
assert.equal(jobs['deploy:github'].artifacts.when, 'always');
assert.equal(jobs['deploy:github'].rules[0].if, '$GITHUB_BACKUP_ENABLED == "true" && $CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_COMMIT_REF_PROTECTED == "true" && $CI_COMMIT_TAG == null');
equal('test:wizard-browser', {...isolated, script: ['system-bootstrapper ci wizard-browser "$CI_PROJECT_DIR"', post], after_script: after('wizard-browser')});
assert.equal(jobs['test:wizard-browser'].artifacts.reports.junit, 'test-results/wizard-browser/junit.xml');
equal('deploy:dockerhub', {...isolated, script: ['system-bootstrapper release dockerhub'], dependencies: ['test:platform-candidate'], needs: undefined, stage: 'deploy', allow_failure: false, interruptible: false, resource_group: 'dockerhub-release-$CI_PROJECT_ID'});
assert.equal(jobs['deploy:dockerhub'].variables.GIT_DEPTH, '0');
assert.deepEqual(jobs['deploy:dockerhub'].artifacts.paths, ['test-results/dockerhub/']);
equal('build', {script: ['system-bootstrapper ci build-bootstrapper "$CI_PROJECT_DIR"', post], before_script: managed});
assert.equal(config.variables.IMAGE_TAG, '$CI_REGISTRY_IMAGE:$CI_COMMIT_REF_SLUG');
assert.match(config.image, /^node:24\.22\.0-alpine3\.24@sha256:[a-f0-9]{64}$/);
assert.match(config.services[0], /^docker:29\.9\.2-dind@sha256:[a-f0-9]{64}$/);
assert.deepEqual(config.default.before_script, cliBootstrap);
assert.equal(config.variables.NODE_OPTIONS, '--use-openssl-ca');
console.log(`PASS: ${cases.length} native YAML path/event cases, Ruby absolute/line anchors, required gates, artifact closure, protected releases and mirror`);

for (const [name,profile,kind] of [
  ['check:documentation','documentation','documentation'],['test:isolated','isolated','isolated'],
  ['test:codeql','codeql','codeql-parent'],['test:candidate-image','candidate-image','candidate-image'],
  ['test:wizard-browser','wizard-browser','wizard-browser'],['test:platform-candidate','platform','platform'],['build','build','build'],
]) {
  assert.deepEqual(jobs[name].before_script,managed,name+' installs the CLI before cleanup and capacity');
  assert.equal(jobs[name].variables.SYSTEM_CI_CAPACITY_PROFILE,profile);
  assert.equal(jobs[name].script.at(-1),post,name+' requires cleanup on success');
  assert.deepEqual(jobs[name].after_script,after(kind),name+' independently cleans on failure or cancellation');
}
for (const name of ['test:npm-package','test:platform-candidate','deploy:dockerhub','deploy:github','deploy:github-release']) {
  assert.equal(jobs[name].artifacts.name,'system-operational-$CI_JOB_ID');
  assert.equal(jobs[name].artifacts.expire_in,'never');
}
equal('cleanup:retention',{stage:'maintenance',environment:{name:'operational-retention',action:'verify'},dependencies:[],allow_failure:false});
const retention = jobs['cleanup:retention'];
assert.deepEqual(retention.before_script[1], native);
assert.equal(retention.variables.CI_DEBUG_TRACE, 'false');
assert.equal(retention.variables.CI_DEBUG_SERVICES, 'false');
assert.deepEqual(retention.artifacts.paths, ['test-results/cleanup/']);
assert.equal(retention.artifacts.when, 'always');
const preview = 'system-bootstrapper cleanup --scope artifacts --scope registry --dry-run --require-complete-remote --json --report || exit $?';
const apply = 'system-bootstrapper cleanup --scope artifacts --scope registry --apply --json --report';
assert.deepEqual(retention.script[0].trim().split('\n').slice(-2), [preview, apply]);

const noRetentionInputs = 'test -z "${SYSTEM_CLEANUP_GITLAB_TOKEN+x}${SYSTEM_CLEANUP_RETAIN_JSON+x}${retention_token+x}${retention_manifest+x}"';
const retentionShell = [
  'set -x',
  retention.before_script[0],
  "sh -c '" + noRetentionInputs + "' || exit 99",
  retention.script[0],
].join('\n');
const credential = 'ci-token-fixture-do-not-log';
const manifest = '{"private":"ci-retained-fixture-do-not-log"}';
const fakeCli = [
  '#!/bin/sh',
  'test "$SYSTEM_CLEANUP_GITLAB_TOKEN" = "$CLEANUP_TOKEN_FIXTURE" || exit 98',
  'test "$SYSTEM_CLEANUP_RETAIN_JSON" = "$CLEANUP_MANIFEST_FIXTURE" || exit 98',
  'case "$*" in',
  '  *--dry-run*) echo preview; exit "$CLEANUP_PREVIEW_EXIT";;',
  '  *--apply*) echo apply;;',
  '  *) exit 97;;',
  'esac',
].join('\n');
const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-ci-selection-'));
try {
  fs.writeFileSync(path.join(fixtureDirectory, 'system-bootstrapper'), fakeCli, {mode: 0o700});
  for (const [previewExit, debugTrace, status, stdout] of [
    ['0', 'false', 0, 'preview\napply\n'],
    ['7', 'false', 7, 'preview\n'],
    ['0', 'true', 1, ''],
  ]) {
    const result = spawnSync('sh', ['-c', retentionShell], {encoding: 'utf8', env: {
      PATH: fixtureDirectory + path.delimiter + process.env.PATH,
      SYSTEM_CLEANUP_GITLAB_TOKEN: credential, SYSTEM_CLEANUP_RETAIN_JSON: manifest,
      CI_DEBUG_TRACE: debugTrace, CLEANUP_TOKEN_FIXTURE: credential, CLEANUP_MANIFEST_FIXTURE: manifest,
      CLEANUP_PREVIEW_EXIT: previewExit,
    }});
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, stdout);
    assert(!result.stderr.includes(credential) && !result.stderr.includes(manifest));
  }
} finally {
  fs.rmSync(fixtureDirectory, {recursive: true, force: true});
}

async function checkBetaClient() {
  const {requestWizardBeta} = await import('../../apps/bootstrapper/src/modules/project-lifecycle/wizardBetaClient.mts');
  const commit = 'a'.repeat(40);
  const token = 'job-token-fixture';
  const env = {
    CI_PIPELINE_SOURCE: 'merge_request_event',
    CI_MERGE_REQUEST_EVENT_TYPE: 'detached',
    CI_MERGE_REQUEST_IID: '7',
    CI_COMMIT_SHA: commit,
    CI_JOB_TOKEN: token,
    CI_REGISTRY_USER: 'registry-fixture-name',
    CI_REGISTRY_PASSWORD: 'registry-fixture-password',
    SYSTEM_BETA_SYNC_URL: 'https://sync.example.com',
  };
  const betaResult = {url: 'https://beta.example.com', mrIid: 7, sourceCommit: commit};
  for (const action of ['deploy', 'stop']) {
    let attempts = 0;
    let signal;
    const outcome = await requestWizardBeta(action, env, async (url, options) => {
      assert.equal(url.href, env.SYSTEM_BETA_SYNC_URL + '/projects/wizard/beta-jobs/' + action);
      assert.equal(options.redirect, 'error');
      if (attempts === 0) {
        assert.equal(options.method, 'POST');
        assert.equal(options.body, '{}');
        assert.deepEqual(options.headers, {'Content-Type': 'application/json', 'JOB-TOKEN': token});
      } else {
        assert.equal(options.method ?? 'GET', 'GET');
        assert.equal(options.body, undefined);
        assert.deepEqual(options.headers, {'JOB-TOKEN': token});
      }
      assert(options.signal instanceof AbortSignal);
      if (signal) assert.equal(options.signal, signal);
      signal ??= options.signal;
      attempts++;
      return action === 'deploy' && attempts === 1
        ? Response.json({state: 'running'}, {status: 202})
        : Response.json(betaResult);
    });
    assert.deepEqual(outcome, betaResult);
    assert.equal(attempts, action === 'deploy' ? 2 : 1);
  }
  for (const origin of ['http://sync.example.com', 'https://u@sync.example.com', 'https://sync.example.com/elsewhere', 'https://sync.example.com/?auth=1']) {
    await assert.rejects(requestWizardBeta('deploy', {...env, SYSTEM_BETA_SYNC_URL: origin}, async () => {
      assert.fail('An invalid origin reached the network');
    }), /exact HTTPS origin/);
  }
  for (const [result, message] of [
    [Response.json({error: token}, {status: 403}), 'HTTP 403'],
    [Response.redirect('https://unrelated.example.com', 307), 'HTTP 307'],
    [Response.json({state: 'unknown'}, {status: 202}), 'invalid operation status'],
    [Response.json({...betaResult, mrIid: 8}), 'differs from the current MR candidate'],
    [Response.json({...betaResult, sourceCommit: 'b'.repeat(40)}), 'differs from the current MR candidate'],
    [Response.json({...betaResult, url: 'https://beta.example.com/\nINJECTED=true'}), 'exact HTTPS origin'],
    [new Response('x'.repeat(4097)), 'oversized result'],
  ]) {
    await assert.rejects(requestWizardBeta('deploy', env, async () => result), error =>
      error.message.includes(message) && !error.message.includes(token));
  }
  console.log('PASS: Beta client job-token transport, polling, redirects, failures and exact MR candidate output');
}
checkBetaClient().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
