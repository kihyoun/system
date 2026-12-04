'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {publishedSource, download, prepare, archiveConfigDigest, prepareSource, readConfiguration, run, preserved, replaceController, replaceControllerAndWait, webReconciliation, controllerFixture, waitForServices, NativeCLI, recoveryFaultReadback, interruptedRecovery} = require('../e2e/public-upgrade');
const {preparationFailure} = require('../e2e/prepare-images');
const edge = require('../../infrastructure/releases/upgrade-paths.json').transitions.find(row => row.to === fs.readFileSync(path.join(__dirname, '../../VERSION'), 'utf8').trim());
const {isGuidedPublicUpgradeEdge, guidedPublicUpgradeRoute} = require('../../apps/bootstrapper/dist/modules/release/publicUpgradeEvidence');
const {candidateBuildLabels} = require('../../apps/bootstrapper/dist/common/runtime/buildMetadata');
const {layoutEvidenceKey} = require('../e2e/prebuilt-layout');
const guidedEdge = isGuidedPublicUpgradeEdge(edge.from, edge.to);
const modernEdge = guidedPublicUpgradeRoute(edge.to)?.layoutHandoff === 'releasedLayoutCompatible';
const buildTime = '2026-01-01T00:00:00.000Z';
const id = char => 'sha256:' + char.repeat(64);
const faultWrapper = guided => 'public-upgrade-native-' + (guided ? 'guided-recover-paired' : 'recover') + '-docker-compose-up-failed';
test('paired upgrade and rollback compare the restored Beta authorization without returning its payload', t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'paired-upgrade-binding-'));
  t.after(() => fs.rmSync(state, {recursive: true, force: true}));
  const projects = path.join(state, '.projects.env');
  fs.mkdirSync(projects);
  fs.writeFileSync(path.join(state, '.docker.env'), 'example');
  fs.writeFileSync(path.join(projects, '.wizard.env'), 'wizard');
  const before = readConfiguration(state, false);
  assert.deepEqual(before, {'.docker.env': 'example', '.projects.env/.wizard.env': 'wizard'});
  assert.throws(() => readConfiguration(state, true), /public-upgrade-configuration-changed/);
  const binding = path.join(projects, '.wizard.env.system-beta.json'), content = '{"candidateJobId":42}';
  fs.writeFileSync(binding, content, {mode: 0o600});
  const original = readConfiguration(state, true);
  assert.deepEqual(original, {...before, systemBetaBindingSha256: crypto.createHash('sha256').update(content).digest('hex')});
  fs.writeFileSync(binding, content + '\n');
  assert.notEqual(preserved(readConfiguration(state, true)), preserved(original));
  fs.unlinkSync(binding);
  assert.throws(() => readConfiguration(state, true), /public-upgrade-configuration-changed/);
});
function fixture(modern = modernEdge) {
  const metadata = {format: 'system-accepted-release-v1', version: edge.from, tag: 'v' + edge.from, platform: 'linux/amd64',
    source: {repository: 'https://github.com/example/system.git', revision: 'a'.repeat(40), tree: 'b'.repeat(40),
      ...(modern ? {sourceLayout:'system-monorepo-v2',wizardSourceTree:'c'.repeat(40)} : {wizardRevision:'c'.repeat(40)})},
    acceptance: {requiredChecksPassed: true, controllerWizardSameAttempt: true, candidateJobId: 31},
    images: {controller: {reference: 'example/system@' + id('1'), imageId: id('3'), configDigest: id('3')},
      wizard: {reference: 'example/wizard@' + id('2'), imageId: id('4'), configDigest: id('4')}}};
  return metadata;
}
function controllerBaseline() {
  return {Config: {Env: ['PATH=/inherited/bin', 'BOOTSTRAPPER_IMAGE=old-controller', 'WIZARD_IMAGE=old-wizard',
    'SYSTEM_BOOTSTRAPPER_STAGED_CONTROLLER=', 'PERSISTENT_DIR=/old-live', 'SEED_DIR=/old-seed',
    'GITLAB_IMAGE=old-gitlab', 'GITLAB_RUNNER_IMAGE=old-runner', 'NGINX_IMAGE=old-proxy',
    "GITLAB_OMNIBUS_CONFIG=puma['worker_processes'] = 2", 'GITLAB_RUNNER_HELPER_IMAGE=candidate-helper:under-test',
    'SYSTEM_WIZARD_ENVIRONMENT_IMAGE=' + id('5')]}, HostConfig: {ExtraHosts: ['gitlab.candidate.test:host-gateway']}};
}
test('manual controller replacement remains discoverable by native Compose without copying image identity labels', async () => {
  const candidate = {inner: async args => calls.push(args)}, calls = [];
  for (const existing of [undefined, {'com.docker.compose.config-hash': 'a'.repeat(64),
    'com.docker.compose.container-number': '9', 'com.docker.compose.oneoff': 'True',
    'com.docker.compose.project': 'old-project', 'com.docker.compose.service': 'old-service',
    'com.docker.compose.project.working_dir': '/native/source', 'com.docker.compose.image': id('2'),
    'org.opencontainers.image.revision': 'b'.repeat(40), 'org.system-bootstrapper.test-job': '31'}]) {
    calls.length = 0;
    const baseline = {...controllerBaseline(), Mounts: [], HostConfig: {RestartPolicy: {Name: 'always'}},
      Config: {...controllerBaseline().Config, Labels: existing}};
    const before = JSON.stringify(baseline);
    await replaceController(candidate, baseline, id('3'));
    assert.deepEqual(calls.map(args => args[0]), ['stop', 'rm', 'create', 'start']);
    const args = calls[2], labels = Object.fromEntries(args.flatMap((value, index) =>
      value === '--label' ? [[args[index + 1].split('=')[0], args[index + 1].slice(args[index + 1].indexOf('=') + 1)]] : []));
    assert.equal(labels['com.docker.compose.project'], 'system');
    assert.equal(labels['com.docker.compose.service'], 'bootstrapper');
    assert.equal(labels['com.docker.compose.container-number'], '1');
    assert.equal(labels['com.docker.compose.oneoff'], 'False');
    assert.match(labels['com.docker.compose.config-hash'], /^[a-f0-9]{64}$/);
    assert(!Object.hasOwn(labels, 'com.docker.compose.image'));
    assert(Object.keys(labels).every(key => key.startsWith('com.docker.compose.')));
    if (existing) {
      assert.equal(labels['com.docker.compose.config-hash'], existing['com.docker.compose.config-hash']);
      assert.equal(labels['com.docker.compose.project.working_dir'], '/native/source');
    }
    assert.equal(JSON.stringify(baseline), before);
  }
});
test('public upgrade fixture uses the native Compose mount syntax for paired recovery', async () => {
  const calls = [], candidate = {inner: async args => calls.push(args)};
  const fixture = '/recovered-data/platform/fixture';
  const baseline = {...controllerBaseline(), HostConfig: {...controllerBaseline().HostConfig, RestartPolicy: {Name: 'always'}}, Mounts: [
    {Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', Mode: '', RW: true, Propagation: 'rprivate'},
    {Type: 'bind', Source: '/old-live/host/letsencrypt', Destination: '/host-letsencrypt', Mode: '', RW: true, Propagation: 'rprivate'},
    {Type: 'bind', Source: '/old-live/runners', Destination: '/old-live/runners', Mode: '', RW: true, Propagation: 'rprivate'},
    {Type: 'volume', Name: 'system_configuration', Source: '/var/lib/docker/volumes/system_configuration/_data', Destination: '/state', Driver: 'local', Mode: 'z', RW: true, Propagation: ''},
  ]};
  const before = JSON.stringify(baseline);
  const values = (args, flag) => args.flatMap((value, index) => value === flag ? [args[index + 1]] : []);
  await replaceController(candidate, baseline, id('3'), fixture);
  assert.deepEqual(calls.map(args => args[0]), ['stop', 'rm', 'create', 'start']);
  assert.deepEqual(values(calls[2], '--mount'), [
    'type=bind,src=/old-live/host/letsencrypt,dst=/host-letsencrypt',
    'type=bind,src=/old-live/runners,dst=/old-live/runners',
  ]);
  assert.deepEqual(values(calls[2], '--volume'), [
    '/var/run/docker.sock:/var/run/docker.sock:rw',
    'system_configuration:/state:rw',
    ...controllerFixture(baseline, fixture).services.bootstrapper.volumes,
  ]);
  assert.equal(JSON.stringify(baseline), before);
  calls.length = 0;
  await replaceController(candidate, baseline, id('3'));
  assert.equal(values(calls[2], '--mount').length, baseline.Mounts.length);
  assert.deepEqual(values(calls[2], '--volume'), []);
});
test('controller override retains fixture adapters while native Compose owns images, storage and staged startup', () => {
  const baseline = controllerBaseline(), before = JSON.stringify(baseline);
  const selected = controllerFixture(baseline, '/recovered-data/platform/fixture').services.bootstrapper;
  assert.deepEqual(Object.keys(selected.environment).sort(), ['GITLAB_OMNIBUS_CONFIG', 'GITLAB_RUNNER_HELPER_IMAGE',
    'SYSTEM_PUBLIC_UPGRADE_FIXTURE', 'SYSTEM_WIZARD_ENVIRONMENT_IMAGE']);
  const core = fs.readFileSync(path.resolve(__dirname, '../../infrastructure/system/docker-compose.yml'), 'utf8');
  const environment = core.split('    environment:\n')[1].split('    volumes:\n')[0];
  const nativeKeys = [...environment.matchAll(/^      ([A-Z_]+):/gm)].map(match => match[1]);
  assert(nativeKeys.includes('SYSTEM_BOOTSTRAPPER_STAGED_CONTROLLER'));
  assert(nativeKeys.includes('WIZARD_IMAGE'));
  assert.deepEqual(nativeKeys.filter(key => Object.hasOwn(selected.environment, key)), ['SYSTEM_WIZARD_ENVIRONMENT_IMAGE']);
  assert.equal(selected.environment.GITLAB_OMNIBUS_CONFIG, "puma['worker_processes'] = 2");
  assert.deepEqual(selected.extra_hosts, baseline.HostConfig.ExtraHosts);
  assert.equal(selected.network_mode, 'bridge');
  assert(selected.volumes.every(value => value.startsWith('/recovered-data/platform/fixture')));
  assert.equal(JSON.stringify(baseline), before);
});
test('native upgrade waits for selected images and Docker health after recreation and refuses OOM without retrying', async () => {
  const {Candidate} = require('./disposable-candidate');
  let time = 0, inspections = 0;
  const names = ['system_bootstrapper_1', 'system_web_1', 'system_gitlab_1', 'system_wizard_1', 'runner_docker_1'];
  const healthy = names.map(name => ({Name: '/' + name, State: {Running: true, OOMKilled: false,
    ...(name === 'system_gitlab_1' ? {Health: {Status: 'healthy'}} : {})}}));
  let sample = () => {
    if (inspections === 1) throw Error('missing-container-during-recreate');
    if (inspections === 2) return healthy.map(row => row.Name === '/system_gitlab_1' ?
      {...row, State: {...row.State, Health: {Status: 'starting'}}} : row);
    return healthy;
  };
  const candidate = {deadline: 100000, now: () => time, sleep: async milliseconds => { time += milliseconds; },
    wait: Candidate.prototype.wait, inner: async args => {
      assert.deepEqual(args, ['inspect', ...names]); inspections++; return JSON.stringify(sample());
    }};
  await waitForServices(candidate, 3000);
  assert.equal(inspections, 3);
  for (const value of [[], healthy.map(row => ({...row, State: {...row.State, Health: {Status: 'starting'}}}))]) {
    inspections = 0; sample = () => value;
    await assert.rejects(waitForServices(candidate, 2000), /^Error: readiness-timeout$/);
    assert.equal(inspections, 2);
  }
  const selected = Object.fromEntries(names.map((name, index) => [name, id(String(index))]));
  const reconciled = healthy.map(row => ({...row, Image: selected[row.Name.slice(1)]}));
  for (const name of names) {
    const stale = reconciled.map(row => row.Name === '/' + name ? {...row, Image: id('f')} : row);
    inspections = 0; sample = () => inspections === 1 ? stale : reconciled;
    await waitForServices(candidate, 3000, selected);
    assert.equal(inspections, 2, 'healthy previous-generation ' + name + ' must not satisfy image readiness');
    inspections = 0; sample = () => stale;
    await assert.rejects(waitForServices(candidate, 2000, selected), /^Error: readiness-timeout$/);
    assert.equal(inspections, 2);
  }
  for (const invalid of [{unknown: id('a')}, {system_wizard_1: 'private-value'}]) {
    inspections = 0;
    await assert.rejects(waitForServices(candidate, 3000, invalid), /public-upgrade-selected-images-differ/);
    assert.equal(inspections, 0, 'invalid expected identities refuse before Docker');
  }
  inspections = 0; sample = () => healthy.map(row => ({...row, State: {...row.State, OOMKilled: true}}));
  await assert.rejects(waitForServices(candidate, 3000), error => error.message === 'public-upgrade-service-oom' && error.noRetry);
  assert.equal(inspections, 1);
  assert.equal(require('./stage-diagnostics').failureReason('public-upgrade-service-oom'), 'public-upgrade-service-oom');
});
test('native readiness reports terminal service exits but permits scheduled restarts',async()=>{
  const {Candidate}=require('./disposable-candidate');
  const names=['system_bootstrapper_1','system_web_1','system_gitlab_1','system_wizard_1','runner_docker_1'];
  const healthy=names.map(name=>({Name:'/'+name,State:{Status:'running',Running:true}}));
  let time=0,inspections=0,sample;
  const candidate={deadline:100000,now:()=>time,sleep:async ms=>{time+=ms;},wait:Candidate.prototype.wait,
    inner:async()=>{inspections++;return JSON.stringify(sample());}};
  const changed=container=>healthy.map((row,index)=>index===0?{...row,...container}:row);
  for(const container of [
    {State:{Status:'dead',Dead:true,ExitCode:137,Error:'private-docker-error'}},
    {State:{Status:'dead',Dead:false,ExitCode:137}},
    {State:{Dead:true,ExitCode:137}},
    {State:{Status:'removing',Dead:true,OOMKilled:true,Running:false,ExitCode:137}},
    {State:{Status:'exited',ExitCode:23},HostConfig:{RestartPolicy:{Name:'no'}}},
    {State:{Status:'exited',ExitCode:0},HostConfig:{RestartPolicy:{Name:'on-failure'}}},
    {State:{Status:'exited',ExitCode:23},RestartCount:2,HostConfig:{RestartPolicy:{Name:'on-failure',MaximumRetryCount:2}}}
  ]){
    inspections=0;sample=()=>changed(container);
    const reason='public-upgrade-service-'+(container.State.OOMKilled?'oom':container.State.Dead||container.State.Status==='dead'?'dead':'exited');
    await assert.rejects(waitForServices(candidate,3000),error=>error.message===reason&&error.noRetry===true&&error.exitCode===container.State.ExitCode);
    assert.equal(inspections,1);assert.equal(require('./stage-diagnostics').failureReason(reason),reason);
  }
  for(const container of [
    {State:{Status:'created',Running:false}},
    {State:{Status:'restarting',Restarting:true}},
    ...['always','unless-stopped'].map(Name=>({State:{Status:'exited',ExitCode:23},HostConfig:{RestartPolicy:{Name}}})),
    {State:{Status:'exited',ExitCode:23},HostConfig:{RestartPolicy:{Name:'on-failure',MaximumRetryCount:0}}},
    {State:{Status:'exited',ExitCode:23},RestartCount:1,HostConfig:{RestartPolicy:{Name:'on-failure',MaximumRetryCount:2}}},
    {State:{Status:'exited',ExitCode:23}}
  ]){
    inspections=0;sample=()=>inspections===1?changed(container):healthy;
    await waitForServices(candidate,3000);assert.equal(inspections,2);
  }
  const selected=Object.fromEntries(names.map((name,index)=>[name,id(String(index))]));
  const reconciled=healthy.map(row=>({...row,Image:selected[row.Name.slice(1)]}));
  for(const image of [selected[names[0]],id('f')]){
   for(const state of [{Status:'removing',Running:false,Dead:true},{Status:'removing',Running:true,Dead:false}]){
    const removing=reconciled.map((row,index)=>index===0?{...row,Image:image,State:state}:row);
    time=0;inspections=0;sample=()=>inspections===1?removing:reconciled;
    await waitForServices(candidate,3000,selected);
    assert.equal(inspections,2,'removal of either selected or stale image waits for the selected healthy replacement');
    assert.equal(time,1000);
    time=0;inspections=0;sample=()=>removing;
    await assert.rejects(waitForServices(candidate,2000,selected),/^Error: readiness-timeout$/);
    assert.equal(inspections,2);assert.equal(time,2000,'permanent removal retains the original readiness budget');
    time=0;inspections=0;sample=()=>removing.map((row,index)=>index===0?{...row,State:{...row.State,OOMKilled:true,ExitCode:137}}:row);
    await assert.rejects(waitForServices(candidate,3000,selected),error=>error.message==='public-upgrade-service-oom'&&error.noRetry===true&&error.exitCode===137);
    assert.equal(inspections,1);assert.equal(time,0,'OOM remains terminal even while Docker reports removal');
   }
  }
});
test('explicit controller reconciliation waits for a new healthy web identity within the existing budget', async () => {
  const {Candidate} = require('./disposable-candidate');
  const names = ['system_bootstrapper_1', 'system_web_1', 'system_gitlab_1', 'system_wizard_1', 'runner_docker_1'];
  const selected = {system_bootstrapper_1: id('3'), system_wizard_1: id('4')};
  const oldId = 'a'.repeat(64), newId = 'b'.repeat(64), imageId = id('7');
  const web = {previousId: oldId, imageId, controllerImageId: selected.system_bootstrapper_1};
  const state = {Status: 'running', Running: true, OOMKilled: false, Dead: false, Paused: false, Restarting: false, ExitCode: 0};
  const healthy = names.map((name, index) => ({Name: '/' + name, Id: name === 'system_web_1' ? newId : String(index + 1).repeat(64),
    Image: selected[name] || imageId, State: {...state, Health: {Status: 'healthy'}}, HostConfig: {RestartPolicy: {Name: 'no'}}}));
  const sampleWeb = (previousId, changes = {}) => healthy.map(row => row.Name === '/system_web_1' ?
    {...row, Id: previousId, ...changes} : row);
  let time = 0, inspections = 0, sample;
  const candidate = {spec: {images: {nginx: {id: imageId}}}, deadline: 100000, now: () => time,
    sleep: async milliseconds => { time += milliseconds; }, wait: Candidate.prototype.wait,
    inner: async args => { assert.deepEqual(args, ['inspect', ...names]); inspections++; return JSON.stringify(sample()); }};
  const sequence = [
    sampleWeb(oldId),
    sampleWeb(oldId, {State: {...state, Status: 'exited', Running: false}}),
    undefined,
    sampleWeb(oldId, {State: {...state, Status: 'removing', Running: false}}),
    healthy,
  ];
  sample = () => {
    const value = sequence[inspections - 1];

    if (!value) {
      throw Error('missing-web-during-native-recreate');
    }

    return value;
  };
  await waitForServices(candidate, 6000, selected, web);
  assert.equal(inspections, 5);
  assert.equal(time, 4000, 'Old healthy, clean exit, absence and removal all await the new healthy identity.');
  time = 0; inspections = 0; sample = () => sampleWeb(oldId);
  await assert.rejects(waitForServices(candidate, 2000, selected, web), /^Error: readiness-timeout$/);
  assert.equal(time, 2000, 'The old healthy identity never satisfies readiness or extends the budget.');
  for (const invalid of [
    {...web, previousId: 'invalid'}, {...web, imageId: 'invalid'}, {...web, controllerImageId: id('f')},
  ]) {
    inspections = 0;
    await assert.rejects(waitForServices(candidate, 2000, selected, invalid), /public-upgrade-selected-images-differ/);
    assert.equal(inspections, 0);
  }
  const exited = {Status: 'exited', Running: false, OOMKilled: false, Dead: false, ExitCode: 0};
  const badCases = [
    sampleWeb(newId, {State: exited}),
    sampleWeb(oldId, {State: {...exited, ExitCode: 23}}),
    sampleWeb(oldId, {State: {...exited, OOMKilled: true}}),
    sampleWeb(oldId, {State: {...exited, Dead: true}}),
    sampleWeb(newId, {State: {...exited, OOMKilled: true}}),
    sampleWeb(newId, {State: {...exited, Dead: true}}),
    sampleWeb(newId, {State: {...exited, Status: 'removing', Dead: true}}),
    sampleWeb(oldId, {Image: id('f'), State: exited}),
    sampleWeb(newId, {Image: id('f')}),
    sampleWeb('invalid'),
    sampleWeb(oldId, {Name: '/unrelated', State: exited}),
    sampleWeb(oldId, {State: exited}).map(row => row.Name === '/system_bootstrapper_1' ? {...row, Image: id('f')} : row),
    sampleWeb(oldId, {State: exited}).map(row => row.Name === '/system_bootstrapper_1' ? {...row, State: exited} : row),
    sampleWeb(oldId, {State: exited}).map(row => row.Name === '/runner_docker_1' ? {...row, State: exited} : row),
  ];
  for (const rows of badCases) {
    time = 0; inspections = 0; sample = () => rows;
    await assert.rejects(waitForServices(candidate, 6000, selected, web), error => error.noRetry === true);
    assert.equal(inspections, 1, 'Foreign/new exits, wrong images, failed controllers and real failures remain terminal.');
    assert.equal(time, 0);
  }
  sample = () => sampleWeb(newId, {State: {...exited, Dead: true, OOMKilled: true, ExitCode: 137}});
  await assert.rejects(waitForServices(candidate, 6000, selected, web),
    error => error.message === 'public-upgrade-service-oom' && error.exitCode === 137 && error.noRetry === true);
  time = 0; inspections = 0;
  sample = () => inspections === 1 ? sampleWeb(newId, {State: {...state, Health: {Status: 'starting'}}}) : healthy;
  await waitForServices(candidate, 3000, selected, web);
  assert.equal(inspections, 2, 'The replacement must pass its own health gate.');
});
test('controller replacement captures only its exact running owned web before any mutation and waits once', async () => {
  const selected = {system_bootstrapper_1: id('3'), system_wizard_1: id('4')}, oldId = 'a'.repeat(64);
  const web = {Name: '/system_web_1', Id: oldId, Image: id('7'),
    State: {Status: 'running', Running: true, OOMKilled: false, Dead: false, Paused: false, Restarting: false}};
  let sample = [web];
  const calls = [], candidate = {spec: {images: {nginx: {id: id('7')}}},
    inner: async args => { calls.push(args); return JSON.stringify(sample); }};
  assert.deepEqual(await webReconciliation(candidate, selected), {previousId: oldId, imageId: id('7'), controllerImageId: id('3')});
  const baseline = {...controllerBaseline(), Mounts: [], HostConfig: {RestartPolicy: {Name: 'always'}}};
  for (const rows of [[], [web, web], [null], [{...web, Name: '/other'}], [{...web, Id: 'invalid'}],
    [{...web, Image: id('f')}], ...[
      {...web.State, Status: 'exited'}, {...web.State, Running: false}, {...web.State, OOMKilled: true},
      {...web.State, Dead: true}, {...web.State, Paused: true}, {...web.State, Restarting: true},
      {...web.State, Health: {Status: 'starting'}},
    ].map(state => [{...web, State: state}])]) {
    sample = rows; calls.length = 0;
    await assert.rejects(replaceControllerAndWait(candidate, baseline, id('3'), id('4')), /public-upgrade-selected-images-differ/);
    assert(calls.every(args => args[0] === 'inspect'), 'Invalid baseline refuses before stop/remove/create/start.');
  }
  sample = [web]; calls.length = 0;
  let waits = 0;
  candidate.wait = async (check, milliseconds) => {
    assert.equal(milliseconds, 600000);
    waits++;
    sample = ['system_bootstrapper_1', 'system_web_1', 'system_gitlab_1', 'system_wizard_1', 'runner_docker_1'].map((name, index) => ({
      ...web, Name: '/' + name, Id: name === 'system_web_1' ? 'b'.repeat(64) : String(index + 1).repeat(64), Image: selected[name] || id('7')
    }));
    assert.equal(await check(), true);
  };
  await replaceControllerAndWait(candidate, baseline, id('3'), id('4'));
  assert.deepEqual(calls.map(args => args[0]), ['inspect', 'stop', 'rm', 'create', 'start', 'inspect']);
  assert.equal(waits, 1, 'One native replacement consumes exactly its existing readiness budget once.');
});
test('previous public fixture is selected explicitly and redirects stay anonymous on approved TLS origins', async () => {
  const metadata = fixture();
  assert.deepEqual(await download('example/system', edge.from, async () => Response.json(metadata)), metadata);
  await assert.rejects(download('example/system', edge.from, async () => new Response(null, {status: 302, headers: {location: 'http://attacker.invalid/file'}})), /redirect/);
  await assert.rejects(download('example/system', edge.from, async () => new Response(null, {status: 404})), /unavailable/);
});
test('published predecessor layout selects its exact Wizard identity and rejects conflicting fields', async () => {
  const metadata = fixture();
  const {wizardRevision, ...source} = fixture(false).source;
  metadata.source = {...source, sourceLayout: 'system-monorepo-v1', wizardSourceTree: 'd'.repeat(40)};
  assert.deepEqual(await download('example/system', edge.from, async () => Response.json(metadata)), metadata);
  assert.equal(publishedSource(metadata).wizardSourceTree, 'd'.repeat(40));
  metadata.source.wizardRevision = wizardRevision;
  await assert.rejects(download('example/system', edge.from, async () => Response.json(metadata)), /identity-invalid/);
});
test('image preparation verifies manifest/config independently of the exact accepted daemon ID before saving archives', async () => {
  const metadata = fixture(), calls = [];
  let corrupt = image => image, badManifest = false, metadataRole;
  const inspectManifest = async (repository, digest) => {
    calls.push(['manifest', repository, digest]);
    const row = metadata.images[repository.endsWith('wizard') ? 'wizard' : 'controller'];
    return {digest, configDigest: badManifest ? id('f') : row.configDigest};
  };
  const execute = (_command, args) => {
    calls.push(args);
    if (args[0] === 'image' && args[1] === 'inspect') {
      const role = args.at(-1).includes('wizard') ? 'wizard' : 'controller';
      const row = metadata.images[role];
      metadataRole = role;
      const build = {version:metadata.version, revision:metadata.source.revision, createdAt:buildTime, buildId:'31'};
      return JSON.stringify([corrupt({Id: row.imageId, Os: 'linux', Architecture: 'amd64', RepoDigests: ['docker.io/' + row.reference],
        Config: {Labels: {
          ...(metadata.source.sourceLayout ? candidateBuildLabels(build) : {
            'org.opencontainers.image.revision': metadata.source[role === 'controller' ? 'revision' : 'wizardRevision'],
          }),
          'org.system-bootstrapper.test-job': '31', 'org.system-bootstrapper.source-revision': metadata.source.revision}}})]);
    }
    return '';
  };
  const invoke = (inspect = inspectManifest) => prepare('/tmp/public-upgrade-fixture',
    {SYSTEM_TEST_PUBLIC_RELEASE_REPOSITORY: 'example/system'}, execute, async () => Response.json(metadata), inspect);
  for (const store of ['classic', 'containerd']) {
    if (store === 'containerd') for (const row of Object.values(metadata.images)) row.imageId = row.reference.split('@')[1];
    calls.length = 0;
    const result = await invoke();
    assert.equal(result.images.previousController.id, metadata.images.controller.imageId);
    if (metadata.source.sourceLayout) {
      const build = {version:metadata.version, revision:metadata.source.revision, createdAt:buildTime, buildId:'31'};
      assert.deepEqual(result.buildMetadata, {controller:build,wizard:build});
    } else {
      assert.equal(result.buildMetadata, undefined);
    }
    assert.equal(calls.filter(args => args[0] === 'image' && args[1] === 'save').length, 2);
    assert.deepEqual(calls[0], ['manifest', 'example/system', id('1')]);
    assert.equal(calls[1][0], 'pull');
  }
  for (const change of [image => { image.Id = id('f'); }, image => { image.Os = 'other'; },
    image => { image.Architecture = 'arm64'; }, image => { image.RepoDigests = []; },
    image => { image.Config.Labels['org.opencontainers.image.revision'] = 'f'.repeat(40); },
    image => { image.Config.Labels['org.system-bootstrapper.test-job'] = '32'; },
    image => { image.Config.Labels['org.system-bootstrapper.source-revision'] = 'f'.repeat(40); }]) {
    corrupt = image => { change(image); return image; };
    await assert.rejects(invoke(), /image-identity-mismatch/);
  }
  metadata.source = fixture(true).source;
  for (const [name, value] of [
    ['org.opencontainers.image.version', '0.0.0'], ['org.system-bootstrapper.build-id', '32'],
    ['org.opencontainers.image.created', '2026-01-02T00:00:00.000Z'],
  ]) {
    corrupt = image => {
      if (metadataRole === 'wizard') image.Config.Labels[name] = value;
      return image;
    };
    await assert.rejects(invoke(), /previous-public-build-metadata-mismatch/);
  }
  corrupt = image => image; badManifest = true; calls.length = 0;
  await assert.rejects(invoke(), /manifest-identity-mismatch/);
  assert.equal(calls.some(args => args[0] === 'pull'), false);
  for (const inspect of [async () => null, async () => ({digest: id('f'), configDigest: id('3')})]) {
    await assert.rejects(invoke(inspect), /manifest-identity-mismatch/);
  }
  await assert.rejects(invoke(async () => { throw Error('private upstream body'); }), /^Error: previous-public-manifest-verification-failed$/);
});
test('released layout probe distinguishes the historical refusal from the nested predecessor resource API', () => {
  const {runInNewContext} = require('node:vm');
  const {releasedLayoutProbe} = require('../e2e/prebuilt-layout');
  const target = '/fixture/source', versions = {'/system/VERSION':'2.1.0', [target + '/VERSION']:'2.1.1'};
  const checked = [];
  const layout = {
    checkoutLayout(root) {
      checked.push(['layout',root]);
      if (root !== '/system') throw Error('unsupported-checkout-layout-version');
      return 'native';
    },
    hasNestedSource(root) { checked.push(['nested',root]); return true; },
    checkoutResource(root, relative) {
      const file = relative === 'package.json' ? 'apps/bootstrapper/package.json' : 'infrastructure/releases/upgrade-paths.json';
      return root + '/' + file;
    },
  };
  const probe = (from,to,key,missing) => {
    const outputs = [];
    const resolve = name => {
      if (name === 'node:assert/strict') return assert;
      if (name === '/system/dist/common/runtime/checkoutLayout') return layout;
      assert.equal(name,'node:fs');
      return { readFileSync: file => versions[file], statSync: file => ({isFile:()=>file !== missing}) };
    };
    runInNewContext('(' + releasedLayoutProbe.toString() + ')(...args)',
      {args:[target,from,to,key],require:resolve,process:{stdout:{write:value=>outputs.push(value)}}});
    return outputs;
  };
  assert.deepEqual(probe('2.1.0','2.1.1',layoutEvidenceKey(fixture(true))),['releasedLayoutCompatible']);
  assert.deepEqual(checked,[['layout','/system'],['nested','/system'],['nested',target]]);
  assert.throws(() => probe('2.1.0','2.1.1','releasedLayoutCompatible', target + '/infrastructure/releases/upgrade-paths.json'));
  versions['/system/VERSION'] = '2.0.1';
  versions[target + '/VERSION'] = '2.1.0';
  assert.deepEqual(probe('2.0.1','2.1.0',layoutEvidenceKey(fixture(false))),['releasedLayoutRefused']);
});

test('modern predecessor routes match accepted image metadata and refuse a stale successor or index', async () => {
  const {verifyPredecessorRoutes} = require('../e2e/routed-build-metadata');
  const metadata = fixture(true);
  const build = {version:'2.1.0', revision:metadata.source.revision, createdAt:buildTime, buildId:'31'};
  const routes = {'/controller-runtime.json':JSON.stringify({version:build.version}),
    '/wizard-build.json':JSON.stringify(build)};
  const candidate = {url:'https://sync.candidate.test', spec:{publicUpgrade:{metadata,buildMetadata:{controller:build,wizard:build}}},
    request:async (url,options) => {
      assert.equal(new URL(url).hostname, 'wizard.candidate.test');
      assert.equal(options.headers.Host,'wizard.candidate.test');
      return {status:200,body:routes[new URL(url).pathname]};
    },
    inner:async () => assert.fail('The predecessor exposes native JSON.')};
  assert.deepEqual(await verifyPredecessorRoutes(candidate), {controllerVersion:'2.1.0',wizard:build});
  routes['/controller-runtime.json'] = JSON.stringify({version:'2.1.1'});
  await assert.rejects(verifyPredecessorRoutes(candidate), /routed-controller-version-mismatch/);
  routes['/controller-runtime.json'] = JSON.stringify({version:'2.1.0'});
  routes['/wizard-build.json'] = '<html>legacy fallback</html>';
  await assert.rejects(verifyPredecessorRoutes(candidate), /routed-wizard-build-metadata-unavailable/);
  routes['/wizard-build.json'] = JSON.stringify({...build, buildId:'32'});
  await assert.rejects(verifyPredecessorRoutes(candidate), /wizard-build-output-mismatch/);
  delete candidate.spec.publicUpgrade.buildMetadata;
  await assert.rejects(verifyPredecessorRoutes(candidate), /previous-public-build-metadata-required/);
});

test('future publication config digests come from verified saved archive bytes in either Docker layout', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'public-upgrade-config-'));
  try {
    const config = Buffer.from('{"architecture":"amd64","os":"linux","config":{"Labels":{"fixture":"distinct-config"}}}\n');
    const digest = crypto.createHash('sha256').update(config).digest('hex');
    for (const filename of [digest + '.json', 'blobs/sha256/' + digest]) {
      fs.mkdirSync(path.dirname(path.join(directory, filename)), {recursive: true});
      fs.writeFileSync(path.join(directory, filename), config);
      fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify([{Config: filename, Layers: []}]));
      const archive = path.join(directory, 'image.tar');
      execFileSync('tar', ['-cf', archive, '-C', directory, 'manifest.json', filename]);
      assert.equal(archiveConfigDigest(archive), 'sha256:' + digest);
    }
    fs.writeFileSync(path.join(directory, 'blobs/sha256/' + digest), 'changed-config');
    const archive = path.join(directory, 'changed.tar');
    execFileSync('tar', ['-cf', archive, '-C', directory, 'manifest.json', 'blobs/sha256/' + digest]);
    assert.throws(() => archiveConfigDigest(archive), /candidate-archive-config-invalid/);
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify([{Config: '../unowned'}]));
    execFileSync('tar', ['-cf', archive, '-C', directory, 'manifest.json']);
    assert.throws(() => archiveConfigDigest(archive), /candidate-archive-config-invalid/);
    assert.throws(() => archiveConfigDigest(archive, (_command, _args, options) => {
      assert.equal(options.maxBuffer, 8 * 1024 ** 2);
      assert.equal(options.timeout, 120000);
      throw Object.assign(Error('private oversized archive output'), {code: 'ENOBUFS'});
    }), /^Error: public-upgrade-candidate-archive-config-invalid$/);
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
});
test('preparation diagnostics expose only bounded source-owned failure codes', () => {
  assert.match(preparationFailure(Error('previous-public-image-identity-mismatch')), /failed: previous-public-image-identity-mismatch;/);
  assert.match(preparationFailure(Error('previous-public-manifest-identity-mismatch')), /failed: previous-public-manifest-identity-mismatch;/);
  assert.equal(preparationFailure(Error('public-upgrade-source-archive-failed')),
    'Candidate image preparation failed: public-upgrade-source-archive-failed; see public build log.');
  const {requireCandidateFirewall}=require('../../apps/bootstrapper/dist/modules/ci/contextSelection');
  const marker='apps/bootstrapper/src/modules/firewall/rules.ts';
  assert.throws(()=>requireCandidateFirewall([marker,'operator-private-input'],'system-monorepo-v2'),error=>{
    assert.equal(preparationFailure(error),'Candidate image preparation failed: firewall-native-fixture-required: tests/firewall/namespace.js; regenerate the candidate context.');
    return true;
  });
  assert.equal(preparationFailure(Error('secret token and private upstream output')),
    'Candidate image preparation failed: candidate-preparation-failed; see public build log.');
});
function sourcePreparationFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'public-upgrade-source-contract-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const origin = path.join(directory, 'origin'), output = path.join(directory, 'output');
  fs.mkdirSync(origin); fs.mkdirSync(output);
  const gitEnv = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: '', GIT_ALLOW_PROTOCOL: 'file'};
  const git = (checkout, args, env = gitEnv) =>
    execFileSync('git', ['-C', checkout, ...args], {env, encoding: 'utf8', stdio: 'pipe'}).trim();
  const commit = message => git(origin, ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture',
    '-c', 'user.email=fixture@example.invalid', 'commit', '-m', message]);
  git(origin, ['init']);
  fs.writeFileSync(path.join(origin, 'VERSION'), edge.from + '\n');
  git(origin, ['add', 'VERSION']);
  const wizardRevision = 'c'.repeat(40);
  git(origin, ['update-index', '--add', '--cacheinfo', '160000,' + wizardRevision + ',wizard']);
  commit('Prepared source');
  const previous = {source: {repository: origin, revision: git(origin, ['rev-parse', 'HEAD']),
    tree: git(origin, ['rev-parse', 'HEAD^{tree}']), wizardRevision}};
  git(origin, ['rm', '--cached', 'wizard']);
  fs.writeFileSync(path.join(origin, 'VERSION'), edge.to + '\n');
  fs.mkdirSync(path.join(origin, 'apps/wizard'), {recursive: true});
  fs.writeFileSync(path.join(origin, 'apps/wizard/index.html'), '<html>native Wizard</html>\n');
  git(origin, ['add', 'VERSION', 'apps/wizard']);
  commit('Nested source');
  const revision = git(origin, ['rev-parse', 'HEAD']);
  const sourceRoot = path.resolve(__dirname, '../..');
  const execute = (command, args, options) =>
    execFileSync(command, args.map(value => value === sourceRoot ? origin : value), options);
  return {directory, origin, output, previous, revision, gitEnv, git, execute};
}
test('source preparation keeps exact target and previous Git objects and disables automatic maintenance for both shallow fetches', t => {
  const {directory, origin, output, previous, revision, gitEnv, git, execute} = sourcePreparationFixture(t);
  const trace = path.join(directory, 'fetch-trace.jsonl');
  const prepared = prepareSource(output, previous, {...gitEnv, CI_COMMIT_SHA: revision, GIT_TRACE2_EVENT: trace}, execute);
  assert.equal(prepared.sha256, crypto.createHash('sha256').update(fs.readFileSync(prepared.archive)).digest('hex'));
  const restored = path.join(directory, 'restored');
  fs.mkdirSync(restored);
  execFileSync('tar', ['-xzf', prepared.archive, '-C', restored]);
  const wizardEntries = commit => ['ls-tree', commit, 'wizard', 'apps/wizard'];
  for (const commit of [revision, previous.source.revision]) {
    assert.equal(git(restored, ['rev-parse', '--verify', commit + '^{commit}']), commit);
    assert.equal(git(restored, ['rev-parse', commit + '^{tree}']), git(origin, ['rev-parse', commit + '^{tree}']));
    assert.equal(git(restored, wizardEntries(commit)), git(origin, wizardEntries(commit)));
  }
  assert.equal(git(restored, ['rev-parse', 'HEAD']), revision);
  assert.equal(git(restored, ['status', '--porcelain']), '');
  assert.equal(fs.readFileSync(path.join(restored, 'VERSION'), 'utf8').trim(), edge.to);
  assert.equal(fs.readFileSync(path.join(restored, 'apps/wizard/index.html'), 'utf8'), '<html>native Wizard</html>\n');

  const clean = path.join(directory, 'quickstart'), repository = 'https://github.com/example/system.git';
  const cloneEnv = {...gitEnv, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.file://' + restored + '.insteadOf', GIT_CONFIG_VALUE_0: repository};
  git(directory, ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-checkout', '--', repository, clean], cloneEnv);
  git(clean, ['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', revision]);
  assert.equal(git(clean, ['rev-parse', 'HEAD']), revision);
  assert.equal(git(clean, ['rev-parse', 'HEAD^{tree}']), git(origin, ['rev-parse', 'HEAD^{tree}']));
  assert.equal(git(clean, wizardEntries('HEAD')), git(origin, wizardEntries('HEAD')));
  assert.equal(git(clean, ['status', '--porcelain']), '');
  assert.equal(git(clean, ['config', '--get', 'remote.origin.url']), repository);

  const events = fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const shallowFetches = events.filter(event => event.event === 'start' &&
    event.argv.includes('fetch') && event.argv.includes('--depth=1'));
  assert.deepEqual(shallowFetches.map(event => event.argv.at(-1)), [revision, previous.source.revision]);
  const maintenance = shallowFetches.flatMap(fetch => events.filter(event =>
    event.event === 'child_start' && event.sid === fetch.sid && event.argv.includes('--auto') &&
    (event.argv.includes('maintenance') || event.argv.includes('gc')))
    .map(event => ({revision: fetch.argv.at(-1), command: event.argv})));
  assert.deepEqual(maintenance, [], 'neither shallow fetch starts automatic maintenance');
});
test('source preparation leaves no partial archive and preserves a verified archive after a tar failure', async t => {
  const {directory, output, previous, revision, gitEnv, execute} = sourcePreparationFixture(t);
  const env = {...gitEnv, CI_COMMIT_SHA: revision};
  const archiveFailure = 'public-upgrade-source-archive-failed';
  const partial = Buffer.from('partial archive');
  const nativeTarFailure = Object.assign(Error('tar: /private/source/.git/objects/pack/tmp_pack: File removed before we read it'),
    {status: 1, stderr: Buffer.from('private upstream output')});
  let tarAttempts = 0;
  const failTar = (command, args, options) => {
    if (command !== 'tar' || args[0] !== '-czf') {
      return execute(command, args, options);
    }
    tarAttempts++;
    fs.writeFileSync(args[1], partial);
    throw nativeTarFailure;
  };
  function checkFailure(destination, tar = failTar) {
    let failure;
    const before = tarAttempts;
    try {
      prepareSource(destination, previous, env, tar);
    } catch (error) {
      failure = error;
    }
    assert.equal(tarAttempts, before + 1);
    return failure;
  }
  function checkDiagnostic(failure) {
    assert.equal(failure?.message, archiveFailure);
    assert.equal(preparationFailure(failure),
      'Candidate image preparation failed: public-upgrade-source-archive-failed; see public build log.');
  }

  await t.test('no partial output on the first attempt', () => {
    const firstOutput = path.join(directory, 'first-output');
    fs.mkdirSync(firstOutput);
    const failure = checkFailure(firstOutput);
    assert.deepEqual(fs.readdirSync(firstOutput), []);
    checkDiagnostic(failure);
  });
  await t.test('a retry preserves the published archive byte for byte', () => {
    const prepared = prepareSource(output, previous, env, execute);
    const bytes = fs.readFileSync(prepared.archive);
    assert.equal(prepared.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
    const failure = checkFailure(output);
    assert.ok(fs.readFileSync(prepared.archive).equals(bytes), 'the verified archive retains its original bytes');
    assert.deepEqual(fs.readdirSync(output), [path.basename(prepared.archive)]);
    checkDiagnostic(failure);
  });
  await t.test('secondary cleanup failure preserves the original tar failure and emits a fixed notice', child => {
    const cleanupOutput = path.join(directory, 'cleanup-output');
    fs.mkdirSync(cleanupOutput);
    let staging;
    let cleanupAttempts = 0;
    let stderr = '';
    const rmSync = fs.rmSync;
    const remove = child.mock.method(fs, 'rmSync', (target, options) => {
      if (target === staging && path.dirname(target) === cleanupOutput) {
        cleanupAttempts++;
        throw Error('private cleanup failure');
      }
      return rmSync(target, options);
    });
    const write = child.mock.method(process.stderr, 'write', bytes => {
      stderr += bytes.toString();
      return true;
    });
    let failure;
    try {
      failure = checkFailure(cleanupOutput, (command, args, options) => {
        if (command === 'tar' && args[0] === '-czf') {
          staging = path.dirname(args[1]);
        }
        return failTar(command, args, options);
      });
    } finally {
      write.mock.restore();
      remove.mock.restore();
    }
    assert.equal(cleanupAttempts, 1);
    checkDiagnostic(failure);
    assert.equal(failure.cause, nativeTarFailure);
    assert.equal(stderr, 'Public upgrade source cleanup failed.\n');
  });
});
test('same candidate drives real CLI operations, interrupted offline recovery and restart before recording evidence', async () => {
  const metadata = fixture(), events = [], reconciliations = [];
  const files = {'.docker.env': "# fixture\nexport BOOTSTRAPPER_IMAGE='old'\nexport WIZARD_IMAGE='custom'\nKEEP='yes'\n", '.projects.env/.demo.env': 'project-source-preserved\n'};
  let selected = [id('5'), id('6')], working = {...files}, phase = 'planned', controller = 'not-started', interrupt = false;
  let postBackup = {state: 'available-on-request'}, independentFirstFailure;
  const targetSource = 'e'.repeat(40);
  const wizardBuild = {version:edge.to, revision:targetSource, buildId:'42', createdAt:buildTime};
  const previousBuild = {version:edge.from, revision:metadata.source.revision, buildId:'31', createdAt:buildTime};
  const candidate = {id: 'f'.repeat(24), spec: {sourceRevision: targetSource, sourceTree: '7'.repeat(40),
    sourceLayout: 'system-monorepo-v2', wizardSourceTree: '8'.repeat(40), ciIdentity: {projectId: 5, pipelineId: 31, candidateJobId: 42},
    restore: {base: '/recovered-data/platform'},
    publicUpgrade: {metadata, edge, ...(modernEdge ? {buildMetadata:{controller:previousBuild,wizard:previousBuild}} : {})},
    images: {candidate: {id: id('5')}, wizard: {id: id('6')}, nginx: {id: id('7')}}},
    evidence: {}, stage: async (name, action) => { assert.equal(name,edge.requiredStage); return action(); },
    call: async () => {}, inner: async args => {
      if (args[0] === 'inspect') {
        assert.deepEqual(args, ['inspect', 'system_web_1']);
        return JSON.stringify([{Name: '/system_web_1', Id: 'd'.repeat(64), Image: id('7'),
          State: {Status: 'running', Running: true, OOMKilled: false, Dead: false}}]);
      }

      assert.deepEqual(args, ['restart', 'system_bootstrapper_1']);
      return '';
    }};
  const native = {layoutHandoff: {[layoutEvidenceKey(metadata)]:true, checkoutHydrated:true, freshSelectionVerified:true,
    packageSha256: 'd'.repeat(64)}, createCredential: async () => {}, initialize: async () => { events.push('initialize'); selected = [id('3'), id('4')]; },
    cli: async (operation, confirmation) => {
      events.push(operation);
      if (operation === 'plan') return {installedVersion: edge.from, targetVersion: edge.to, confirmPlanSha256: 'a'.repeat(64), ...(edge.databaseMigration ? {gitlabPrerequisite:{fromVersion:'19.5.3',toVersion:'19.6.1',checkpointSha256:'b'.repeat(64)}} : {})};
      if (operation === 'apply') {
        if (confirmation !== 'a'.repeat(64)) throw Error('confirmation-refused');
        phase = controller = 'completed'; selected = [id('5'), id('6')];
        return {phase, dataSampleVerified: true};
      }
      if (operation === 'recover') {
        if (interrupt) {
          interrupt = false;
          controller = 'rollback-started';
          throw Object.assign(Error(faultWrapper(false)),{exitCode:1});
        }
        phase = controller = 'rolled-back'; selected = [id('3'), id('4')];
        working = {...files, '.docker.env': files['.docker.env'].replace("'old'", "'system-bootstrapper-recovery:" + 'b'.repeat(64) + "'").replace("'custom'", "'system-bootstrapper-recovery:" + 'c'.repeat(64) + "'")};
      }
      return {operation: {phase, recoveryImageSelectors: phase === 'rolled-back'}, controller};
    },
    guided: async (operation, confirmation, filename) => {
      events.push('guided-' + operation);
      if (operation === 'plan') return {edge, confirmPlanSha256: 'a'.repeat(64), initialPairedPlanSha256: 'b'.repeat(64)};
      if (operation === 'apply') {
        if (confirmation !== 'a'.repeat(64)) throw Error('public-upgrade-native-guided-apply-guided-upgrade-approved-plan-mismatch');
        phase = 'verified'; selected = [id('5'), id('6')];
      }
      if (operation === 'backup') {
        assert.equal(confirmation, 'a'.repeat(64));
        if (filename === native.backupFile('before')) throw Error('public-upgrade-native-guided-backup-guided-upgrade-backup-filenames-must-differ');
        assert.equal(filename, native.backupFile('after'));
        postBackup = {state: 'verified', file: filename, operation: 'a'.repeat(32), receiptSha256: 'f'.repeat(64)};
      }
      if (operation === 'recover-paired') {
        assert.equal(confirmation, 'a'.repeat(64));
        if (interrupt) {
          interrupt = false;
          phase = 'paired-recovery-started';
          throw independentFirstFailure || Object.assign(Error(faultWrapper(true)),{exitCode:1});
        }
        phase = 'paired-rolled-back'; selected = [id('3'), id('4')];
        working = {...files, '.docker.env': files['.docker.env'].replace("'old'", "'system-bootstrapper-recovery:" + 'b'.repeat(64) + "'").replace("'custom'", "'system-bootstrapper-recovery:" + 'c'.repeat(64) + "'")};
      }
      return {phase, upgrade: phase === 'verified' ? 'verified' : 'inspect-phase', credential: 'revoked', postBackup};
    },
    backupFile: kind => '/external-seed/' + kind + '.zip',
    settleGuidedCredential: async () => events.push('reconcile-guided-credential'),
    offline: async () => events.push('old-images-removed'),
    waitForRecoveryReadiness: async () => {events.push('authenticated-gitlab-ready');},
    interruptRecovery: async () => {events.push('armed');interrupt = true;},
    recoveryFaultObserved: async () => {events.push('fault-observed');return !interrupt;},
    pairedRecoveryStatus: async () => {events.push('paired-native-status');return {controller:'rollback-started'};},
    restoreOriginal: async () => { events.push('restore-original'); working = {...files}; },
    finish: async () => { events.push('finish'); selected = [id('5'), id('6')]; },
    revokeCredential: async () => events.push('revoke')};
  const visibleVersions=[];
  const dependencies = {configuration: async () => working, native,
    routedMetadata: {verifyRoutedBuild: async () => {
      visibleVersions.push('target'); return {controllerVersion:edge.to, wizard:wizardBuild};
    }, verifyPredecessorRoutes: async () => {
      visibleVersions.push('predecessor');
      return modernEdge ? {controllerVersion:edge.from, wizard:previousBuild} : {indexSha256:'1'.repeat(64)};
    }},
    storage: {attach: async () => events.push('backup-attached'), detach: async () => events.push('backup-detached')}, baseline: {Image: id('5')},
    verify: async (web, images) => {
      if (web) {
        assert.deepEqual(web, {previousId: 'd'.repeat(64), imageId: id('7'), controllerImageId: id('3')});
        assert.deepEqual(images, {system_bootstrapper_1: id('3'), system_wizard_1: id('4')});
        reconciliations.push(web);
      } else {
        assert.equal(images, undefined, 'Completed native apply/recover retain ordinary strict verification.');
      }
    }, dataSample: async () => ({sha256: 'a'.repeat(64), sampledProjects: 1}), imageIds: async () => selected};
  await run(candidate, {}, dependencies);
  assert.deepEqual(events, guidedEdge ? [
    'backup-attached', 'initialize', 'guided-plan', 'guided-apply', 'guided-apply', 'guided-status',
    'guided-backup', 'guided-status', 'guided-backup', 'guided-status', 'backup-detached', 'old-images-removed',
    'authenticated-gitlab-ready', 'armed', 'guided-recover-paired', 'fault-observed', 'guided-status', 'paired-native-status', 'guided-recover-paired',
    'guided-status', 'restore-original', 'finish',
    'reconcile-guided-credential', 'revoke',
  ] : ['backup-attached', 'initialize', 'plan', 'apply', 'apply', 'status', 'backup-detached', 'old-images-removed',
    'armed', 'recover', 'fault-observed', 'status', 'recover', 'status', 'restore-original', 'finish', 'revoke']);
  if (guidedEdge) {
    assert.deepEqual(visibleVersions,['predecessor','target','predecessor','predecessor','target']);
    assert.deepEqual(candidate.evidence.routedMetadata.observations.map(item => item.phase),
      ['predecessor', 'successor', 'paired-rollback', 'restarted', 'recovered']);
    assert.equal(candidate.evidence.routedMetadata.observations[0].sourceRevision, metadata.source.revision);
    assert.equal(candidate.evidence.routedMetadata.observations[1].sourceRevision, targetSource);
    if (modernEdge) {
      assert.equal(candidate.evidence.publicUpgrade.fromCandidateJobId, 31);
      assert.equal(candidate.evidence.publicUpgrade.fromImageCreatedAt, buildTime);
      for (const index of [0,2,3]) {
        const observation = candidate.evidence.routedMetadata.observations[index];
        assert.equal(observation.controllerVersion, edge.from);
        assert.deepEqual(observation.wizard, previousBuild);
        assert.equal(observation.indexSha256, undefined);
      }
    }
    assert.deepEqual(candidate.evidence.prebuiltLayout, native.layoutHandoff);
    for (const proof of ['guidedPlanVerified', 'guidedCredentialRevoked', 'guidedPostBackupVerified',
      'guidedPostBackupFailureSeparated']) assert.equal(candidate.evidence.publicUpgrade[proof], true);
  }
  assert.equal(candidate.evidence.publicUpgrade.rollbackVerified, true);
  assert.equal(candidate.evidence.publicUpgrade.fromSourceRevision, metadata.source.revision);
  assert.equal(reconciliations.length, 1, 'Explicit recovery restart uses the injected verifier once with its bound web baseline.');
  if (guidedEdge) {
    const initialReason = 'public-upgrade-native-guided-recover-paired-file-missing';
    independentFirstFailure = Object.assign(Error(initialReason), {exitCode: 1});
    events.length = 0;
    postBackup = {state: 'available-on-request'};
    delete candidate.evidence.publicUpgrade;
    await assert.rejects(run(candidate, {}, dependencies), error => error === independentFirstFailure);
    assert.equal(events.filter(event => event === 'guided-recover-paired').length, 1);
    assert(!events.includes('fault-observed')&&!events.includes('paired-native-status'));
    assert.equal(candidate.evidence.publicUpgrade, undefined);
    independentFirstFailure = undefined;
    working = {...files};
    postBackup = {state: 'available-on-request'};
  }
  // The real combined flow has already migrated GitLab. Reuse that session and
  // leave recovered selectors intact until the one final database rollback.
  if (edge.databaseMigration) {
    events.length=0;working={...files};selected=[id('5'),id('6')];
    native.preparedMigration=true;native.live='/recovered-data/platform';
    native.planDir='/recovered-data/platform/recovery/upgrade-plans/candidate-fixture';
    native.selectMigratedPublic=async()=>{events.push('reuse-migrated');selected=[id('3'),id('4')];};
    await run(candidate,{},dependencies);
    assert.deepEqual(events,['backup-attached','reuse-migrated','plan','apply','apply','status','backup-detached','old-images-removed',
      'armed','recover','fault-observed','status','recover','status']);
    assert.equal(native.pairedCheckpoint,'/recovered-data/platform/recovery/controller-updates/candidate-fixture');
    assert(working['.docker.env'].includes('system-bootstrapper-recovery:'));
    delete native.preparedMigration;
  }

  delete candidate.evidence.publicUpgrade;
  postBackup = {state: 'available-on-request'};
  let verifications=0;
  dependencies.verify=async()=>{if(++verifications===5)throw Error('final-proof-failed');};
  await assert.rejects(run(candidate,{},dependencies),/final-proof-failed/);
  assert.equal(events.at(-1),'revoke','the caller-owned credential must be revoked when final verification fails');
  assert.equal(candidate.evidence.publicUpgrade,undefined);
  dependencies.verify = async () => { throw Error('registry-or-data-failed'); };
  await assert.rejects(run(candidate, {}, dependencies), /registry-or-data-failed/);
  assert.equal(candidate.evidence.publicUpgrade, undefined);
  assert.equal(preserved(files), preserved({...files, '.docker.env': files['.docker.env'].replace("'old'", "'target'")}));
});

test('offline recovery requires a successful exact full-ID image inventory',async t=>{
  const previous=fixture();
  const previousIds=Object.values(previous.images).map(image=>image.imageId);
  const transport=Object.assign(Error('candidate-overall-timeout'),{systemCode:'ETIMEDOUT',noRetry:true});
  const cases=[
    {name:'known exact images absent',rows:[id('f'),'e'.repeat(64)].join('\n')},
    {name:'empty inventory is valid',rows:''},
    {name:'previous full ID retained',rows:[id('f'),previousIds[1]].join('\n'),reason:'previous-public-image-not-absent-before-recovery'},
    {name:'bare full ID still counts',rows:previousIds[0].slice(7),reason:'previous-public-image-not-absent-before-recovery'},
    {name:'truncated row cannot prove absence',rows:id('f').slice(7,19),reason:'previous-public-image-inventory-invalid'},
    {name:'failed inventory is unrelated transport failure',error:transport},
  ];
  for(const row of cases)await t.test(row.name,async()=>{
    const calls=[];
    const native=new NativeCLI({id:'a'.repeat(24),spec:{restore:{base:'/recovered-data/platform'},
      publicUpgrade:{metadata:previous}},async inner(args){
      calls.push(args);
      if(args[1]==='rm')return '';
      if(row.error)throw row.error;
      return row.rows;
    }});
    native.write=async(...args)=>calls.push(args);
    if(row.reason||row.error)await assert.rejects(()=>native.offline(),
      error=>row.error?error===row.error:error.message===row.reason);
    else await native.offline();
    assert.deepEqual(calls,[[native.fixture+'/offline-recovery','previous-public-transport-disabled\n'],
      ...previousIds.map(imageId=>['image','rm','--force',imageId]),['image','ls','--all','--quiet','--no-trunc']]);
  });
});

test('guided recovery waits only for transient replies from the authenticated read-only GitLab endpoint',async t=>{
  const {Candidate,recover}=require('./disposable-candidate');
  const token='private-owned-read-token', account={id:7,state:'active'};
  const connected={status:200,body:JSON.stringify(account)};
  const transport=Object.assign(Error('docker-exec-failed'),{exitCode:1});
  const cases=[
    {name:'proxy startup then authenticated account',replies:[{status:502},{status:503},{status:504},connected]},
    {name:'unauthorized is terminal',replies:[{status:401},connected],reason:'gitlab-api-request-failed',count:1},
    {name:'unexpected HTTP error is terminal',replies:[{status:500},connected],reason:'gitlab-api-request-failed',count:1},
    {name:'wrong account is terminal',replies:[{status:200,body:'{"id":8,"state":"active"}'},connected],
      reason:'public-upgrade-fixture-credential-unverified',count:1},
    {name:'malformed private response is terminal',replies:[{status:200,body:token},connected],
      reason:'public-upgrade-fixture-credential-unverified',count:1},
    {name:'transport is not retried',replies:[transport,connected],reason:transport.message,count:1},
    {name:'readiness budget bounds any transient retries',replies:[{status:503},{status:502},connected],
      reason:'readiness-timeout',budget:2000,count:2},
    {name:'candidate deadline bounds readiness',replies:[{status:503},connected],
      reason:'readiness-timeout',deadline:1000,count:1},
    {name:'candidate cancellation is preserved',replies:[{status:503},connected],cancel:true,
      reason:'canceled-or-overall-timeout',count:1},
  ];
  for(const value of cases)await t.test(value.name,async()=>{
    let now=0, requests=0;
    const candidate={id:'a'.repeat(24),spec:{restore:{base:'/recovered-data/platform'},readinessMilliseconds:value.budget},
      results:[],checkpoint:()=>{},now:()=>now,deadline:value.deadline||60000,canceled:false,
      wait:Candidate.prototype.wait,async sleep(ms){now+=ms;if(value.cancel)this.canceled=true;},
      async request(url,options){
        assert.equal(url,'https://gitlab.candidate.test/api/v4/user');
        assert.deepEqual(options,{method:'GET',headers:{'PRIVATE-TOKEN':token}});
        const reply=value.replies[requests++];
        if(reply instanceof Error)throw reply;
        return reply;
      }};
    const native=new NativeCLI(candidate);
    native.token={token,root_id:7};
    const execute=()=>Candidate.prototype.stage.call(candidate,'public-release-upgrade-2-0-1-to-2-1-0',
      ()=>native.waitForRecoveryReadiness());
    if(value.reason){
      await assert.rejects(execute(),error=>value.replies[0]===transport?error===transport:error.message===value.reason);
      const [stage]=recover({runId:candidate.id,resources:[],results:candidate.results}).results;
      assert.equal(stage.reason,value.reason);
      assert(!JSON.stringify(stage).includes(token));
    }else await execute();
    assert.equal(requests,value.count||value.replies.length);
    assert.equal(candidate.polling,undefined);
  });
});

test('interrupted recovery resumes only after the owned fault and both applicable statuses',async t=>{
  const {Candidate,recover}=require('./disposable-candidate');
  for(const guided of [false,true])await t.test(guided?'guided':'historical',async t=>{
    const operation=guided?'recover-paired':'recover';
    const initial=Object.assign(Error(faultWrapper(guided)),{exitCode:1});
    const uncertain=Object.assign(Error(faultWrapper(guided)),{exitCode:1,systemCode:'ENOBUFS',uncertain:true});
    const unclassified=Object.assign(Error(faultWrapper(guided).replace(/docker-compose-up-failed$/,'unclassified-error')),{exitCode:1});
    const wrongExit=Object.assign(Error(faultWrapper(guided)),{exitCode:7});
    const statusFailed=Object.assign(Error('public-upgrade-native-status-file-missing'),{exitCode:1});
    const cases=[
      {name:'confirmed owned interruption resumes',fired:true},
      {name:'fault still armed',error:initial},
      {name:'unavailable readback preserves initial',readbackError:true,error:initial},
      {name:'uncertain exit does not count',first:uncertain,error:uncertain},
      {name:'unclassified native failure stops without evidence readback',first:unclassified,error:unclassified},
      {name:'wrong native exit does not count',first:wrongExit,error:wrongExit},
      {name:'status lookup error is independent after confirmed interruption',fired:true,statusError:statusFailed,error:statusFailed},
      {name:'native status mismatch prevents resume',fired:true,controller:'completed',
        reason:'public-upgrade-interrupted-recovery-native-status-incomplete'},
      {name:'unexpected first success prevents resume',succeeded:true,reason:'public-upgrade-interrupted-recovery-not-refused'},
    ];
    if(guided)cases.push({name:'guided journal required independently',fired:true,phase:'verified',
      reason:'public-upgrade-interrupted-recovery-not-journaled'});
    for(const row of cases)await t.test(row.name,async()=>{
      const events=[],candidate={id:'a'.repeat(24),resources:[],results:[],now:()=>0,checkpoint:()=>{}};
      let calls=0;
      const native={interruptRecovery:async()=>{events.push('armed');},
        async recoveryFaultObserved(actualGuided){
          assert.equal(actualGuided,guided);events.push('fault-readback');
          if(row.readbackError)throw Error('private-path-and-output');
          return row.fired===true;
        },
        async pairedRecoveryStatus(){events.push('native-status');return {controller:row.controller||'rollback-started'};}};
      const invoke=async(name,confirmation)=>{
        events.push(name);
        if(name==='status'){
          if(row.statusError)throw row.statusError;
          return {phase:row.phase||'paired-recovery-started',controller:row.controller||'rollback-started'};
        }
        assert.equal(name,operation);assert.equal(confirmation,'b'.repeat(64));
        if(++calls===1&&!row.succeeded)throw row.first||initial;
        return {phase:'finished'};
      };
      const execute=()=>Candidate.prototype.stage.call(candidate,'public-release-upgrade-2-0-1-to-2-1-0',
        ()=>interruptedRecovery(native,invoke,'b'.repeat(64),guided));
      if(row.error||row.reason){
        await assert.rejects(execute(),error=>row.error?error===row.error:error.message===row.reason);
        assert.equal(calls,1);
        const sanitized=recover({runId:candidate.id,resources:[],results:candidate.results}).results.at(-1);
        assert.equal(sanitized.reason,row.error?.message||row.reason);
        assert(!JSON.stringify(sanitized).includes('private-path-and-output'));
        if(!row.fired)assert(!events.includes('status'));
      }else{
        assert.deepEqual(await execute(),{phase:'finished'});
        assert.deepEqual(events,['armed',operation,'fault-readback','status',...(guided?['native-status']:[]),operation]);
      }
    });
  });
});

test('registry adapter preserves arguments and disables previous digest transport during real archive recovery', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'public-upgrade-transport-'));
  try {
    const script = path.resolve(__dirname, '../e2e/public-upgrade-docker.js');
    const docker = path.join(directory, 'docker'), compose = path.join(directory, 'docker-compose');
    fs.symlinkSync(script, docker); fs.symlinkSync(script, compose);
    const reference = 'example/system@' + id('1'), image = id('3');
    fs.writeFileSync(path.join(directory, 'images.tsv'), reference + '\t' + image + '\tprevious\n');
    fs.mkdirSync(path.join(directory,'runtime'));
    fs.symlinkSync(path.resolve(__dirname,'../../apps/bootstrapper/dist'),path.join(directory,'runtime/dist'));
    fs.symlinkSync(path.resolve(__dirname,'../../apps/bootstrapper/node_modules'),path.join(directory,'runtime/node_modules'));
    fs.writeFileSync(path.join(directory, 'docker.native'), '#!'+process.execPath+'\n'+
      `const fs=require('node:fs');fs.writeFileSync(process.env.SYSTEM_PUBLIC_UPGRADE_FIXTURE+'/arguments',process.argv.slice(2).join('\\n')+'\\n');
       if(process.env.SYSTEM_TEST_NATIVE_INPUT){process.stdout.write(fs.readFileSync(0));process.stderr.write('native-attach-stderr\\n');process.exit(19);}
       if(process.env.SYSTEM_TEST_NATIVE_SIGNAL)process.kill(process.pid,process.env.SYSTEM_TEST_NATIVE_SIGNAL);
       if(process.env.SYSTEM_TEST_NATIVE_FAILURE){console.log('[{"RepoDigests":[]}]');process.exit(Number(process.env.SYSTEM_TEST_NATIVE_FAILURE));}
       console.log(process.env.SYSTEM_TEST_NATIVE_INSPECT||JSON.stringify([{Id:${JSON.stringify(image)},RepoDigests:[]}]))`, {mode:0o755});
    fs.writeFileSync(path.join(directory, 'docker-compose.native'), '#!'+process.execPath+'\n'+
      `require('node:fs').writeFileSync(process.env.SYSTEM_PUBLIC_UPGRADE_FIXTURE+'/arguments',process.argv.slice(2).join('\\n')+'\\n');process.stdout.write(process.env[process.env.SYSTEM_TEST_COMPOSE_KEY||'BOOTSTRAPPER_IMAGE']||'');`, {mode:0o755});
    const {PublicUpgradeTransportService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeTransport.service');
    let output='';
    const service=new PublicUpgradeTransportService({write:bytes=>{output+=bytes.toString();}});
    const invoke=async(program,args,options)=>{
      output='';
      const result=await service.docker(program,args,options.env);
      if(result.status!==0||result.signal)throw Object.assign(Error('fixture transport failed'),result);
      return output;
    };
    const env = {...process.env, SYSTEM_PUBLIC_UPGRADE_FIXTURE: directory};
    const args = ['--host=unix:///var/run/docker.sock', 'image', 'inspect', reference];
    // One actual CLI launch proves module/argv wiring; variants exercise that same
    // compiled service directly and still invoke the real native fixture process.
    const inspected = JSON.parse(execFileSync(process.execPath,[docker,...args],{env,encoding:'utf8'}));
    assert.equal(inspected[0].Id, image);
    assert.deepEqual(inspected[0].RepoDigests, [reference]);
    for (const indent of [4]) {
      const native = [{Id: image, RepoDigests: ['system-candidate@' + id('7'), 'example/existing@' + id('8')],
        RepoTags: ['candidate:under-test'], Config: {Labels: {fixture: 'preserved'}}, Size: 123}];
      const result = JSON.parse(await invoke(docker, args,
        {env: {...env, SYSTEM_TEST_NATIVE_INSPECT: JSON.stringify(native, null, indent)}, encoding: 'utf8'}));
      assert.deepEqual(result, [{...native[0], RepoDigests: [reference]}]);
    }
    await assert.rejects(() => invoke(docker, args, {env: {...env, SYSTEM_TEST_NATIVE_FAILURE: '17'}, stdio: 'pipe'}),
      error => error.status === 17, 'failed native inspection must never become successful fabricated identity');
    await assert.rejects(() => invoke(docker, ['info'], {env:{...env,SYSTEM_TEST_NATIVE_FAILURE:'23'},stdio:'pipe'}),error=>error.status===23);
    assert.throws(() => execFileSync(process.execPath,[docker,'info'], {env:{...env,SYSTEM_TEST_NATIVE_SIGNAL:'SIGTERM'},stdio:'pipe'}),error=>error.signal==='SIGTERM');
    assert.throws(()=>execFileSync(process.execPath,[docker,'--host=unix:///var/run/docker.sock','start','--attach','system-storage-harvest-'+'a'.repeat(24)],
      {env:{...env,SYSTEM_TEST_NATIVE_INPUT:'1'},input:'attached stdin\n',stdio:'pipe'}),error=>{
      assert.equal(error.status,19);assert.equal(error.signal,null);
      assert.equal(error.stdout.toString(),'attached stdin\n');assert.equal(error.stderr.toString(),'native-attach-stderr\n');return true;
    });
    await invoke(docker, ['--host=unix:///var/run/docker.sock','pull','docker.io/'+reference], {env});
    assert.deepEqual(fs.readFileSync(path.join(directory,'arguments'),'utf8').trim().split('\n'),['image','inspect',image]);
    await invoke(docker, ['exec', 'fixture', 'printf', '%s', 'one two'], {env});
    assert.equal(fs.readFileSync(path.join(directory, 'arguments'), 'utf8').split('\n').at(-2), 'one two');
    const live='/recovered-data/platform',seed='/external-seed/system',name='system-storage-harvest-'+'b'.repeat(24);
    fs.writeFileSync(path.join(directory,'fixture.json'),JSON.stringify({live,previous:fixture(),spec:{images:{candidate:{id:id('5')}}}}));
    const spec={PERSISTENCE_MODE:'local',PERSISTENT_MOUNT:'/',PERSISTENT_DIR:live,PERSISTENT_UUID:'',
      SEED_DIR:seed,SEED_MOUNT:'/external-seed',SEED_UUID:'',GITLAB_IMAGE:'example/gitlab@'+id('6'),
      coordinatedBackup:'c'.repeat(32)};
    const overlay=['--env','SYSTEM_PUBLIC_UPGRADE_FIXTURE='+directory,
      ...[directory+':'+directory+':ro',
        directory+'/source/tests/e2e/public-upgrade-docker.js:/usr/bin/docker:ro',
        directory+'/runtime:/opt/system-public-upgrade:ro',
        ...['/lib/ld-musl-x86_64.so.1','/usr/lib/libstdc++.so.6','/usr/lib/libgcc_s.so.1'].map(file=>directory+'/runtime'+file+':'+file+':ro'),
        directory+'/runtime/lib/ld-musl-x86_64.so.1:/lib/libc.musl-x86_64.so.1:ro'].flatMap(value=>['--volume',value])];
    const {helperArguments}=require('../../apps/bootstrapper/dist/modules/storage/helper');
    const nativeArguments=()=>fs.readFileSync(path.join(directory,'arguments'),'utf8').trimEnd().split('\n');
    for(const [ownedImage,runtime]of [[id('3'),['/system/system/seed-operation.js']],
      [id('5'),['/system/dist/cli/main.js','storage']]]){
      const launcherName='system-storage-launcher-'+'a'.repeat(24);
      const launcher=['create','--interactive','--name',launcherName,'--label','system.storage.launcher='+launcherName,
        '--network','none','--entrypoint','node','--mount','type=bind,src=/,dst=/host,readonly',
        '--mount','type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
        '--env','PERSISTENCE_ENV_FILE='+live+'/public-upgrade-storage.env',
        '--env','SYSTEM_SEED_CONTROLLER_IMAGE='+ownedImage,'--env','SYSTEM_SEED_CONFIGURATION_BACKUP=',
        ownedImage,...runtime,'host','harvest','--check-only'];
      const validate=['run','--rm','--network','none','--entrypoint','node','--mount','type=bind,src=/,dst=/host,readonly',
        '--env','SYSTEM_STORAGE_SPEC='+JSON.stringify(spec),ownedImage,...runtime,'validate'];
      const commands=[launcher,validate];
      for(const operation of ['harvest','restore'])for(const checkOnly of [false,true]){
        const helperName=name.replace('harvest',operation),backup=operation==='restore'?'/retained/configuration.zip':'';
        const inside=helperArguments(spec,ownedImage,helperName,operation,checkOnly,backup);
        inside.splice(inside.indexOf('/system/dist/cli/main.js'),3,...runtime,'inside');
        commands.push(inside);
      }
      for(const original of commands){
        const before=JSON.stringify(original),imageIndex=original.indexOf(ownedImage);
        await invoke(docker,['--host=unix:///var/run/docker.sock',...original],{env});
        assert.deepEqual(nativeArguments(),['--host=unix:///var/run/docker.sock',...original.slice(0,imageIndex),...overlay,...original.slice(imageIndex)],
          'owned storage boundary forwards adapters while preserving image, operation, check-only, spec and original binds');
        assert.equal(JSON.stringify(original),before);
      }
      const rejected=[
        launcher.map(value=>value==='system.storage.launcher='+launcherName?'system.storage.launcher=foreign':value),
        launcher.map(value=>value===ownedImage?id('9'):value),
        launcher.map(value=>value==='node'?'sh':value),
        [...launcher.slice(0,launcher.indexOf(ownedImage)),'--env','SYSTEM_PUBLIC_UPGRADE_FIXTURE=/foreign',...launcher.slice(launcher.indexOf(ownedImage))],
        [...validate.slice(0,validate.indexOf(ownedImage)),'--volume','/foreign:/usr/bin/docker:ro',...validate.slice(validate.indexOf(ownedImage))],
        validate.map(value=>value.startsWith('SYSTEM_STORAGE_SPEC=')?'SYSTEM_STORAGE_SPEC='+JSON.stringify({...spec,PERSISTENT_DIR:'/unowned'}):value),
        validate.map(value=>value.startsWith('SYSTEM_STORAGE_SPEC=')?'SYSTEM_STORAGE_SPEC={':value),
        validate.map(value=>value==='validate'?'unknown':value),
        validate.map(value=>value==='type=bind,src=/,dst=/host,readonly'?'type=bind,src=/foreign,dst=/host,readonly':value)
      ];
      for(const args of rejected){
        fs.writeFileSync(path.join(directory,'arguments'),'not-executed');
        const previousWrite=process.stderr.write;let refusal='';
        try{
          process.stderr.write=bytes=>{refusal+=bytes.toString();return true;};
          await assert.rejects(()=>invoke(docker,args,{env}),error=>error.status===86,'ambiguous storage invocation refuses before Docker');
        }finally{process.stderr.write=previousWrite;}
        assert.equal(refusal,'Seed operation failed: storage-fixture-transport-refused.\n','refusal never exposes image arguments, paths or JSON');
        assert.equal(fs.readFileSync(path.join(directory,'arguments'),'utf8'),'not-executed');
      }
    }
    for(const args of [['run','--rm',image,'printf','system-storage-launcher-example'],
      ['create','--name','unrelated','--entrypoint','node',image,'/system/dist/cli/main.js','other'],
      ['exec','unrelated','node','/system/system/seed-operation.js','inside']]){
      await invoke(docker,args,{env});assert.deepEqual(nativeArguments(),args,'unrelated commands retain exact argv');
    }
    const composed = await invoke(compose, ['-f', '/source/system/docker-compose.yml', 'up', '--no-build', '-d', 'bootstrapper'],
      {env: {...env, BOOTSTRAPPER_IMAGE: reference}, encoding: 'utf8'});
    assert.equal(composed, image);
    assert.match(fs.readFileSync(path.join(directory, 'arguments'), 'utf8'), new RegExp('-f\\n' + directory + '/compose.yml\\nup'));
    assert.equal(await invoke(docker,['--host=unix:///var/run/docker.sock','compose','-f','/source/system/docker-compose.yml','create','bootstrapper'],{env:{...env,BOOTSTRAPPER_IMAGE:reference},encoding:'utf8'}),image);
    fs.writeFileSync(path.join(directory, 'offline-recovery'), 'offline');
    const support='example/security@'+id('6');
    fs.appendFileSync(path.join(directory,'images.tsv'),support+'\t'+image+'\tsupport\n');
    for(const key of ['GITLAB_IMAGE','GITLAB_RUNNER_IMAGE','GITLAB_RUNNER_HELPER_IMAGE']){
      assert.equal(await invoke(compose,['-f','/source/system/docker-compose.yml','create','gitlab'],
        {env:{...env,[key]:support,SYSTEM_TEST_COMPOSE_KEY:key}}),image);
    }
    await invoke(docker,['image','inspect',support],{env});

    // The GitLab cold checkpoint restores both previous public selectors even
    // after the paired controller recovery has disabled public digest transport.
    const restoredEnv={...env,BOOTSTRAPPER_IMAGE:reference,WIZARD_IMAGE:reference,GITLAB_IMAGE:support,GITLAB_RUNNER_IMAGE:support};
    const system=['--compatibility','-f','/system/config/system/docker-compose.yml'];
    const runner=['--compatibility','-p','runner','-f','/tmp/system-runner-compose-Ab1234/compose.json'];
    const web=['--compatibility','-f','docker-compose.yml','up','--build','--remove-orphans','--force-recreate','-d','web'];
    for(const command of [
      [...system,'up','-d','gitlab'],
      [...system,'-f','/system/config/gitlab/docker-compose.omnibus.yml','up','--force-recreate','-d','gitlab'],
      [...runner,'up','--remove-orphans','-d'],
      [...runner,'down','--remove-orphans'],
      web
    ]){
      for(const key of ['BOOTSTRAPPER_IMAGE','WIZARD_IMAGE']){
        assert.equal(await invoke(docker,['--host=unix:///var/run/docker.sock','compose',...command],
          {env:{...restoredEnv,SYSTEM_TEST_COMPOSE_KEY:key}}),reference,'unused public selector remains unchanged offline');
      }
      assert.equal(await invoke(docker,['--host=unix:///var/run/docker.sock','compose',...command],
        {env:{...restoredEnv,SYSTEM_TEST_COMPOSE_KEY:'GITLAB_IMAGE'}}),image,'support pin still resolves offline');
    }
    for(const command of [
      [...system,'up','-d','bootstrapper'],
      [...system,'up','-d','wizard'],
      [...system,'up','-d'],
      [...system,'up','-d','gitlab','wizard']
    ]){
      fs.writeFileSync(path.join(directory,'arguments'),'not-executed');
      await assert.rejects(()=>invoke(docker,['compose',...command],{env:restoredEnv}),error=>error.status===87);
      assert.equal(fs.readFileSync(path.join(directory,'arguments'),'utf8'),'not-executed');
    }
    await assert.rejects(()=>invoke(docker,['pull',reference],{env}),error=>error.status===87);

    await assert.rejects(() => invoke(docker, args, {env, stdio: 'pipe'}), error => error.status === 87);
    await invoke(docker, ['image', 'inspect', 'system-bootstrapper-recovery:' + 'a'.repeat(64)], {env});
    const marker=path.join(directory,'fail-recovery-once');
    fs.writeFileSync(marker,'one-shot\n',{mode:0o600});
    const recoveryEnv={...env,BOOTSTRAPPER_IMAGE:'system-bootstrapper-recovery:'+'a'.repeat(64)};
    const composeArgs=['--compatibility','-p','system','-f','/source/system/docker-compose.yml',
      'up','--no-build','--no-deps','--pull','never','-d','bootstrapper'];
    const rollbackCommand=['--host=unix:///var/run/docker.sock','compose',...composeArgs];
    const lock=path.join(directory,'configuration/.gitlab-upgrade-lock');
    const checkpoint=path.join(directory,'recovery/controller-updates/guided-candidate-fixture');
    fs.mkdirSync(lock,{recursive:true,mode:0o700});
    fs.mkdirSync(checkpoint,{recursive:true,mode:0o700});
    const operation='a'.repeat(32), bootId=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
    const journal=path.join(lock,'host-child.json');
    const owner=path.join(lock,'controller-owner.json');
    const state=path.join(checkpoint,'operation.json');
    const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
    write(owner,{format:'system-controller-operation-v1',operation,bootId});
    write(state,{format:'system-public-controller-update-v1',leaseOperation:operation,phase:'rollback-started'});
    const readback=()=>recoveryFaultReadback({fixture:directory,live:directory,checkpoint});
    assert.equal(readback(),false,'an armed fault is not proof');
    const guardian=path.resolve(__dirname,'../../apps/bootstrapper/dist/modules/host/guardian.js');
    const guard=fs.openSync(path.join(lock,'guard'),'w',0o600);
    try {
      assert.throws(()=>execFileSync(process.execPath,[guardian,'--guard-fd','3','--journal',journal,
        '--operation',operation,'--timeout','10','--',process.execPath,docker,...rollbackCommand],
      {env:recoveryEnv,stdio:['ignore','pipe','pipe',guard]}),error=>{
        assert.equal(error.status,88);
        assert.match(error.stderr.toString(),/^Injected one-shot recovery transport failure\.$/m);
        return true;
      });
    }finally{fs.closeSync(guard);}
    assert.equal(fs.existsSync(marker),false);
    const completed=JSON.parse(fs.readFileSync(journal,'utf8'));
    assert.equal(readback(),true,'the actual shim and owned guardian prove which command failed');
    const legacyCheckpoint=path.join(directory,'recovery/controller-updates/candidate-fixture');
    fs.mkdirSync(legacyCheckpoint,{mode:0o700});
    fs.copyFileSync(state,path.join(legacyCheckpoint,'operation.json'));
    assert.equal(recoveryFaultReadback({fixture:directory,live:directory,checkpoint:legacyCheckpoint}),true,
      'historical recovery uses the same retained native guardian without a guided journal');
    const {fixtureDiagnostic}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry');
    assert.equal(fixtureDiagnostic(Error('controller-command-failed'),require('../e2e/public-upgrade-diagnostics.json')),
      'unclassified-error');
    for(const changed of [{operation:'b'.repeat(32)},{phase:'running'},{exitCode:1},{bootId:'foreign'}]){
      write(journal,{...completed,...changed});
      assert.equal(readback(),false);
    }
    write(journal,completed);
    write(state,{format:'system-public-controller-update-v1',leaseOperation:'b'.repeat(32),phase:'rollback-started'});
    assert.equal(readback(),false,'a guardian from another checkpoint cannot be adopted');
    await invoke(docker,rollbackCommand,{env:recoveryEnv});
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
});

test('mount adapter only models the exact owned live filesystem and delegates backup or unrelated paths', async () => {
  const script = path.resolve(__dirname, '../e2e/public-upgrade-findmnt.js');
  const env = {...process.env, SYSTEM_PUBLIC_UPGRADE_LIVE: '/recovered-data/platform'};
  assert.equal(execFileSync(process.execPath, [script, '-rn', '-T', '/recovered-data/platform/configuration', '-o', 'MAJ:MIN'], {env, encoding: 'utf8'}), '0:1\n');
  const {PublicUpgradeTransportService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeTransport.service');
  let output='';const service=new PublicUpgradeTransportService({write:bytes=>{output+=bytes.toString();}});
  for (const target of new Set(['/tmp', os.tmpdir()])) {
    const args = ['-rn', '-T', target, '-o', 'MAJ:MIN'];
    output='';assert.equal((await service.findmnt(args,env)).status,0);
    assert.equal(output,execFileSync('/usr/bin/findmnt', args, {encoding: 'utf8'}));
  }
});

test('leased Docker and GitLab failures reach the native upgrade report without private arguments', async t => {
  const {ControllerLeaseService} = require('../../apps/bootstrapper/dist/modules/host/controllerLease.service');
  const {ControllerCommandFailure} = require('../../apps/bootstrapper/dist/modules/host/controllerCommandFailure');
  const {GitlabNativeApiService} = require('../../apps/bootstrapper/dist/modules/gitlab-provision/nativeApi.service');
  const {UpgradeReadCredentialService} = require('../../apps/bootstrapper/dist/modules/gitlab-provision/upgradeReadCredential.service');
  const {fixtureDiagnostic} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry');
  const diagnostics = require('../e2e/public-upgrade-diagnostics.json');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-recovery-command-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const dir of ['configuration/.projects.env', 'host/letsencrypt', 'bin']) {
    fs.mkdirSync(path.join(root, dir), {recursive: true, mode: 0o700});
  }
  const mock = path.join(root, 'bin/docker');
  fs.writeFileSync(mock, '#!/bin/sh\necho private-output >&2\nexit 88\n', {mode: 0o700});
  const lease = new ControllerLeaseService();
  const environment = {...process.env, PATH: path.dirname(mock) + path.delimiter + process.env.PATH};
  const socket = '--host=unix:///var/run/docker.sock';
  lease.acquire({root});
  try {
    for (const [args, operation] of [
      [['image', 'load', '--input', '/private/input'], 'image-load'],
      [['image', 'inspect', 'private-image'], 'image-inspect'],
      [['image', 'ls', '--filter', 'reference=private-image'], 'image-ls'],
      [['image', 'tag', 'private-image', 'private-alias'], 'image-tag'],
      [['compose', '--compatibility', '-p', 'system', '-f', '/private/compose.yml', 'up', '-d', 'bootstrapper'], 'compose-up'],
      [['exec', 'private-image', 'echo', 'up'], undefined],
    ]) {
      await assert.rejects(lease.command(['docker', socket, ...args], 5, Buffer.alloc(0), environment), error => {
        assert(error instanceof ControllerCommandFailure);
        assert.equal(error.exitCode, 88);
        assert.equal(error.signal, null);
        assert.equal(error.outputLimit, false);
        assert.equal(error.operation, operation);
        assert.equal(fixtureDiagnostic(error, diagnostics), diagnostics.dockerOperations[operation] ?? diagnostics.fallback);
        assert(!JSON.stringify(error).includes('private'));
        return true;
      });
      const child = JSON.parse(fs.readFileSync(lease.journal, 'utf8'));
      assert.equal(child.operation, lease.operation);
      assert.equal(child.phase, 'completed');
      assert.equal(child.exitCode, 88);
    }
  } finally {
    lease.finish(false);
  }
  const api = new GitlabNativeApiService({run: async () => {throw Error('private-output');}});
  const context = {containerId:'a'.repeat(64), checkout:root};
  for (const method of ['GET', 'POST']) {
    await assert.rejects(api.request(context, 'private-token', method, 'user'), error => {
      assert.equal(error.uncertain, method !== 'GET');
      assert.equal(fixtureDiagnostic(error, diagnostics), 'gitlab-native-request-incomplete');
      assert(!JSON.stringify(error).includes('private'));
      return true;
    });
  }
  assert.equal(fixtureDiagnostic(Error('gitlab-native-request-incomplete'), diagnostics), diagnostics.fallback);
  const reads = [];
  const credentials = new UpgradeReadCredentialService({
    existing: async () => ({context, credential: {token: 'private-token'}, account: {id: 1}}),
  }, {request: async (_context, _token, method, route) => {
    reads.push([method, route]);
    return {status: 503, value: {message: 'private-response'}};
  }});
  await assert.rejects(credentials.use({directory:root, checkout:root}, () => assert.fail('unexpected dispatch')), error =>
    fixtureDiagnostic(error, diagnostics) === 'upgrade-read-credential-authority-invalid');
  assert.deepEqual(reads, [['GET', 'user'], ['GET', 'personal_access_tokens/self']]);
  assert.equal(credentials.inspect(root), undefined);
});

test('fault verification reads the exact edge checkpoint with read-only live storage',async()=>{
  const calls=[];
  const candidate={id:'a'.repeat(24),spec:{restore:{base:'/recovered-data/platform'},images:{candidate:{id:id('5')}},
    publicUpgrade:{metadata:fixture(),edge}},async inner(args,options){
    calls.push({args,options});
    return args.includes('-e')?'fired':'{"controller":"rollback-started"}';
  }};
  const native=new NativeCLI(candidate);
  for(const guided of [false,true]){
    assert.equal(await native.recoveryFaultObserved(guided),true);
    const {args,options}=calls.at(-1);
    assert(args.includes('--read-only')&&args.includes('--network')&&args.includes('none'));
    assert.deepEqual(args.filter((_,index)=>args[index-1]==='--volume'),[native.live+':'+native.live+':ro']);
    const input=JSON.parse(args.at(-1));
    assert.deepEqual(input,{fixture:native.fixture,live:native.live,checkpoint:native.live+
      '/recovery/controller-updates/'+(guided?'guided-':'')+'candidate-'+candidate.id});
    assert.deepEqual(options,{timeout:30000,boundedTransport:true});
  }
  assert.deepEqual(await native.pairedRecoveryStatus(),{controller:'rollback-started'});
  const {args}=calls.at(-1);
  assert.equal(args[args.indexOf('--operation')+1],'status');
  assert.equal(args[args.indexOf('--plan-dir')+1],
    native.live+'/recovery/public-upgrades/guided-candidate-'+candidate.id);
  assert(!args.some(value=>value.startsWith('type=bind,src=/external-seed')));
});

test('native host helper mounts backup strictly for plan/apply and performs recovery/status without backup storage', async () => {
  const calls = [], candidate = {id: 'a'.repeat(24), spec: {restore: {base: '/recovered-data/platform'}, images: {gitlab: {id: id('7')},candidate:{id:id('8')}}},
    inner: async args => { calls.push(args); return '{}'; }};
  const native = new NativeCLI(candidate);

  candidate.spec.publicUpgrade={metadata:fixture(),edge};
  native.pairedCheckpoint=native.live+'/recovery/controller-updates/candidate-'+candidate.id;
  for(const operation of ['prepare','plan','promote','status','rollback']){
    await native.gitlab(operation,['promote','rollback'].includes(operation)?'b'.repeat(64):undefined);
    const args=calls.at(-1);
    assert(args.includes('--pid')&&args[args.indexOf('--pid')+1]==='host');
    assert(!args.some(value=>value.includes('/external-seed')));
    assert(args.includes('gitlab'));assert(args.includes(native.fixture+'/source'));
    assert(args.includes(native.live+'/configuration/gitlab-prerequisites/candidate-'+candidate.id));
    assert.equal(args.includes('--paired-checkpoint'),operation==='rollback');
    assert.equal(args.includes('--confirm-checkpoint'),operation==='rollback');
    assert.equal(args.includes('--confirm-plan'),operation==='promote');
  }
  calls.length=0;
  await native.invoke(['--operation', 'plan']);
  assert(calls[0].includes('type=bind,src=/external-seed,dst=/external-seed'));
  assert(calls[0].includes(native.fixture + '/source:' + native.fixture + '/source:ro'));
  for(const library of ['/lib/ld-musl-x86_64.so.1','/usr/lib/libstdc++.so.6','/usr/lib/libgcc_s.so.1'])
    assert(calls[0].includes(native.fixture+'/runtime'+library+':'+library+':ro'));
  assert(calls[0].includes(native.fixture+'/runtime:/opt/system-public-upgrade:ro'));
  await native.write(native.fixture+'/token','fixture-private-token');
  const write=calls.at(-1);assert(write.includes('/usr/local/bin/node'));assert(write.includes('write'));
  assert(!write.includes('sh'));assert(!write.includes('fixture-private-token'));

  for (const operation of ['recover', 'status', 'restore-original']) {
    await native.invoke(operation === 'restore-original' ? [operation] : ['--operation', operation]);
    assert(!calls.at(-1).some(value => value.includes('/external-seed')));
    assert(calls.at(-1).includes('/var/run/docker.sock:/var/run/docker.sock'));
    assert(calls.at(-1).includes('--entrypoint'));
  }
  candidate.inner=async(args,options)=>{assert.equal(options.timeout,5000);assert.deepEqual(args.slice(0,4),['exec','system_bootstrapper_1','node','-e']);return JSON.stringify({phase:'completed',exitCode:124,private:'private-token'});};
  const failure=await native.captureGitlabFailure();assert.deepEqual(failure,{phase:'completed',exitCode:124});
  const {recover}=require('./disposable-candidate');
  assert.deepEqual(recover({runId:candidate.id,resources:[],results:[],evidence:{gitlabUpgradeFailure:{...failure,private:'private-token'}}}).evidence.gitlabUpgradeFailure,failure);
  candidate.inner=async()=>{throw Error('private-token');};
  assert.deepEqual(await native.captureGitlabFailure(),{phase:'unavailable'});
});

test('native helper diagnostics identify only the declared phase and preserve bounded exit facts', async () => {
  const {failureReason}=require('./stage-diagnostics');
  const candidate={id:'a'.repeat(24),spec:{restore:{base:'/recovered-data/platform'},images:{candidate:{id:id('7')}}},
    inner:async()=>{throw Object.assign(Error('private credential and upstream stderr'),{exitCode:1,systemCode:'ENOENT'});}};
  const native=new NativeCLI(candidate);
  for(const operation of ['initialize','restore-original','plan','apply','status','recover','gitlab-prepare','gitlab-plan','gitlab-promote','gitlab-status','gitlab-abort','gitlab-rollback']){
    const args=operation.startsWith('gitlab-')?['gitlab','--operation',operation.slice(7)]:['initialize','restore-original'].includes(operation)?[operation]:['--operation',operation];
    await assert.rejects(()=>native.invoke(args),error=>{
      assert.equal(error.message,'public-upgrade-native-'+operation+'-failed');
      assert.equal(failureReason(error.message),error.message);
      assert.equal(error.exitCode,1);assert.equal(error.systemCode,'ENOENT');
      assert(!JSON.stringify(error).includes('credential'));return true;
    });
  }
  candidate.inner=async()=>{throw Error('canceled-or-overall-timeout');};
  await assert.rejects(()=>native.invoke(['initialize']),/^Error: canceled-or-overall-timeout$/);
  for(const reason of ['candidate-overall-timeout','candidate-cleanup-timeout']){
    const failure=Object.assign(Error(reason),{systemCode:'ETIMEDOUT',noRetry:true});
    candidate.inner=async()=>{throw failure;};
    await assert.rejects(()=>native.invoke(['--operation','recover']),error=>{
      assert.equal(error,failure);assert.equal(error.message,reason);assert.equal(error.systemCode,'ETIMEDOUT');
      assert.equal(error.noRetry,true);assert.equal(error.exitCode,undefined);assert.equal(failureReason(error.message),reason);return true;
    });
  }
});

test('fixed native diagnostic markers survive the real Docker sanitizer and native phase wrapper',async()=>{
  const {Candidate}=require('./disposable-candidate');
  const {failureReason}=require('./stage-diagnostics');
  const diagnostics=require('../e2e/public-upgrade-diagnostics.json');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'public-upgrade-diagnostics-'));
  const previousPath=process.env.PATH,previousError=process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR;
  try{
    fs.writeFileSync(path.join(directory,'docker'),'#!'+process.execPath+'\nconsole.error(process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR);process.exit(7);\n',{mode:0o755});
    process.env.PATH=directory+path.delimiter+previousPath;
    const images=Object.fromEntries(['candidate','wizard','gitlab','runner','nginx'].map(role=>[role,{id:id('7'),archive:'/unused/'+role+'.tar'}]));
    const candidate=new Candidate({example:fs.readFileSync(path.resolve(__dirname,'../../infrastructure/system/.docker.env.example'),'utf8'),
      daemonImage:'docker@'+id('8'),images,restore:{base:'/recovered-data/platform'}});
    candidate.daemon='owned-disposable-daemon';
    const native=new NativeCLI(candidate);
    const phases=['initialize','restore-original','plan','apply','status','recover','gitlab-prepare','gitlab-plan','gitlab-promote','gitlab-status','gitlab-abort','gitlab-rollback'];
    const codes=['docker-command-failed','release-changed-after-plan','image-archive-failed-or-timed-out',
      'upgrade-command-preflight-sql-timeout','upgrade-command-migration-status-nonzero-exit',
      'public-gitlab-prerequisite-not-declared','public-gitlab-retained-input-mismatch','public-gitlab-installed-controller-mismatch',
      'public-gitlab-helper-runtime-overlay-refused','public-gitlab-helper-authority-mismatch','public-gitlab-helper-outcome-uncertain',
      ...Object.values(diagnostics.dockerOperations), ...Object.values(diagnostics.planSteps)];
    // Cover every distinct sanitizer code and phase without their redundant Cartesian product.
    for(let index=0;index<Math.max(phases.length,codes.length);index++){
      const code=codes[index%codes.length],operation=Object.values(diagnostics.planSteps).includes(code)?'plan':phases[index%phases.length];
      process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR='private-token\n'+diagnostics.marker+code+'\nprivate-stderr';
      const args=operation.startsWith('gitlab-')?['gitlab','--operation',operation.slice(7)]:['initialize','restore-original'].includes(operation)?[operation]:['--operation',operation];
      await assert.rejects(()=>native.invoke(args),error=>{
        assert.equal(error.message,'public-upgrade-native-'+operation+'-'+code);
        assert.equal(failureReason(error.message),error.message);
        assert.equal(error.exitCode,7);assert(!JSON.stringify(error).includes('private'));return true;
      });
    }
    for(const message of [diagnostics.marker+'private-token',diagnostics.marker+'docker-command-failed private-token',
      'prefix '+diagnostics.marker+'docker-command-failed',diagnostics.marker+'docker-data-sample-failed private-token',
      diagnostics.marker+'public-gitlab-retained-input-mismatch private-token',
      diagnostics.marker+'plan-step-private-token-failed',diagnostics.marker+'plan-step-capture-failed private-token']){
      process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR=message;
      await assert.rejects(()=>native.invoke(['--operation','plan']),error=>error.message==='public-upgrade-native-plan-failed'&&error.exitCode===7);
    }
    for(const code of ['seed-target-unavailable','gitlab-image-does-not-match-configuration','operation-bind-source-changed','storage-fixture-transport-refused',
      'seed-helper-command-failed','seed-helper-operation-failed','seed-operation-failed']){
      process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR='private-token\nSeed operation failed: '+code+'.\n'+
        diagnostics.marker+'plan-step-backup-target-failed\nSeed operation failed: seed-helper-operation-failed.\nprivate-stderr';
      const selected=['seed-helper-command-failed','seed-helper-operation-failed','seed-operation-failed'].includes(code)?'plan-step-backup-target-failed':code;
      await assert.rejects(()=>native.invoke(['--operation','plan']),error=>{
        assert.equal(error.message,'public-upgrade-native-plan-'+selected);
        assert.equal(failureReason(error.message),error.message);assert.equal(error.exitCode,7);
        assert(!JSON.stringify(error).includes('private'));return true;
      });
    }
    let storageCodes;
    const mappedNative=new NativeCLI({id:candidate.id,spec:candidate.spec,inner:async(_args,options)=>{storageCodes=options.failureCodes;return '{}';}});
    await mappedNative.invoke(['--operation','plan']);
    for(const [code,value]of Object.entries(diagnostics.storageErrors)){
      const reason='public-upgrade-native-plan-'+value;
      assert.equal(storageCodes['Seed operation failed: '+code+'.'],reason);
      assert.equal(failureReason(reason),reason);
    }
    for(const message of ['Seed operation failed: private-token.','prefix Seed operation failed: seed-target-unavailable.',
      'Seed operation failed: seed-target-unavailable. suffix','Seed operation failed: seed-target-unavailable',
      'Seed operation failed: seed-target-unavailable..']){
      process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR=message;
      await assert.rejects(()=>native.invoke(['--operation','plan']),error=>error.message==='public-upgrade-native-plan-failed'&&error.exitCode===7);
    }
    assert.equal(failureReason('public-upgrade-native-plan-private-token'),'stage-error');
    assert.equal(failureReason('public-upgrade-native-gitlab-prepare-private-token'),'stage-error');
    await assert.rejects(()=>native.invoke(['gitlab','--operation','private-token']),/^Error: public-upgrade-native-operation-invalid$/);
  }finally{
    process.env.PATH=previousPath;
    if(previousError===undefined)delete process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR;else process.env.SYSTEM_TEST_PUBLIC_UPGRADE_ERROR=previousError;
    fs.rmSync(directory,{recursive:true,force:true});
  }
});

test('prebuilt handoff input binds the immutable npm package to the reviewed source and pipeline', t => {
  const {packageInput, imageFacts} = require('../e2e/prebuilt-layout');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-package-input-'));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const directory = path.join(temporary, 'test-results/npm-package');
  fs.mkdirSync(directory, {recursive: true});
  const {hash, integrity} = require('../../apps/bootstrapper/dist/modules/release/npmIdentity');
  const bytes = Buffer.from('prebuilt sample');
  const source = {sourceRevision: 'a'.repeat(40), sourceTree: 'b'.repeat(40)};
  const identity = {pipelineId: 43, candidateJobId: 15};
  const receipt = {format: 'system-cli-source-v1', name: '@systembootstrapper/cli',
    version: '2.1.0', ...source, pipelineId: identity.pipelineId, packageJobId: 14,
    filename: 'systembootstrapper-cli-2.1.0.tgz', sha256: hash(bytes), integrity: integrity(bytes)};
  const archive = path.join(directory, receipt.filename);
  const receiptFile = path.join(directory, 'receipt.json');
  const writeReceipt = value => fs.writeFileSync(receiptFile, JSON.stringify(value));
  fs.writeFileSync(archive, bytes);
  writeReceipt(receipt);
  const load = () => packageInput(temporary, source, '2.1.0', identity);
  assert.deepEqual(load(), {receipt, archive});
  for (const changed of [{sourceTree: 'e'.repeat(40)}, {pipelineId: 42}, {packageJobId: identity.candidateJobId}]) {
    writeReceipt({...receipt, ...changed});
    assert.throws(load);
  }
  writeReceipt(receipt);
  fs.writeFileSync(archive, 'substitute');
  assert.throws(load);
  fs.unlinkSync(archive);
  fs.writeFileSync(path.join(directory, 'other'), bytes);
  fs.symlinkSync('other', archive);
  assert.throws(load);

  const spec = {sourceRevision: source.sourceRevision, ciIdentity: identity,
    images: {candidate: {id: id('5'), configDigest: id('5')}, wizard: {id: id('6'), configDigest: id('6')}}};
  const inspect = ['5', '6'].map(value => ({Id: id(value), Os: 'linux', Architecture: 'amd64',
    Config: {Labels: {'org.opencontainers.image.revision': source.sourceRevision,
      'org.system-bootstrapper.source-revision': source.sourceRevision,
      'org.system-bootstrapper.test-job': String(identity.candidateJobId), untrusted: 'private'}}}));
  assert.deepEqual(Object.keys(imageFacts(inspect, spec)), ['controller', 'wizard']);
  assert(!JSON.stringify(imageFacts(inspect, spec)).includes('private'));
  inspect[1].Config.Labels['org.system-bootstrapper.test-job'] = '16';
  assert.throws(() => imageFacts(inspect, spec));
});

test('guided fixture uses the production parser, dedicated journal and proper media binding', async () => {
  const {parseGuidedUpgrade} = require('../../apps/bootstrapper/dist/modules/host/guidedUpgradeEntry');
  const candidate = {id: 'a'.repeat(24), spec: {restore: {base: '/recovered-data/platform'},
    publicUpgrade: {metadata: fixture(), edge: {to: '2.1.0'}}, images: {candidate: {id: id('5')}}}};
  const calls = [], confirmation = 'e'.repeat(64);
  candidate.inner = async (args, options) => {
    const index = args.indexOf('guided');
    assert(index > 0 && args[index - 1].endsWith('/tests/e2e/public-upgrade-host.js'));
    const input = parseGuidedUpgrade(args.slice(index + 1));
    assert.equal(input.directory, '/recovered-data/platform/recovery/guided-upgrades/candidate-' + candidate.id);
    assert.equal(input.target, input.operation === 'plan' ? '2.1.0' : undefined);
    assert.equal(input.confirmation, ['plan', 'status'].includes(input.operation) ? undefined : confirmation);
    assert.equal(args.includes('--token-file'), false);
    assert.equal(args.includes('type=bind,src=/external-seed,dst=/external-seed'),
      ['plan', 'apply', 'backup'].includes(input.operation));
    assert(args.some(value => value.startsWith('NODE_EXTRA_CA_CERTS=')));
    assert.equal(options.failureCodes['SYSTEM_PUBLIC_UPGRADE_DIAGNOSTIC guided-upgrade-approved-plan-mismatch'],
      'public-upgrade-native-guided-' + input.operation + '-guided-upgrade-approved-plan-mismatch');
    calls.push(input.operation);
    return '{}';
  };
  const native = new NativeCLI(candidate);
  const packagedEntry = '/recovered-data/platform/public-upgrade-fixture-' + candidate.id +
    '/source/apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry.js';
  await native.guided('plan');
  await native.guided('apply', confirmation);
  await native.guided('status');
  await native.guided('backup', confirmation, native.backupFile('after'));
  await native.guided('recover-paired', confirmation);
  await native.guided('recover-credential', confirmation);
  native.layoutHandoff = {checkoutHydrated: true};
  candidate.inner = async args => {
    assert.equal(args[args.indexOf('guided') - 1], packagedEntry);
    return '{}';
  };
  await native.guided('status');
  assert.deepEqual(calls, ['plan', 'apply', 'status', 'backup', 'recover-paired', 'recover-credential']);
});

test('fixture credential revocation uses the authenticated API before any Rails fallback',async()=>{
  let rails=0;
  const candidate={id:'a'.repeat(24),spec:{restore:{base:'/recovered-data/platform'}},
    api:async(route,token,method)=>{assert.equal(route,'/personal_access_tokens/self');assert.equal(token,'fixture-token');assert.equal(method,'DELETE');},
    rails:async()=>{rails++;}};
  const native=new NativeCLI(candidate);native.token={token:'fixture-token',root_id:1};
  await native.revokeCredential();assert.equal(rails,0);
  await native.revokeCredential();assert.equal(rails,0,'a cleared credential cannot be reused');
  candidate.api=async()=>{throw Error('unavailable');};
  native.token={token:'fixture-token',root_id:1};
  await native.revokeCredential();assert.equal(rails,1);
});

test('a lost verifier credential response reconciles only the owned fixture credential', async () => {
  const scripts = [];
  const candidate = {id: 'a'.repeat(24), spec: {restore: {base: '/recovered-data/platform'},
    publicUpgrade: {edge: {from: '2.0.1', to: '2.1.0', kind: 'controller-wizard', databaseMigration: false}}},
  rails: async script => {
    scripts.push(script);
    if (scripts.length === 1) throw Error('fixture reply lost');
    return {};
  }, api: async () => assert.fail('lost response supplies no token')};
  const native = new NativeCLI(candidate);
  await assert.rejects(native.createCredential(), /fixture reply lost/);
  await native.revokeCredential();
  await native.revokeCredential();
  assert.equal(scripts.length, 2);
  const exact = "name:'disposable-public-upgrade-" + candidate.id + "'";
  assert(scripts.every(script => script.includes(exact)));
  assert(scripts[0].includes("scopes:['read_api']"));
  assert(scripts[1].includes('raise if rows.exists?'));
});

test('native fixture selection adapts only the exact candidate and preserves original selection bytes', () => {
  const {PublicUpgradeSelectionService} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeSelection.service');
  const {imageAssignment} = require('../../apps/bootstrapper/dist/modules/host/releaseSelection.service');
  const service = new PublicUpgradeSelectionService(), directory = fs.mkdtempSync(path.join(os.tmpdir(), 'public-selection-'));
  try {
    const live = path.join(directory, 'live'), configuration = path.join(live, 'configuration');
    fs.mkdirSync(configuration, {recursive:true});
    const raw = Buffer.concat([fs.readFileSync(path.join(__dirname, '../../infrastructure/system/.docker.env.example')), Buffer.from("\nexport BOOTSTRAPPER_IMAGE='"+id('5')+"'\nexport WIZARD_IMAGE='"+id('6')+"'\n")]);
    const metadata = fixture(), input = {live,previous:metadata,spec:{images:{candidate:{id:id('5')},wizard:{id:id('6')}}}};
    const main = path.join(configuration,'.docker.env'), profile = path.join(configuration,'.release-images.env');
    fs.writeFileSync(main,raw,{mode:0o600});fs.writeFileSync(profile,'original-profile\n',{mode:0o600});
    assert.throws(()=>imageAssignment(raw,metadata.images.controller.reference),/public-dockerhub-digest-required/);
    assert.deepEqual(service.execute(directory,'initialize',input),{initialized:true});
    const initialized=fs.readFileSync(main);
    assert(initialized.subarray(0,1184).equals(raw.subarray(0,1184)));
    for(const role of ['controller','wizard'])assert(initialized.includes(metadata.images[role].reference));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configuration,'.release-images.json'))).images,metadata.images);
    assert.throws(()=>service.execute(directory,'initialize',input),/candidate-controller-selector-mismatch|fixture-already-initialized/);
    const originalReceipt=fs.readFileSync(path.join(directory,'original-selection.json'));
    service.migrated(directory,'save-migrated-public-selection',input);
    assert.throws(()=>service.migrated(directory,'save-migrated-public-selection',input),/already-saved/);
    service.migrated(directory,'candidate-pair-selectors',input);
    assert(fs.readFileSync(main).includes(id('5')));
    assert.equal(fs.readFileSync(profile,'utf8'),'original-profile\n');
    assert(fs.readFileSync(path.join(directory,'original-selection.json')).equals(originalReceipt));
    service.migrated(directory,'restore-migrated-public-selection',input);
    assert(fs.readFileSync(main).equals(initialized));
    const changed=initialized.toString().replace(/^export GITLAB_IMAGE=.*$/m,"export GITLAB_IMAGE='foreign'");
    fs.writeFileSync(main,changed);
    assert.throws(()=>service.migrated(directory,'restore-migrated-public-selection',input),/service-selection-changed/);
    assert.equal(fs.readFileSync(main,'utf8'),changed);
    fs.writeFileSync(main,initialized);

    assert.deepEqual(service.execute(directory,'restore-original',input),{restored:true});
    assert.equal(fs.readFileSync(profile,'utf8'),'original-profile\n');assert(!fs.existsSync(path.join(configuration,'.release-images.json')));
    for(const invalid of [Buffer.from(raw.toString().replace(id('5'),id('7'))),Buffer.concat([raw,Buffer.from("export BOOTSTRAPPER_IMAGE='"+id('5')+"'\n")])]){
      assert.throws(()=>service.previousConfiguration(invalid,input),/candidate-controller-/);
    }
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

test('future publication fixture is deterministic and verified by the production authority', () => {
  const {PublicUpgradePublicationService} = require('../../apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service');
  const {HostReleaseAuthorityService} = require('../../apps/bootstrapper/dist/modules/host/releaseAuthority.service');
  const root=path.resolve(__dirname,'../..'), security=require('../../infrastructure/gitlab/security-release.json');
  const input=require('./public-upgrade-fixture').publicationFixture();
  const service=new PublicUpgradePublicationService({verify(){throw Error('unexpected checkpoint');}});
  const first=service.prepare(root,input), second=service.prepare(root,input);
  assert(first.proof.equals(second.proof));assert.deepEqual(first.metadata,second.metadata);
  const generate = "const {PublicUpgradePublicationService}=require('./apps/bootstrapper/dist/modules/testing/publicUpgradePublication.service');const input=require('./tests/shared/public-upgrade-fixture').publicationFixture();process.stdout.write(new PublicUpgradePublicationService({verify(){throw Error('unexpected checkpoint');}}).prepare(process.cwd(),input).proof)";
  assert(first.proof.equals(execFileSync(process.execPath,['-e',generate],{cwd:root})), 'fresh CLI process must reproduce publication bytes');
  const authority=new HostReleaseAuthorityService({});
  const accepted=authority.publicInputs(first.metadata,first.proof,security);
  assert.equal(accepted.release.imageId,input.spec.images.candidate.id);assert.equal(accepted.release.wizardImageId,input.spec.images.wizard.id);
  assert.throws(()=>authority.publicInputs({...first.metadata,publicUpgrade:{...first.metadata.publicUpgrade,sha256:'0'.repeat(64)}},first.proof,security),/provenance-hash/);
  assert.equal(input.gitlabUpgrade.rollbackVerified,undefined,'synthetic future gates never mutate candidate evidence');
  const future=structuredClone(input);future.edge=edge;future.previous.version=edge.from;future.previous.tag='v'+edge.from;future.publicationMode='future-release-before-prerequisite-v1';
  for(const key of ['checkpointVerified','migrationVerified','registryVerified','securityTrustVerified','runnerUpgradeVerified'])delete future.gitlabUpgrade[key];
  const before=JSON.stringify(future);
  const frozen=service.prepare(root,future);
  assert.equal(JSON.stringify(future),before,'future publication never invents observed candidate evidence');
  assert(frozen.proof.equals(service.prepare(root,future).proof));
  authority.publicInputs(frozen.metadata,frozen.proof,security);

});

test('native host fixture keeps diagnostics fixed and runs initialization through the shared Nest module', async (t) => {
  const {upgradeCommandFailureCodes}=require('../../apps/bootstrapper/dist/modules/gitlab-upgrade/commandFailurePolicy');
  const {fixtureDiagnostic}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry');
  const {PublicUpgradeHostService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHost.service');
  const {HostPolicyError}=require('../../apps/bootstrapper/dist/modules/host/install');
  const {publicUpgradePlanSteps,publicUpgradePlanStep,publicUpgradePlanStepSync,publicUpgradePlanFailureStep}=require('../../apps/bootstrapper/dist/modules/host/publicUpgradeFailureContext');
  const diagnostics=require('../e2e/public-upgrade-diagnostics.json');
  for(const code of upgradeCommandFailureCodes)assert.equal(diagnostics.errors[code],code);
  assert.deepEqual(Object.keys(diagnostics.planSteps),publicUpgradePlanSteps);
  for(const step of publicUpgradePlanSteps){
    const error=Object.freeze(new Error('private-token:/private/operator'));
    await assert.rejects(publicUpgradePlanStep('local',()=>publicUpgradePlanStep(step,()=>{throw error;})),caught=>caught===error);
    assert.equal(publicUpgradePlanFailureStep(error),step,'outer context preserves the precise inner step');
    assert.equal(fixtureDiagnostic(error,diagnostics),'plan-step-'+step+'-failed');
    assert.deepEqual(Object.getOwnPropertyNames(error),['stack','message'],'context does not mutate errors');
  }
  for(const error of [new HostPolicyError('completed-native-gitlab-upgrade-required'),
    Object.assign(new Error('/private/secret'),{code:'ENOENT'}),new SyntaxError('private-token'),new TypeError('private-token')]){
    const expected=fixtureDiagnostic(error,diagnostics);
    await assert.rejects(publicUpgradePlanStep('capture',()=>Promise.reject(error)),caught=>caught===error);
    assert.equal(fixtureDiagnostic(error,diagnostics),expected,'known diagnostics take precedence over step context');
  }
  const lockError=Object.freeze(new Error('private-lock-path'));
  assert.throws(()=>publicUpgradePlanStepSync('lock',()=>{throw lockError;}),caught=>caught===lockError);
  assert.equal(publicUpgradePlanFailureStep(lockError),'lock');
  for(const value of ['private-token',null,7]){
    await assert.rejects(publicUpgradePlanStep('capture',()=>Promise.reject(value)),caught=>caught===value);
    assert.equal(publicUpgradePlanFailureStep(value),undefined);
    assert.equal(fixtureDiagnostic(value,diagnostics),diagnostics.fallback);
  }
  const uncommitted=Object.freeze(new Error('private-token'));
  await assert.rejects(publicUpgradePlanStep('private-token',()=>Promise.reject(uncommitted)),caught=>caught===uncommitted);
  assert.equal(publicUpgradePlanFailureStep(uncommitted),undefined);
  assert.equal(fixtureDiagnostic(uncommitted,diagnostics),diagnostics.fallback);
  for(const [label,code] of Object.entries(diagnostics.errors)){
    assert.equal(fixtureDiagnostic(new HostPolicyError(label),diagnostics),code);
    for(const error of [new Error(label),new HostPolicyError(label+':private-token'),new HostPolicyError('private-token:'+label)])
      assert.equal(fixtureDiagnostic(error,diagnostics),diagnostics.fallback);
  }
  assert.equal(fixtureDiagnostic(Object.assign(new Error('/private/secret'),{code:'ENOENT'}),diagnostics),'file-missing');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'public-host-module-'));
  try{
    const root=path.resolve(__dirname,'../..'), input=require('./public-upgrade-fixture').publicationFixture();
    input.live=path.join(directory,'live');fs.mkdirSync(path.join(input.live,'configuration'),{recursive:true});
    fs.symlinkSync(root,path.join(directory,'source'),'dir');
    const {publicUpgradeHostMain}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHostEntry');
    const factory=require('../../apps/bootstrapper/node_modules/@nestjs/core').NestFactory;
    const previousExitCode=process.exitCode;
    for(const mode of ['bootstrap','request','inner','non-plan']){
      const error=Object.freeze(new Error('private-bootstrap-token:/private/operator'));
      let output='',closed=0;
      const create=t.mock.method(factory,'createApplicationContext',async()=>{
        if(mode==='bootstrap'||mode==='non-plan')throw error;
        return {get:()=>({execute:()=>mode==='inner'?publicUpgradePlanStep('backup-target',()=>{throw error;}):Promise.reject(error)}),close:async()=>{closed++;}};
      });
      const stderr=t.mock.method(process.stderr,'write',value=>{output+=value;return true;});
      try{
        const operation=mode==='non-plan'?'status':'plan';
        await publicUpgradeHostMain(['--operation',operation,'--checkout',root,'--persistence-env',path.join(directory,'storage.env'),'--plan-dir',path.join(directory,'unvalidated-plan')],directory);
        const step=mode==='inner'?'backup-target':mode==='non-plan'?undefined:'request';
        assert.equal(publicUpgradePlanFailureStep(error),step);
        assert.equal(output,diagnostics.marker+(step?diagnostics.planSteps[step]:diagnostics.fallback)+'\n');
        assert(!output.includes('private'));
        assert.equal(error.message,'private-bootstrap-token:/private/operator');
        assert.equal(process.exitCode,1);
        assert.equal(closed,mode==='request'||mode==='inner'?1:0);
        assert(!fs.existsSync(path.join(directory,'unvalidated-plan')));
      }finally{
        create.mock.restore();stderr.mock.restore();process.exitCode=previousExitCode;
      }
    }
    fs.writeFileSync(path.join(directory,'fixture.json'),JSON.stringify(input),{mode:0o600});
    const main=path.join(input.live,'configuration/.docker.env');
    fs.writeFileSync(main,Buffer.concat([fs.readFileSync(path.join(root,'infrastructure/system/.docker.env.example')),Buffer.from("\nexport BOOTSTRAPPER_IMAGE='"+input.spec.images.candidate.id+"'\nexport WIZARD_IMAGE='"+input.spec.images.wizard.id+"'\n")]),{mode:0o600});
    const original=fs.readFileSync(main), security=require('../../infrastructure/gitlab/security-release.json');
    const service=new PublicUpgradeHostService();service.read=()=>input;
    fs.mkdirSync(path.join(input.live,'runners'));
    const aliases=[['GITLAB_IMAGE','candidate-gitlab:under-test',security.fromImage],['GITLAB_RUNNER_IMAGE','candidate-runner:under-test',security.runner.fromImage]];
    const select=render=>aliases.reduce((text,[key,alias])=>text.replace(new RegExp('^export '+key+'=.*$','m'),()=>render(key,alias)),original.toString());
    for(const render of [(key,alias)=>key+'='+alias,(key,alias)=>'export '+key+"='"+alias+"'",(key,alias)=>'export '+key+'="'+alias+'"']){
      const raw=select(render)+"\nLITERAL_NOTE='keep\nexport GITLAB_IMAGE=foreign\nall these bytes'\n";
      fs.writeFileSync(main,raw);
      assert.deepEqual(await service.execute(directory,'gitlab-previous-selectors'),{selected:true});
      const expected=aliases.reduce((text,[key,,reference])=>text.replace(new RegExp('^(?:export )?'+key+'=.*$','m'),()=>"export "+key+"='"+reference+"'"),raw);
      assert.equal(fs.readFileSync(main,'utf8'),expected,'only the two actual image assignments change');
      assert(fs.readFileSync(main).subarray(0,1184).equals(original.subarray(0,1184)));
    }
    const baseline=select((key,alias)=>'export '+key+'="'+alias+'"');
    for(const invalid of [
      baseline.replace('candidate-gitlab:under-test','foreign'),
      baseline.replace('candidate-runner:under-test','foreign'),
      baseline+'\nGITLAB_IMAGE=candidate-gitlab:under-test\n',
      baseline+'\nexport GITLAB_RUNNER_IMAGE="candidate-runner:under-test"\n',
      baseline.replace('export GITLAB_IMAGE=','unset GITLAB_IMAGE\nexport GITLAB_IMAGE='),
      baseline+'\nunset GITLAB_RUNNER_IMAGE\n',
      baseline.replace('candidate-gitlab:under-test','$(touch /private/never-run)'),
      baseline.replace('candidate-runner:under-test','$FOREIGN'),
      baseline.replace(/^export GITLAB_RUNNER_IMAGE=.*\n/m,''),
    ]){
      fs.writeFileSync(main,invalid);
      await assert.rejects(service.execute(directory,'gitlab-previous-selectors'),/candidate-previous-service-selector-required/);
      assert.equal(fs.readFileSync(main,'utf8'),invalid,'invalid selector refuses before writing either assignment');
    }
    fs.writeFileSync(main,original);
    fs.mkdirSync(path.join(directory,'runtime'),{recursive:true});
    const {PublicUpgradeRuntimeService}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeRuntime.service');
    new PublicUpgradeRuntimeService().copyApplication(root,path.join(directory,'runtime'));
    const runtime=path.join(directory,'runtime');
    for(const name of ['dist','node_modules','assets'])assert(fs.statSync(path.join(runtime,name)).isDirectory(), 'relocated Root runtime contains '+name);
    assert(fs.readFileSync(path.join(runtime,'package.json')).equals(fs.readFileSync(path.join(root,'apps/bootstrapper/package.json'))));
    assert(fs.readFileSync(path.join(runtime,'config/gitlab/security-release.json')).equals(fs.readFileSync(path.join(root,'infrastructure/gitlab/security-release.json'))));
    assert(!fs.existsSync(path.join(runtime,'operations')), 'relocated runtime uses the native Root package');
    assert(!fs.existsSync(path.join(runtime,'gitlab/upgrade-child.js')), 'process watchdog is compiled with the native application');
    const entry=path.join(root,'tests/e2e/public-upgrade-host.js');
    const result=execFileSync(process.execPath,[entry,'initialize'],{env:{...process.env,SYSTEM_PUBLIC_UPGRADE_FIXTURE:directory},encoding:'utf8'});
    assert.deepEqual(JSON.parse(result),{initialized:true});
    const {NestFactory}=require('../../apps/bootstrapper/node_modules/@nestjs/core');
    const {PublicUpgradeHostModule}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHost.module');
    const {fixtureHostProcess}=require('../../apps/bootstrapper/dist/modules/testing/publicUpgradeHost.service');
    const app=await NestFactory.createApplicationContext(PublicUpgradeHostModule.register(directory,root),{logger:false,abortOnError:false});
    try{
      const service=app.get(PublicUpgradeHostService),request=service.transport(directory,root);
      const previous=await request('https://github.com/example/system/releases/download/v1.1.3/system-release-v1.1.3.json');
      assert.deepEqual(await previous.json(),input.previous);
      const target=await request('https://github.com/example/system/releases/download/v1.2.0/system-release-v1.2.0.json');
      assert.equal((await target.json()).version,'1.2.0');
      for(const url of ['https://github.com/foreign/system/releases/download/v1.2.0/system-release-v1.2.0.json','https://github.com/example/system/releases/download/v1.2.0/foreign.json'])await assert.rejects(request(url),/candidate-public-/);
      assert.equal(fixtureHostProcess.run('systemctl',['is-active','certbot.timer']).stdout,'active\n');
      assert.equal(fixtureHostProcess.run(process.execPath,['-e',"process.stdout.write('native')"]).stdout,'native');
    }finally{await app.close();}
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
