'use strict';
// Real multipart API and import scripts; service transports use a bounded fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const child = require('node:child_process');
const source = path.resolve(__dirname, '../..'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-push-api-'));
for (const folder of ['config/system', 'state/.projects.env']) fs.mkdirSync(path.join(root, folder), {recursive: true});
const paths = require(path.join(source, 'apps/bootstrapper/dist/common/runtime/installationPaths'));
paths.checkoutRoot = () => root;
paths.checkoutPath = (...parts) => path.join(root, ...parts);
process.env.SYSTEM_CONFIG_DIR = path.join(root, 'state'); process.env.SYNC_USER = 'fixture'; process.env.SYNC_PASS = 'fixture-password';
let server, application;
const {ManagedChildProcess} = require(path.join(source,'apps/bootstrapper/dist/common/runtime/managedChild'));
let releasePush, pausePush, pendingArchive;
const nativePush = async (command, args, options) => {
  assert.equal(command, process.execPath);
  assert(args[0].endsWith('/dist/cli/main.js'));
  assert.equal(args[1],'configuration');
  assert.equal(args[2],'push','route-only Push must not stop GitLab or the platform');
  const archive = args[5];
  assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
  assert.notEqual(archive, path.join(root, 'bootstrapper.zip'));
  pendingArchive = archive;
  if (pausePush) await new Promise(resolve => {releasePush = resolve;});
  const {ConfigurationService}=require(path.join(source,'apps/bootstrapper/dist/modules/configuration/configuration.service'));
  const {NativeProcessRunner}=require(path.join(source,'apps/bootstrapper/dist/common/runtime/process'));
  const routing={run(value){assert.equal(value.action,'apply');fs.appendFileSync(path.join(root,'apply-trace'),value.projects.join(' ')+'\n');if(fs.existsSync(path.join(root,'fail-apply')))throw Error('Injected routing failure');}};
  const service=new ConfigurationService(new NativeProcessRunner(),routing);
  const mode=service.push({root,state:path.join(root,'state'),archive,fingerprint:options.env.SYSTEM_PUSH_IMPACT});
  return 'APPLY_MODE='+mode+'\nprivate-fixture-native-output\nReady.\n';
};
child.execFile = child.spawn = () => { throw Error('GitLab and service transports are forbidden.'); };
const cube = fs.readFileSync(path.join(source, 'infrastructure/system/.docker.env.example'), 'utf8').slice(0, 1184);
const main = cube + '\nGITLAB_HOST="gitlab.example.test"\nGITLAB_RUNNER_SCALE="1"\n';
const project = cube + '\nPROJECT_NAME="sample"\nPROJECT_TEMPLATE="react"\nUSE_PROD_HOST="true"\nPROD_HOST="www.example.test"\nPROD_DOMAIN_MODE="0"\nUSE_BETA_HOST="false"\nUSE_REVIEW_HOST="false"\n';
function zip(data, selectedMain = main) {
  const archive = path.join(root, 'request.zip');
  child.execFileSync('python3', ['-c', 'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n z.writestr(".docker.env",sys.argv[2])\n z.writestr(".projects.env/.sample.env",sys.argv[3])', archive, selectedMain, data]);
  return fs.readFileSync(archive);
}
const log = console.log; console.log = () => {};
const {bootstrap: startSync} = require(path.join(source, 'apps/bootstrapper/dist/api/bootstrap'));
(async () => {
  application = await startSync({port: 0, host: '127.0.0.1'});
  application.get(ManagedChildProcess).run = nativePush;
  server = application.getHttpServer();
  try {
    while (!server.listening) await new Promise(resolve => setTimeout(resolve, 5));
    const base = 'http://127.0.0.1:' + server.address().port;
    const login = await fetch(base + '/login', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({username: 'fixture', password: 'fixture-password'})});
    const token = (await login.json()).accessToken, headers = {Authorization: 'Bearer ' + token};
    while ((await (await fetch(base + '/status', {headers})).json()).defaultWizardSetupInProgress) await new Promise(resolve => setTimeout(resolve, 5));
    const mainFile = path.join(root, 'state/.docker.env'), projectFile = path.join(root, 'state/.projects.env/.sample.env');
    fs.writeFileSync(mainFile, main); fs.writeFileSync(projectFile, project);
    async function upload(route, data, fingerprint, selectedMain) {
      const form = new FormData(); form.append('bootstrapper.zip', new Blob([zip(data, selectedMain)]), 'bootstrapper.zip');
      if (fingerprint) form.append('impact', fingerprint);
      return fetch(base + route, {method: 'POST', headers, body: form});
    }
    const changed = project.replace('USE_REVIEW_HOST="false"', 'USE_REVIEW_HOST="true"') + 'REVIEW_HOST="review.example.test"\nREVIEW_DOMAIN_MODE="1"\nREVIEW_DEPLOY_MODE="0"\n';
    let response = await upload('/config/impact', changed); assert.equal(response.status, 200);
    const plan = await response.json(); assert.equal(plan.mode, 'routing'); assert.deepEqual(plan.projects, ['sample']);
    assert.equal(fs.readFileSync(projectFile, 'utf8'), project, 'preflight must not change saved state');
    assert(!fs.existsSync(path.join(root, 'apply-trace')));
    response = await upload('/config/zip', changed + 'BETA_HOST="changed.example.test"\n', plan.fingerprint);
    assert.equal(response.status, 409, 'a different reviewed plan cannot be applied');
    pausePush = true;
    const pending = upload('/config/zip', changed, plan.fingerprint);
    const until = Date.now() + 10000;
    while (!releasePush && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(typeof releasePush, 'function');
    assert.equal((await fetch(base + '/status', {headers})).status, 200, 'status responds during native Push');
    assert.equal((await upload('/config/zip', changed, plan.fingerprint)).status, 409);
    assert(fs.existsSync(pendingArchive));
    releasePush();
    pausePush = false;
    response = await pending;
    assert.equal(response.status, 200);
    assert(!fs.existsSync(pendingArchive));
    const applied = await response.json(); assert.equal(applied.applyMode, 'routing'); assert.equal(applied.output, 'APPLY_MODE=routing\nReady.\n'); assert.equal(applied.status.needRestart, false);
    const authenticatedFetch = await fetch(base + '/config/main', {headers});
    assert.equal(authenticatedFetch.status, 200);
    const saved = (await authenticatedFetch.json()).data;
    assert.equal(saved, main);
    assert.equal(saved[807], '$');
    assert.equal(require('node:crypto').createHash('md5').update(saved.slice(0,1184), 'ascii').digest('hex'),
      'bd4a8426355824593a5e21ad759830c1');
    assert.equal(fs.readFileSync(projectFile, 'utf8'), changed);
    assert.equal(fs.readFileSync(path.join(root, 'apply-trace'), 'utf8'), 'sample\n');
    assert.equal((await fetch(base + '/status', {headers})).status, 200, 'Sync remains available after routing Push');
    response = await upload('/config/impact', changed, null, main.replace('SCALE="1"', 'SCALE="2"'));
    assert.equal((await response.json()).mode, 'restart', 'Wizard must announce a main configuration restart');
    fs.writeFileSync(path.join(root, 'fail-apply'), 'fail');
    response = await upload('/config/zip', project); assert.equal(response.status, 500);
    assert.equal(fs.readFileSync(projectFile, 'utf8'), changed, 'failed apply restores the previous saved project');
    assert.equal(fs.readFileSync(mainFile, 'utf8'), main);
    assert.equal((await fetch(base + '/status', {headers})).status, 200);
    log('PASS: authenticated preflight, stale-plan rejection, route-only Push availability, scoped apply and failed-apply saved-state rollback.');
  } finally {
    console.log = log; if (application) await application.close(); fs.rmSync(root, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
