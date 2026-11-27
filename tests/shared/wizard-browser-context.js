'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {execFileSync, spawnSync} = require('child_process');
const {sourceResourcePath}=require('../../apps/bootstrapper/dist/common/runtime/checkoutLayout');
const {publicPackagePayload} = require('../../apps/bootstrapper/dist/common/publicPayload');
const {pack} = require('../../apps/bootstrapper/dist/modules/source-preparation/wizardSource.service');
const {CommittedContextService} = require('../../apps/bootstrapper/dist/modules/ci/committedContext.service');
const {NativeContextProcess} = require('../../apps/bootstrapper/dist/modules/ci/contextProcess');
const {WizardSourceService} = require('../../apps/bootstrapper/dist/modules/source-preparation/wizardSource.service');
const committedContext = new CommittedContextService(new NativeContextProcess(), new WizardSourceService());
const {WizardBrowserContextService} = require('../../apps/bootstrapper/dist/modules/ci/wizardBrowserContext.service');
const prepareWizardBrowser = root => new WizardBrowserContextService(committedContext).prepareWizardBrowser(root);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-browser-context-'));
const selectors = {SYSTEM_SOURCE_GIT_DIR:process.env.SYSTEM_SOURCE_GIT_DIR, WIZARD_SOURCE_GIT_DIR:process.env.WIZARD_SOURCE_GIT_DIR};
delete process.env.SYSTEM_SOURCE_GIT_DIR; delete process.env.WIZARD_SOURCE_GIT_DIR;
const write = (name, data) => { const filename = path.join(root, name); fs.mkdirSync(path.dirname(filename), {recursive:true}); fs.writeFileSync(filename, data); };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {stdio:['ignore', 'pipe', 'pipe']}).toString().trim();
const init = cwd => { git(cwd, 'init'); git(cwd, 'config', 'user.name', 'Fixture'); git(cwd, 'config', 'user.email', 'fixture@example.invalid'); };
try {
  init(root);
  for (const [name, data] of Object.entries({'package.json':'{}', 'package-lock.json':'{}', 'src/api/Helper.tsx':'public', '.gitlab-ci.yml':'stages: [test]', 'playwright.config.ts':'native config', 'tests/browser/public.spec.ts':'native suite', 'tests/browser/run.sh':'#!/bin/sh\n', 'private.env':'never copied', '.system-bootstrapper/build-v1/reserved':'never copied'})) write('wizard/'+name, data);
  const binary = Buffer.from([0, 255, 128, 13, 10]); write('wizard/public/image.png', binary);
  const runtimeNames = ['project-ci.cjs', 'LICENSES.txt'];
  for (const name of runtimeNames) write('wizard/.system-bootstrapper/build-v2/runtime/'+name, fs.readFileSync(path.join(__dirname, '../../templates/project-bootstrap/wizard-build/typed-v6/runtime', name)));
  const wizard = path.join(root, 'wizard'); init(wizard);
  git(wizard, 'add', '.'); git(wizard, 'update-index', '--chmod=+x', 'tests/browser/run.sh'); git(wizard, 'commit', '-m', 'Source');
  const wizardRevision = git(wizard, 'rev-parse', 'HEAD');
  write('tests/wizard-browser.Dockerfile', 'FROM scratch\n');
  write('.prettierrc','{}\n'); write('.prettierignore','node_modules\n');
  const trust = ['config/ca/cacert-2026-10-20.crt', 'config/ca/provenance.json'];
  const trustContents = new Map(trust.map(name => [name, fs.readFileSync(path.join(__dirname, '../..', sourceResourcePath(name)))]));
  for (const [name, content] of trustContents) write(name, content);
  write('config/ca/operator-private.pem', 'committed private CA must not enter');
  write('bootstrapper/unrelated-host-file', 'unrelated host file must not enter');
  for(const file of ['package.json','package-lock.json','tsconfig.json','src/modules/host-bootstrap/entry.ts'])write(file,'committed tooling');
  write('src/operator-private.pem','excluded');
  const buildInputs = [...new Set(['LICENSE', 'src/modules/project-ci/cliArtifact.ts', ...publicPackagePayload.filter(name=>!name.startsWith('wizard/')), ...runtimeNames.map(name => 'templates/project-bootstrap/wizard-build/typed-v6/runtime/'+name)])];
  for (const name of buildInputs) write(name, fs.readFileSync(path.join(__dirname, '../..', sourceResourcePath(name))));
  git(root, 'add', 'LICENSE', 'templates', 'containers');
  git(root, 'add', 'tests', 'config', 'src', 'bootstrapper', 'package.json', 'package-lock.json', 'tsconfig.json', '.prettierrc', '.prettierignore');
  git(root, 'update-index', '--add', '--cacheinfo', '160000,'+wizardRevision+',wizard'); git(root, 'commit', '-m', 'System');
  const snapshot = pack(root);
  write('assets/wizard-source/snapshot.json', JSON.stringify({...snapshot, unknownPrivateMetadata:'must not enter'}));
  write('tests/wizard-browser.Dockerfile', 'dirty private recipe'); write('wizard/tests/browser/public.spec.ts', 'dirty browser suite'); write('wizard/untracked-secret', 'private');
  for (const name of trust) write(name, 'dirty unreviewed host trust');
  write('src/modules/host-bootstrap/entry.ts','dirty tooling');
  const result = prepareWizardBrowser(root);
  const archive = path.join(root, '.wizard-browser-context/context.tar');
  const read = name => execFileSync('tar', ['-xOf', archive, name], {maxBuffer:8*1024*1024});
  assert.equal(read('tests/wizard-browser.Dockerfile').toString(), 'FROM scratch\n');
  assert.equal(read('src/modules/host-bootstrap/entry.ts').toString(),'committed tooling');
  assert(!result.files.includes('src/operator-private.pem'));
  for (const name of buildInputs) assert(read(name).equals(fs.readFileSync(path.join(__dirname, '../..', sourceResourcePath(name)))), 'preserve browser generator input bytes: '+name);
  for (const name of runtimeNames) assert(read('wizard/.system-bootstrapper/build-v2/runtime/'+name).equals(fs.readFileSync(path.join(__dirname, '../../templates/project-bootstrap/wizard-build/typed-v6/runtime', name))), 'verify pinned Wizard runtime bytes: '+name);
  assert.equal(read('wizard/tests/browser/public.spec.ts').toString(), 'native suite');
  assert(read('wizard/public/image.png').equals(binary));
  assert(execFileSync('tar', ['-tvf', archive, 'wizard/tests/browser/run.sh'], {encoding:'utf8'}).includes('rwxr-xr-x'));
  for (const [name, content] of trustContents) assert(read(name).equals(content), 'use the exact committed public trust input: '+name);
  assert.equal(crypto.createHash('sha256').update(read('config/ca/cacert-2026-10-20.crt')).digest('hex'), '796f1389bfea13c0ed78f663b765baaff54a508e5483786bd6ece73c5e3e3cbe');
  assert.deepEqual(result.files.filter(name => name.startsWith('config/ca/')).sort(), trust.slice().sort(), 'exact public trust allowlist excludes even committed host/private files');
  assert(!result.files.some(name => /private\.env|reserved|untracked-secret|snapshot\.json|\.git\//.test(name)));
  assert.equal(result.wizardRevision, wizardRevision);
  assert.equal(result.checksum, crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'));
  assert.equal(fs.readFileSync(path.join(root, '.wizard-browser-context/revision'), 'utf8').trim(), git(root, 'rev-parse', 'HEAD'));
  const forged = JSON.parse(JSON.stringify(snapshot));
  const file = forged.files.find(item => item.path === 'tests/browser/public.spec.ts'); file.content = Buffer.from('forged suite').toString('base64'); file.sha256 = crypto.createHash('sha256').update(Buffer.from(file.content, 'base64')).digest('hex');
  forged.manifestHash = crypto.createHash('sha256').update(JSON.stringify({version:forged.version, sourceRevision:forged.sourceRevision, files:forged.files.map(({path, mode, sha256}) => ({path, mode, sha256}))})).digest('hex');
  write('assets/wizard-source/snapshot.json', JSON.stringify(forged));
  assert.throws(() => prepareWizardBrowser(root), /differs from committed source/);
  write('assets/wizard-source/snapshot.json', JSON.stringify(snapshot));
  const trustBlob = git(root, 'rev-parse', 'HEAD:config/ca/provenance.json');
  git(root, 'update-index', '--cacheinfo', '120000,'+trustBlob+',config/ca/provenance.json'); git(root, 'commit', '-m', 'Refuse trust links');
  assert.throws(() => prepareWizardBrowser(root), /committed regular file/);
  git(root, 'update-index', '--cacheinfo', '100644,'+trustBlob+',config/ca/provenance.json'); git(root, 'commit', '-m', 'Restore trust blob');
  git(root, 'rm', '--cached', 'config/ca/provenance.json'); git(root, 'commit', '-m', 'Refuse missing trust');
  assert.throws(() => prepareWizardBrowser(root), /committed regular file/);
  write('wizard/README.md', '# A different committed Wizard source\n');
  git(wizard, 'add', 'README.md'); git(wizard, 'commit', '-m', 'New Wizard source');
  const second = git(wizard, 'rev-parse', 'HEAD');
  git(root, 'update-index', '--cacheinfo', '160000,'+second+',wizard'); git(root, 'commit', '-m', 'Changed pin');
  const previousArchive = fs.readFileSync(archive);
  assert.throws(() => prepareWizardBrowser(root), /differs from committed source objects/);
  assert(fs.readFileSync(archive).equals(previousArchive), 'stale source refuses before changing the previous context');
  console.log('PASS: browser context preserves committed full suite, exact reviewed public trust, executable/binary inputs and provenance; excludes dirty/private/reserved files and rejects forged/stale snapshots, trust links and missing trust inputs.');
} finally {
  fs.rmSync(root, {recursive:true, force:true});
  for (const [key, value] of Object.entries(selectors)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}

// This fixture retains the actual v2 paths in each archive instead of
// reusing an old-shaped export with a new sourceLayout claim.
{
  const nested=fs.mkdtempSync(path.join(os.tmpdir(),'canonical-ci-context-'));
  const source=path.resolve(__dirname,'../..');
  const put=(name,value)=>{
    const target=path.join(nested,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,value);
  };
  try {
    init(nested);
    for(const name of [...publicPackagePayload,'LICENSE','README.md','.prettierrc','.prettierignore',
      'tests/Dockerfile','tests/wizard-browser.Dockerfile','tests/codeql/Dockerfile', 'package.json']){
      const physical=sourceResourcePath(name);
      put(physical,fs.readFileSync(path.join(source,physical)));
    }
    const firewallFiles = ['nftables.json', 'ufw.json'];
    const firewallInputs = firewallFiles.map(name => 'infrastructure/firewall/' + name);
    const firewallBytes = new Map(firewallInputs.map(name => [name, fs.readFileSync(path.join(source, name))]));
    for (const [name, bytes] of firewallBytes) put(name, bytes);
    const firewallProvider = sourceResourcePath('src/modules/firewall/definitions.ts');
    put(firewallProvider, fs.readFileSync(path.join(source, firewallProvider)));
    put('infrastructure/firewall/private.env', 'never staged into a build\n');
    const firewallMarker = sourceResourcePath('src/modules/firewall/rules.ts');
    put(firewallMarker, fs.readFileSync(path.join(source, firewallMarker)));
    const firewallFixturePaths = [
      'tests/firewall/namespace.js',
      'tests/firewall/legacyFixture.js',
      'tests/firewall/prepare-guest.js',
      'tests/firewall/systemd-guest.js',
      'tests/firewall/systemd-workflow.js',
    ].sort();
    const firewallFixtureBytes = new Map(
      firewallFixturePaths.map(name => [name, fs.readFileSync(path.join(source, name))]),
    );
    for (const [name, bytes] of firewallFixtureBytes) put(name, bytes);
    put('tests/firewall/service.js', 'component test outside the candidate fixture set\n');
    put('tests/firewall/private.env', 'private test fixture\n');
    for(const name of ['package-lock.json','tsconfig.json','src/cli/main.ts',
      'src/common/publicPayload.ts','src/modules/ci/codeql.service.ts']){
      put(sourceResourcePath(name),'committed fixture\n');
    }
    for(const [name,bytes] of Object.entries({'package.json':'{}','package-lock.json':'{}',
      'Dockerfile':'FROM scratch\n','.gitlab-ci.yml':'stages: [test]\n','nginx/nginx.conf':'committed\n','playwright.config.ts':'public\n',
      'tests/browser/public.spec.ts':'committed suite\n','src/index.tsx':'authored wizard\n',
      'src/api/Helper.tsx':'public fixture\n','private.env':'never archived\n'})){
      put('apps/wizard/'+name,bytes);
    }
    const typed='templates/project-bootstrap/wizard-build/typed-v6/runtime/';
    const runtime=fs.readFileSync(path.join(source,typed,'project-ci.cjs'));
    const license=fs.readFileSync(path.join(source,typed,'LICENSES.txt'));
    for(const directory of ['apps/wizard/.gitlab/runtime/','apps/wizard/.system-bootstrapper/build-v2/runtime/']){
      put(directory+'project-ci.cjs',runtime);put(directory+'LICENSES.txt',license);
    }
    put('apps/wizard/.gitlab/producer-v2.json',JSON.stringify({version:2,runtime:'.gitlab/runtime/project-ci.cjs',
      runtimeSha256:crypto.createHash('sha256').update(runtime).digest('hex'),buildProfile:'node24-vite8-typed-v6'}));
    git(nested,'add','.');git(nested,'commit','-m','Canonical source fixture');
    const snapshot=pack(nested);
    assert.equal(snapshot.sourceLayout,'system-monorepo-v2');
    assert.equal(snapshot.wizardSourceTree,git(nested,'rev-parse','HEAD:apps/wizard'));
    put('assets/wizard-source/snapshot.json',JSON.stringify(snapshot));
    put('apps/wizard/tests/browser/public.spec.ts','dirty private suite\n');
    const {ContextPreparationService}=require('../../apps/bootstrapper/dist/modules/ci/contextPreparation.service');
    const {CodeqlContextService}=require('../../apps/bootstrapper/dist/modules/ci/codeqlContext.service');
    for (const name of firewallInputs) put(name, 'uncommitted policy must not be used\n');
    for (const name of firewallFixturePaths) put(name, 'uncommitted firewall fixture\n');
    put('tests/firewall/untracked.js', 'untracked firewall fixture\n');
    const context=new ContextPreparationService(committedContext);
    const codeql = new CodeqlContextService(committedContext);
    const candidate = context.prepareCandidate(nested);
    const candidateOutput = path.join(nested, '.candidate-context');
    const candidateArchive = path.join(candidateOutput, 'context.tar');
    const candidateEntries = execFileSync('tar', ['-tf', candidateArchive], { encoding: 'utf8' }).split('\n');
    const isFirewallFixture = name => name.startsWith('tests/firewall/') && !name.endsWith('/');
    assert.deepStrictEqual(candidate.files.filter(isFirewallFixture).sort(), firewallFixturePaths);
    assert.deepStrictEqual(candidateEntries.filter(isFirewallFixture).sort(), firewallFixturePaths);
    for (const [name, bytes] of firewallFixtureBytes) {
      assert.deepStrictEqual(execFileSync('tar', ['-xOf', candidateArchive, name]), bytes, name);
    }
    const prepared=[
      ['.test-context',context.prepareContext(nested),'apps/bootstrapper/src/cli/main.ts'],
      ['.candidate-context',candidate,'apps/bootstrapper/Dockerfile.controller'],
      ['.wizard-browser-context',prepareWizardBrowser(nested),'apps/wizard/Dockerfile'],
      ['.codeql-context',codeql.prepare(nested),'apps/wizard/src/index.tsx'],
    ];
    for(const [output,manifest,required] of prepared){
      assert.equal(manifest.sourceLayout,'system-monorepo-v2');
      assert.equal(manifest.wizardSourceTree,snapshot.wizardSourceTree);
      assert(manifest.files.includes(required),required);
      assert(manifest.files.includes('infrastructure/ca/cacert-2026-10-20.crt'));
      assert.deepEqual(manifest.files.filter(name=>/^(?:src|wizard|config|containers)\//.test(name)||name.endsWith('private.env')),[],output);
      const prefix=output==='.codeql-context'?'source/':'';
      const archive = path.join(nested, output, 'context.tar');
      assert.equal(execFileSync('tar',['-xOf',archive,prefix+'apps/wizard/tests/browser/public.spec.ts'],{encoding:'utf8'}),'committed suite\n');
      for (const [name, bytes] of firewallBytes) {
        assert(manifest.files.includes(name), output + ' source input ' + name);
        assert.deepEqual(execFileSync('tar', ['-xOf', archive, prefix + name]), bytes);
      }
    }

    const archive = path.join(nested, '.codeql-context/context.tar');
    const entries = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' }).split('\n');
    assert.deepEqual(entries.filter(name => name.startsWith('tooling/infrastructure/firewall/') &&
      !name.endsWith('/')).sort(), firewallInputs.map(name => 'tooling/' + name).sort());
    const staged = path.join(nested, 'codeql-runtime'), packageRoot = path.join(staged, 'apps/bootstrapper');
    fs.mkdirSync(staged);
    // Reproduce the Dockerfile's copies, starting with compiled JS and no staged policy definitions.
    execFileSync('tar', ['-xf', archive, '-C', staged, '--strip-components=1', 'tooling',
      'source/LICENSE', 'source/README.md', 'source/apps/bootstrapper/package.json']);
    fs.cpSync(path.join(source, 'apps/bootstrapper/dist'), path.join(packageRoot, 'dist'), { recursive: true });
    fs.symlinkSync(path.join(source, 'apps/bootstrapper/node_modules'), path.join(packageRoot, 'node_modules'), 'dir');
    const compiled = path.join(packageRoot, 'dist/modules/firewall');
    for (const name of firewallFiles) fs.rmSync(path.join(compiled, name), { force: true });
    const packageAssets = () => spawnSync(process.execPath,
      [path.join(packageRoot, 'dist/modules/build/packageAssetsEntry.js')], { encoding: 'utf8' });
    const packaged = packageAssets();
    assert.equal(packaged.status, 0, packaged.stderr);
    for (const [name, bytes] of firewallBytes) {
      assert.deepEqual(fs.readFileSync(path.join(staged, name)), bytes);
      assert.deepEqual(fs.readFileSync(path.join(compiled, path.basename(name))), bytes);
    }

    const missing = path.join(staged, firewallInputs[0]);
    fs.rmSync(missing);
    const rejected = packageAssets();
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.equal(rejected.stderr, 'Package asset preparation failed (firewall definitions, nftables.json, ENOENT).\n');
    fs.writeFileSync(missing, 'private-marker must never appear in a package build diagnostic');
    const malformed = packageAssets();
    assert.equal(malformed.status, 1);
    assert.equal(malformed.stdout, '');
    assert.equal(malformed.stderr, 'Package asset preparation failed (firewall definitions).\n');

    const missingFixture = 'tests/firewall/systemd-workflow.js';
    git(nested, 'rm', '--cached', missingFixture);
    git(nested, 'commit', '-m', 'Missing committed native firewall fixture');
    put('assets/wizard-source/snapshot.json', JSON.stringify(pack(nested)));
    fs.rmSync(candidateOutput, { recursive: true });
    assert(fs.existsSync(path.join(nested, missingFixture)), 'The missing fixture is still in the working tree');
    assert.throws(() => context.prepareCandidate(nested), {
      message: 'firewall-native-fixture-required: tests/firewall/systemd-workflow.js',
    });
    assert(!fs.existsSync(candidateOutput), 'Candidate preparation refuses before creating its output directory');
    const failedCandidate = spawnSync(process.execPath, [
      path.join(source, 'apps/bootstrapper/dist/cli/main.js'), 'ci', 'prepare-candidate', nested,
    ], { encoding: 'utf8' });
    assert.ifError(failedCandidate.error);
    assert.strictEqual(failedCandidate.status, 1, failedCandidate.stderr);
    assert.strictEqual(failedCandidate.stdout, '');
    const diagnostic = failedCandidate.stderr.split('\n').find(line => line.startsWith('{'));
    assert(diagnostic, failedCandidate.stderr);
    assert.deepStrictEqual(JSON.parse(diagnostic), {
      stage: 'ci',
      operation: 'prepare-candidate',
      reason: 'firewall-native-fixture-required',
      fixture: 'tests/firewall/systemd-workflow.js',
    });
    assert(!failedCandidate.stderr.includes(nested), 'Preparation diagnostics omit the private checkout path');
    assert(!fs.existsSync(candidateOutput), 'The CLI refuses before creating its output directory');

    git(nested, 'rm', '-f', firewallInputs[0]);
    git(nested, 'commit', '-m', 'Missing committed firewall build input');
    put('assets/wizard-source/snapshot.json', JSON.stringify(pack(nested)));
    assert.throws(() => codeql.prepare(nested), /Committed package build input is missing: infrastructure\/firewall\/nftables\.json/);
    console.log('PASS: canonical contexts preserve committed firewall bytes, require native candidate fixtures, and stage CodeQL package assets.');
  } finally {
    fs.rmSync(nested,{recursive:true,force:true});
  }
}
