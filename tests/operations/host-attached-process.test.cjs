'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {NativeHostAttachedProcess} = require('../../apps/bootstrapper/dist/modules/host/attachedProcess');

const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
for (const signal of signals) test('attached host process forwards '+signal+' and treats even a clean exit as uncertain', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'host-attachment-'));
  const ready = path.join(directory, 'ready'), stopped = path.join(directory, 'stopped');
  const script = path.join(directory, 'child.cjs');
  const previous = signals.map(signal => process.listenerCount(signal));
  fs.writeFileSync(script, `const fs=require('node:fs');
for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.on(signal,()=>{fs.writeFileSync(process.argv[3],signal);process.exit(0);});
fs.writeFileSync(process.argv[2],String(process.pid));
setInterval(()=>{},1000);
`);
  let completion, settled = false;
  try {
    completion = new NativeHostAttachedProcess().run(process.execPath, [script, ready, stopped], {...process.env})
      .finally(() => { settled = true; });
    const result = assert.rejects(completion, /host-storage-launch-outcome-uncertain/);
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(ready) && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert(fs.existsSync(ready), 'child must install its signal handler before termination');
    process.emit(signal);
    if (signal !== 'SIGTERM') process.emit('SIGTERM');
    await result;
    assert.equal(fs.readFileSync(stopped, 'utf8'), signal);
    assert.deepEqual(signals.map(signal => process.listenerCount(signal)), previous);
  } finally {
    if (!settled && fs.existsSync(ready)) {
      try { process.kill(Number(fs.readFileSync(ready, 'utf8')), 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    if (completion) await completion.catch(() => {});
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('missing attached command fails without retaining signal listeners', async () => {
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  const previous = signals.map(signal => process.listenerCount(signal));
  await assert.rejects(new NativeHostAttachedProcess().run('/missing/bootstrapper-command', [], {}), /outcome-uncertain/);
  assert.deepEqual(signals.map(signal => process.listenerCount(signal)), previous);
});


test('interrupted attachment drains a stubborn descendant even after its leader exits', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'host-attachment-ignore-'));
  const ready = path.join(directory, 'ready'), workerReady = path.join(directory, 'worker-ready');
  const script = path.join(directory, 'child.cjs');
  const previous = process.listenerCount('SIGTERM');
  fs.writeFileSync(script, `process.on('SIGTERM',()=>process.exit(0));
require('node:child_process').spawn(process.execPath,['-e',
  "process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)",
  process.argv[3]],{stdio:'inherit'});
require('node:fs').writeFileSync(process.argv[2],String(process.pid));
setInterval(()=>{},1000);`);
  let completion, settled = false;
  try {
    completion = new NativeHostAttachedProcess(50).run(process.execPath, [script, ready, workerReady], {...process.env})
      .finally(() => { settled = true; });
    const result = assert.rejects(completion, /outcome-uncertain/);
    const deadline = Date.now() + 5000;
    while (!(fs.existsSync(ready) && fs.existsSync(workerReady)) && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert(fs.existsSync(ready) && fs.existsSync(workerReady));
    const pid=Number(fs.readFileSync(workerReady,'utf8'));
    const marker='/proc/'+pid+'/stat';
    assert(fs.existsSync(marker));
    process.emit('SIGTERM');
    await result;
    try {assert.match(fs.readFileSync(marker,'utf8').split(') ').at(-1),/^[ZX] /);}
    catch(error){if(error.code!=='ENOENT')throw error;}
    assert.equal(process.listenerCount('SIGTERM'), previous);
  } finally {
    if (!settled && fs.existsSync(ready)) {
      try { process.kill(-Number(fs.readFileSync(ready, 'utf8')), 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    if (completion) await completion.catch(() => {});
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test('attachment inherits stdin and output descriptors and keeps cancellation grace separate from elapsed runtime', () => {
  const modulePath=require.resolve('../../apps/bootstrapper/dist/modules/host/attachedProcess');
  const payload=Buffer.from([0,255,10]);
  for(const json of [false,true]) {
    const parent=`const {NativeHostAttachedProcess}=require(${JSON.stringify(modulePath)});
      const child="const fs=require('node:fs');setTimeout(()=>{fs.writeSync(1,fs.readFileSync(0));fs.writeSync(2,'diagnostic');},80)";
      new NativeHostAttachedProcess(10).run(process.execPath,['-e',child],process.env,${json})
        .catch(error=>{console.error(error.message);process.exitCode=1;});`;
    const run=spawnSync(process.execPath,['-e',parent],{input:payload,timeout:5000});
    assert.equal(run.status,0,run.stderr.toString());
    assert.deepEqual(run.stdout,json?Buffer.alloc(0):payload);
    assert.deepEqual(run.stderr,json?Buffer.concat([payload,Buffer.from('diagnostic')]):Buffer.from('diagnostic'));
  }
});
