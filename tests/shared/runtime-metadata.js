'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { verifyRoutedBuild, verifyPredecessorRoutes, verifyOriginal, receipt, routedBuildStage } = require('../e2e/routed-build-metadata');

test('routed upgrade metadata binds both TLS names, independent versions and historical index bytes', async () => {
  const wizard = {version:'2.1.0', revision:'a'.repeat(40), createdAt:'2026-11-01T00:00:00.000Z', buildId:'123'};
  const current = {'/controller-runtime.json': JSON.stringify({version:'2.1.1'}), '/wizard-build.json': JSON.stringify(wizard)};
  const index = '<!doctype html><html lang="en">Previous Wizard</html>';
  let responses = current;
  const candidate = {
    url:'https://sync.candidate.test', spec:{buildMetadata:{controller:{version:'2.1.1'},wizard}},
    request:async (url, options) => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://wizard.candidate.test');
      assert.deepEqual(options.headers, {Host:'wizard.candidate.test'});
      return {status:200, body:responses[parsed.pathname]};
    },
    inner:async args => {
      assert.deepEqual(args,['exec','system_wizard_1','sha256sum','/usr/share/nginx/html/index.html']);
      return createHash('sha256').update(index).digest('hex') + '  ' + args.at(-1);
    },
  };
  await verifyRoutedBuild(candidate);
  responses = {...current, '/controller-runtime.json': JSON.stringify({version:wizard.version})};
  await assert.rejects(verifyRoutedBuild(candidate), /routed-controller-version-mismatch/);
  responses = {'/controller-runtime.json':index, '/wizard-build.json':index};
  await verifyPredecessorRoutes(candidate);
  responses['/wizard-build.json'] = current['/wizard-build.json'];
  await assert.rejects(verifyPredecessorRoutes(candidate), /historical-wizard-route-mismatch/);
});
const {
  candidateBuildMetadata, candidateBuildLabels, installWizardBuildInput,
} = require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');
const {
  embeddedControllerVersion, runningControllerIdentity, runningControllerVersion,
} = require('../../apps/bootstrapper/dist/common/runtime/controllerVersion');
const {
  listenForControllerMetadata,
} = require('../../apps/bootstrapper/dist/api/runtime/controllerMetadata');
const { verifyPreparedBuildMetadata } = require('../e2e/prepare-images');
const { requireRoutedMetadataEvidence, readRoutedMetadataEvidence } =
  require('../../apps/bootstrapper/dist/modules/release/routedMetadataEvidence');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-metadata-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const [fromVersion, version, sameLayout] of [
  ['2.0.1', '2.1.0', false],
  ['2.1.0', '2.1.1', true],
  ['2.1.1', '2.2.0', true],
])
test(version + ' binds ordered routed metadata observations to both runs, native images and exact source build', async t => {
  const root = directory(t);
  const image = character => 'sha256:' + character.repeat(64);
  const source = {sourceRevision:'a'.repeat(40), sourceTree:'b'.repeat(40),
    sourceLayout:'system-monorepo-v2', wizardSourceTree:'c'.repeat(40)};
  const ci = {projectId:17, pipelineId:41, candidateJobId:42};
  const env = {CI_JOB_ID:'42', CI_JOB_STARTED_AT:'2026-01-02T00:00:00Z'};
  const runId = 'a'.repeat(24), recoveredId = 'b'.repeat(24);
  const imageIds = {candidate:image('1'), wizard:image('2')};
  const metadata = candidateBuildMetadata(version, source.sourceRevision, env);
  const build = {controllerVersion:version, wizard:metadata};
  const originalCandidate = {id:runId, url:'http://candidate.invalid', evidence:{}, spec:{...source, ciIdentity:ci, fullAcceptance:true,
    buildMetadata:{controller:metadata, wizard:metadata}, images:{candidate:{id:imageIds.candidate}, wizard:{id:imageIds.wizard}}},
    inner:async args => {
      assert.deepEqual(args,['container','inspect','--format','{{.Image}}','system_bootstrapper_1','system_wizard_1']);
      return imageIds.candidate+'\n'+imageIds.wizard;
    },
    request:async url => ({status:200, body:JSON.stringify(new URL(url).pathname==='/wizard-build.json' ? metadata : {version})}),
  };
  const originalObservation = {phase:'original', sourceRevision:source.sourceRevision,
    controllerImageId:imageIds.candidate, wizardImageId:imageIds.wizard, ...build};
  const initial = receipt(originalCandidate, [originalObservation]);
  await verifyOriginal(originalCandidate);
  assert.deepEqual(originalCandidate.evidence.routedMetadata, initial);
  await assert.rejects(verifyOriginal({...originalCandidate, inner:async()=>image('9')+'\n'+imageIds.wizard}),
    /routed-runtime-metadata-evidence-invalid/);
  const previousBuild = candidateBuildMetadata(fromVersion, 'd'.repeat(40), {
    CI_JOB_ID: '333', CI_JOB_STARTED_AT: '2026-01-01T00:00:00Z',
  });
  const previous = {fromVersion, toVersion:version, fromSourceRevision:previousBuild.revision,
    fromControllerImageId:image('3'), fromWizardImageId:image('4'),
    ...(sameLayout ? {fromCandidateJobId:333, fromImageCreatedAt:previousBuild.createdAt} : {})};
  const historical = {sourceRevision:previous.fromSourceRevision, controllerImageId:previous.fromControllerImageId,
    wizardImageId:previous.fromWizardImageId,
    ...(sameLayout ? {controllerVersion:fromVersion, wizard:previousBuild} : {indexSha256:'a'.repeat(64)})};
  const target = {...initial.observations[0]};
  const observations = [{...historical, phase:'predecessor'}, {...target, phase:'successor'},
    {...historical, phase:'paired-rollback'}, {...historical, phase:'restarted'}, {...target, phase:'recovered'}];
  const original = {runId, ...source, ciIdentity:ci, images:imageIds, fullAcceptance:true,
    results:[{name:routedBuildStage,status:'passed'}], evidence:{gitlabUpgrade:{}, routedMetadata:initial, recovery:{runId:recoveredId}}};
  const transition = {...initial, runId:recoveredId, observations};
  const recovered = {...original, runId:recoveredId, guidedPreviewReceipt:original,
    results:[{name:'public-release-upgrade-' + fromVersion.replaceAll('.', '-') + '-to-' + version.replaceAll('.', '-'),status:'passed'}],
    evidence:{gitlabUpgrade:{}, publicUpgrade:previous, routedMetadata:transition}};
  const output = path.join(root,'test-results/e2e',runId);
  fs.mkdirSync(output,{recursive:true});
  const verify = (first=original, second=recovered, environment=env, selectedVersion=version) => {
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(first));
    return requireRoutedMetadataEvidence(root,source,ci,second,selectedVersion,environment);
  };
  assert.deepEqual(verify(),{controller:metadata,wizard:metadata});
  const amended = patch => ({...recovered,evidence:{...recovered.evidence,routedMetadata:{...transition,...patch}}});
  for (const bad of [{observations:observations.slice(1)}, {observations:[observations[1],observations[0],...observations.slice(2)]},
    {runId}, {candidateJobId:43}, {sourceTree:'e'.repeat(40)},
    {observations:observations.map((row,index)=>index===2?{...row,indexSha256:'b'.repeat(64)}:row)},
    {observations:observations.map((row,index)=>index===2?{...row,sourceRevision:source.sourceRevision}:row)},
    {observations:observations.map((row,index)=>index===4?{...row,wizardImageId:image('4')}:row)},
    {observations:observations.map((row,index)=>index===1?{...row,wizard:{...metadata,buildId:'41'}}:row)}]) {
    assert.throws(()=>verify(original,amended(bad)),/routed runtime metadata|wizard-build-output-mismatch/);
  }
  if (sameLayout) {
    for (const [key, value] of Object.entries({fromCandidateJobId: undefined,
      fromImageCreatedAt: undefined, fromVersion: '2.0.1'})) {
      const publicUpgrade = {...previous, [key]:value};
      assert.throws(()=>verify(original,{...recovered,evidence:{...recovered.evidence,publicUpgrade}}),
        /routed runtime metadata/, key);
    }
    for (const [key, value] of Object.entries({revision:source.sourceRevision, createdAt:metadata.createdAt,
      buildId:metadata.buildId, version})) {
      const wrongBuild = {...observations[3], wizard:{...previousBuild, [key]:value}};
      assert.throws(()=>verify(original,amended({observations:observations.map((row,index)=>index===3?wrongBuild:row)})),
        /routed runtime metadata|wizard-build-output-mismatch/, key);
    }
    const oldPage = {phase:'predecessor', sourceRevision:previous.fromSourceRevision,
      controllerImageId:previous.fromControllerImageId, wizardImageId:previous.fromWizardImageId, indexSha256:'a'.repeat(64)};
    assert.throws(()=>verify(original,amended({observations:[oldPage,...observations.slice(1)]})),/routed runtime metadata/);
    assert.throws(()=>verify(original,{...recovered,results:[{name:'public-release-upgrade-2-0-1-to-2-1-0',status:'passed'}]}),
      /routed runtime metadata/);
  }
  assert.throws(()=>verify({...original,results:[]}),/routed runtime metadata/);
  assert.throws(()=>verify({...original,results:[...original.results,...original.results]}),/routed runtime metadata/);
  assert.throws(()=>verify(original,{...recovered,results:[]}),/routed runtime metadata/);
  assert.throws(()=>verify(original,{...recovered,images:{...imageIds,candidate:image('9')}}),/routed runtime metadata/);
  assert.throws(()=>verify(original,recovered,{...env,CI_JOB_STARTED_AT:'2026-01-03T00:00:00Z'}),/wizard-build-output-mismatch/);
  assert.equal(verify({...original,results:[]},recovered,{},'2.0.1'),undefined);
  assert.deepEqual(readRoutedMetadataEvidence({...transition,body:'private',observations:observations.map(row=>({...row,url:'private'}))}),transition);
});

test('candidate OCI labels and embedded bytes must match independently selected source identities', t => {
  const env = { CI_JOB_ID: '42', CI_JOB_STARTED_AT: '2026-01-02T03:04:05+00:00', CI_SERVER_URL: 'https://private.test' };
  const controller = candidateBuildMetadata('2.0.1\n', 'a'.repeat(40), env);
  const wizard = candidateBuildMetadata('2.0.2\n', 'b'.repeat(40), env);
  assert.equal(wizard.createdAt, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(Object.keys(wizard), ['version', 'revision', 'createdAt', 'buildId']);
  const context = directory(t);
  const input = installWizardBuildInput(context, wizard);
  assert.deepEqual(JSON.parse(fs.readFileSync(input)), wizard);
  assert.throws(() => installWizardBuildInput(context, controller), { code: 'EEXIST' });
  assert.deepEqual(JSON.parse(fs.readFileSync(input)), wizard);
  assert.throws(() => candidateBuildMetadata('v2.0.1', controller.revision, env));
  for (const update of [
    { CI_JOB_ID: '01' }, { CI_JOB_ID: '9007199254740992' }, { CI_JOB_STARTED_AT: undefined },
    { CI_JOB_STARTED_AT: '2026-02-31T03:04:05Z' }, { CI_JOB_STARTED_AT: 'yesterday' },
  ]) {
    assert.throws(() => candidateBuildMetadata('2.0.1', controller.revision, { ...env, ...update }), /metadata-invalid/);
  }

  const tags = { candidate: 'controller', wizard: 'wizard' };
  function imageExecute({ wizardVersion = wizard.version, stale = false, secret = false } = {}) {
    return (binary, args) => {
      assert.equal(binary, 'docker');
      if (args[0] === 'image') {
        const metadata = args.at(-1) === 'controller' ? controller : { ...wizard, version: wizardVersion };
        return JSON.stringify(candidateBuildLabels(metadata));
      }
      assert.deepEqual(args.slice(0, 5), ['run', '--rm', '--network', 'none', '--memory']);
      if (args.at(-1) === '/system/VERSION') return stale ? '1.2.3\n' : controller.version + '\n';
      assert.deepEqual(args.slice(-2), ['wizard', '/usr/share/nginx/html/wizard-build.json']);
      return JSON.stringify({ ...wizard, ...(secret ? { secret: 'unexpected' } : {}) });
    };
  }
  verifyPreparedBuildMetadata(tags, controller, wizard, [], imageExecute());
  assert.throws(() => verifyPreparedBuildMetadata(tags, controller, wizard, [], imageExecute({ wizardVersion: '1.0.0' })), /labels-mismatch/);
  assert.throws(() => verifyPreparedBuildMetadata(tags, controller, wizard, [], imageExecute({ stale: true })), /version-mismatch/);
  assert.throws(() => verifyPreparedBuildMetadata(tags, controller, wizard, [], imageExecute({ secret: true })), /output-mismatch/);
});

test('native diagnostic reads the running Controller image and rejects a replaced or unlabeled image', async () => {
  const container = 'a'.repeat(64), image = 'sha256:' + 'b'.repeat(64);
  const identity = container + ' ' + image;
  for (const [started, id, label, readback, version] of [
    [identity, image, '2.0.1', identity, '2.0.1'],
    [identity, image, '2.1.0', identity, '2.1.0'],
    [identity, image, '2.0.1', identity, '2.0.1'],
    [identity, image, undefined, identity, null],
    [identity, image, '2.0.1\n', identity, null],
    [identity, 'sha256:' + 'f'.repeat(64), '2.0.1', identity, null],
    [identity, image, '2.0.1', '', null],
    ['', image, '', '', null],
  ]) {
    let observations = 0;
    const inspect = async args => {
      if (args[0] === 'image') {
        assert.deepEqual(args.slice(0, 3), ['image', 'inspect', '--format']);
        assert.equal(args.at(-1), image);
        return JSON.stringify({ id, version: label }) + '\n';
      }
      assert.deepEqual(args.slice(0, 3), ['container', 'inspect', '--format']);
      assert.match(args[3], /\.State\.Running.*\/system_bootstrapper_1.*com\.docker\.compose\.project.*system.*com\.docker\.compose\.service.*bootstrapper.*com\.docker\.compose\.container-number.*1/);
      assert.equal(args.at(-1), 'system_bootstrapper_1');
      return (observations++ === 0 ? started : readback) + '\n';
    };
    assert.deepEqual(await runningControllerIdentity(inspect), version === null ? null : {containerId: container, imageId: image, version});
    observations = 0;
    assert.equal(await runningControllerVersion(inspect), version);
  }
  assert.equal(await runningControllerVersion(async () => { throw Error('offline'); }), null);
});

function request(socketPath, url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: url, method }, response => {
      let body = '';
      response.setEncoding('utf8').on('data', bytes => { body += bytes; });
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    req.once('error', reject);
    req.end();
  });
}

test('dedicated Controller socket exposes only the embedded version and handles stale or foreign paths', async t => {
  const dir = directory(t), socketPath = path.join(dir, 'controller-runtime.sock');
  const runtimeVersion = embeddedControllerVersion();
  assert.match(runtimeVersion, /^\d+\.\d+\.\d+$/);
  fs.chmodSync(dir, 0o777);
  await assert.rejects(listenForControllerMetadata(dir), /directory-invalid/);
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(socketPath, 'foreign');
  await assert.rejects(listenForControllerMetadata(dir), /socket-busy/);
  assert.equal(fs.readFileSync(socketPath, 'utf8'), 'foreign');
  fs.unlinkSync(socketPath);

  const previous = spawn(process.execPath, [
    '-e', 'require("node:net").createServer().listen(process.argv[1], () => process.send("ready"));',
    socketPath,
  ], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => previous.kill('SIGKILL'));
  await once(previous, 'message');
  const exited = once(previous, 'exit');
  previous.kill('SIGKILL');
  await exited;
  assert(fs.lstatSync(socketPath).isSocket());
  await assert.rejects(request(socketPath, '/runtime-version'), { code: 'ECONNREFUSED' });

  const stop = await listenForControllerMetadata(dir);
  try {
    const observation = await request(socketPath, '/runtime-version');
    assert.equal(observation.status, 200);
    assert.equal(observation.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(observation.body), { version: runtimeVersion });
    assert.equal((await request(socketPath, '/config')).status, 404);
    assert.equal((await request(socketPath, '/runtime-version', 'POST')).status, 404);
    await assert.rejects(listenForControllerMetadata(dir), /socket-busy/);
    assert.equal(fs.lstatSync(socketPath).mode & 0o777, 0o666);
  } finally {
    await stop();
  }
  assert(!fs.existsSync(socketPath));
  await assert.rejects(request(socketPath, '/runtime-version'), { code: 'ENOENT' });
});
