'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const child = require('child_process');
const {ManagedChildFailure, ManagedChildProcess} = require('../../apps/bootstrapper/dist/common/runtime/managedChild');
const {createSourceTransferPort, transfer: transferSource} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/sourceTransfer.service');
const sha = 'a'.repeat(40), historicalSha = 'b'.repeat(40), destination = 'https://gitlab.example.test/team/fork.git';
const origin = 'https://source.example.test/fork.git', master = 'refs/heads/master';
const producers = '# approved native CI fixture\n';
const input = {origin, destination, token: 'fixture-scoped-token', approvedFiles: [
  {path: '.gitlab/primary.yml', sha256: crypto.createHash('sha256').update(producers).digest('hex')}]};
const refs = [...Array.from({length: 7}, (_, n) => [historicalSha, 'refs/heads/codex/history-' + n]),
  [sha, master], [historicalSha, 'refs/tags/v0.1.0']];
let actual, calls, pushes, failure, sourceRefs, advertised, symbolic, native, afterPush, address;
function reset() {
  actual = new Map(); calls = []; pushes = []; failure = undefined; afterPush = undefined;
  sourceRefs = refs; advertised = 'ref: ' + master + '\tHEAD\n' + sha + '\tHEAD'; symbolic = master;
  address = '1.1.1.1';
}
reset();
const managed = new ManagedChildProcess();
const runner = {async run(command, args, options) {
  assert.equal(command, 'git');
  if (native) {
    const mapped = args.map(value => value === origin ? native.source : value === destination ? native.destination : value);
    if (args.includes('clone')) native.staging = path.dirname(args.at(-1));
    const result = await managed.run('git', ['-c', 'protocol.file.allow=always', ...mapped], {
      ...options, ...(native.timeout && args.includes('push') ? {timeout: native.timeout,
        env: {...options.env, PREVIEW_TEST_STAGING: native.staging}} : {}),
    });
    if (args.includes('clone')) fixtureGit(args.at(-1), 'config', 'push.followTags', 'true');
    return result;
  }
  calls.push({args, options});
  if (args.includes(destination)) {
    assert.equal(options.env.GIT_CONFIG_COUNT, '3');
    assert.equal(options.env.GIT_CONFIG_KEY_0, 'credential.helper');
    assert.equal(options.env.GIT_CONFIG_VALUE_0, '');
    assert.equal(options.env.GIT_CONFIG_KEY_1, 'http.' + destination + '.extraHeader');
    assert.equal(options.env.GIT_CONFIG_VALUE_1, '');
    assert.equal(options.env.GIT_CONFIG_KEY_2, 'http.' + destination + '.extraHeader');
    assert.equal(options.env.GIT_CONFIG_VALUE_2, 'Authorization: Basic ' + Buffer.from('oauth2:' + input.token).toString('base64'));
  } else assert(!options.env.GIT_CONFIG_COUNT, 'Source reads must never receive destination credentials');
  assert(!options.env.GIT_ASKPASS);
  assert(!options.env.PREVIEW_GIT_TOKEN);
  let output = '';
  const push = args.includes('push'), ordinal = pushes.length + 1;
  if (failure && args.includes(failure.command) && (!failure.ordinal || failure.ordinal === ordinal) && !failure.after) {
    throw managedFailure(failure.error);
  }
  if (args.includes('clone')) {
    assert(args.includes('http.curloptResolve=source.example.test:443:1.1.1.1'));
    assert(args.includes('protocol.allow=never')); assert(args.includes('http.proxy='));
    assert(!options.env.PREVIEW_GIT_TOKEN); assert(!options.env.GIT_ASKPASS);
    fs.mkdirSync(args.at(-1));
  } else if (args.includes('show')) {
    assert(!options.env.PREVIEW_GIT_TOKEN); output = producers;
  } else if (args.includes('for-each-ref')) output = sourceRefs.map(row => row.join(' ')).join('\n');
  else if (args.includes('symbolic-ref')) output = symbolic;
  else if (args.includes('ls-remote') && args.includes(destination)) output = [...actual].map(([ref, id]) => id + '\t' + ref).join('\n');
  else if (args.includes('ls-remote')) {
    assert(args.includes('http.curloptResolve=source.example.test:443:1.1.1.1'));
    assert(!options.env.PREVIEW_GIT_TOKEN); assert(!options.env.GIT_ASKPASS); output = advertised;
  } else if (push) {
    const selected = args.filter(value => /^refs\/(?:heads|tags)\/.+:refs\//.test(value)).map(value => value.split(':')[0]);
    pushes.push({args, selected});
    assert(args.includes('--atomic')); assert(args.includes('--no-follow-tags')); assert(!args.includes('--force'));
    for (const name of selected) assert(args.includes('--force-with-lease=' + name + ':'));
    assert.equal(args.filter(value => value.startsWith('--force-with-lease=')).length, selected.length);
    assert(!args.join(' ').includes(input.token));
    assert(calls.some(row => row.args.includes('show')), 'Producer verification must precede either push');
    for (const name of selected) {
      assert(!actual.has(name), 'An import must never overwrite a ref');
      actual.set(name, sourceRefs.find(row => row[1] === name)[0]);
    }
    if (afterPush) afterPush(ordinal);
  } else throw Error('Unexpected Git action');
  if (failure && push && failure.command === 'push' && failure.ordinal === ordinal && failure.after) throw managedFailure(failure.error);
  return output;
}};
function managedFailure(error) {
  if (error instanceof ManagedChildFailure) return error;
  const spawned = !['ENOENT','EACCES'].includes(error.code), timeout = error.code === 'ETIMEDOUT';
  return new ManagedChildFailure('git',timeout||!spawned?null:1,timeout?'SIGTERM':null,
    timeout||!spawned,undefined,timeout?'timeout':spawned?'nonzero-exit':'spawn-failure',[],undefined,spawned);
}
const port = createSourceTransferPort(runner, async () => [{address}]);
const transfer = value => transferSource(value,port);
const cleaned = () => {
  for (const row of calls.filter(row => row.args.includes('clone')))
    assert(!fs.existsSync(path.dirname(row.args.at(-1))), 'Temporary clone survived transfer');
};
function fixtureGit(cwd, ...args) {
  return child.execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
}
(async () => {
  for (const invalid of [{username: 'bad:name'}, {username: 'bad\nname'}, {token: 'bad\ntoken'}])
    await assert.rejects(transfer({...input, ...invalid}), /scoped temporary repository credential/);
  for (const invalid of ['http://source.example.test/fork.git','https://private:secret@source.example.test/fork.git',
    'https://source.example.test:8443/fork.git','https://source.example.test/fork.git#branch', 'not a URL'])
    await assert.rejects(transfer({...input,origin:invalid}), error => /anonymous HTTPS source/.test(error.message) && !String(error).includes('secret'));
  assert.equal(calls.length,0);
  const {sourcePreflight} = require('../../apps/bootstrapper/dist/modules/project-lifecycle/sourceEntry');
  await assert.rejects(sourcePreflight('https://source.example.test:8443/fork.git'), /anonymous HTTPS source/);
  assert.equal((await transfer(input)).imported, true);
  const authenticated = calls.find(row => row.args.includes(destination)).options.env;
  const header = child.execFileSync('git', ['config', '--get-urlmatch', 'http.extraHeader', destination + '/info/refs'], {cwd:os.tmpdir(),env:authenticated,encoding:'utf8'});
  assert(header.includes('Authorization: Basic '));
  for (const other of [origin, 'https://gitlab.example.test/team/other.git', destination + '-other']) {
    const result = child.spawnSync('git', ['config', '--get-urlmatch', 'http.extraHeader', other], {cwd:os.tmpdir(),env:authenticated,encoding:'utf8'});
    assert.equal(result.status, 1, 'Repository authorization must not match another URL');
    assert.equal(result.stdout, '');
  }
  assert.equal(pushes.length, 2);
  assert.deepEqual(pushes[0].selected, [master], 'Historical ref ordering must not displace default-branch CI');
  assert(!pushes[0].args.some(value => /ci\.skip|push-option/.test(value)), 'Candidate CI must use an ordinary source push');
  assert(pushes[1].args.includes('--push-option=ci.skip'));
  assert.equal(pushes[1].selected.length, refs.length - 1);
  assert(!pushes[1].selected.includes(master));
  cleaned();
  assert.equal((await transfer(input)).unchanged, true); assert.equal(pushes.length, 2, 'Complete old imports are not repushed or assigned invented pipelines');
  cleaned();

  reset(); sourceRefs = [[sha, master]];
  assert.equal((await transfer(input)).imported, true); assert.equal(pushes.length, 1);
  assert(!pushes[0].args.includes('--push-option=ci.skip')); cleaned();

  reset(); actual.set(master, sha);
  assert.equal((await transfer(input)).imported, true);
  assert.equal(pushes.length, 1); assert(pushes[0].args.includes('--push-option=ci.skip'));
  assert(!pushes[0].selected.includes(master), 'Default-only resumption must preserve its original native pipeline'); cleaned();

  for (const remote of [new Map([[master, historicalSha]]), new Map([[master, sha], [refs[0][1], historicalSha]]),
    new Map([[refs[0][1], historicalSha]]), new Map([...refs.map(([id, name]) => [name, id]), ['refs/heads/operator-edits', historicalSha]])]) {
    reset(); actual = remote;
    await assert.rejects(transfer(input), /changed or additional refs/); assert.equal(pushes.length, 0); cleaned();
  }
  reset(); afterPush = ordinal => { if (ordinal === 1) actual.set('refs/heads/operator-edits', historicalSha); };
  await assert.rejects(transfer(input), /changed or additional refs/);
  assert.equal(pushes.length, 1, 'Unknown refs appearing after the default push must block historical import'); cleaned();
  reset(); afterPush = ordinal => { if (ordinal === 2) actual.set(master, historicalSha); };
  await assert.rejects(transfer(input), /changed or additional refs/);
  assert.equal(actual.get(master), historicalSha, 'Historical transfer must not overwrite a concurrent default-branch edit'); cleaned();
  reset(); failure = {command: 'push', ordinal: 2, error: Object.assign(Error('private failure'), {code: 'ENOENT'})};
  await assert.rejects(transfer(input), error => !error.uncertain && !error.message.includes('private'));
  assert.deepEqual([...actual], [[master, sha]], 'A definite historical-transfer failure preserves the confirmed default-only state');
  cleaned(); failure = undefined;
  await transfer(input); assert.equal(pushes.length, 2); assert(pushes[1].args.includes('--push-option=ci.skip')); cleaned();

  for (const [ordinal, code, after, uncertain] of [[1, 'ETIMEDOUT', false, true], [1, 'ECONNRESET', true, true],
    [2, 'ETIMEDOUT', false, true], [2, 'ECONNRESET', true, true], [1, 'ENOENT', false, false], [2, 'EACCES', false, false]]) {
    reset(); failure = {command: 'push', ordinal, after, error: Object.assign(Error('private transport stderr'), {code})};
    await assert.rejects(transfer(input), error => (error.uncertain === true) === uncertain &&
      (!uncertain || error.action === 'preview-source-push') && !error.message.includes('private'));
    cleaned();
  }
  for (const command of ['clone', 'ls-remote']) {
    reset(); failure = {command, error: Object.assign(Error('private read stderr'), {code: 'ETIMEDOUT'})};
    await assert.rejects(transfer(input), error => !error.uncertain && !error.message.includes('private'));
    assert.equal(pushes.length, 0); cleaned();
  }
  reset();
  failure = {command:'push',ordinal:1,error:new ManagedChildFailure('git',null,'SIGTERM',true,undefined,
    'timeout',['group-drain-unconfirmed'],undefined,true)};
  let retained;
  try {
    await assert.rejects(transfer(input), error => error.uncertain && error.action==='preview-source-push' &&
      error.reason==='timeout' && error.cleanupStatus==='process-unconfirmed');
    retained=path.dirname(calls.find(row=>row.args.includes('clone')).args.at(-1));
    assert.equal(fs.lstatSync(retained).mode&0o777,0o700);
    assert(fs.existsSync(path.join(retained,'source.git')));
    assert.equal(pushes.length,0);
  } finally { if(retained)fs.rmSync(retained,{recursive:true,force:true}); }

  reset(); failure={command:'push',ordinal:1,error:{code:'ETIMEDOUT'}};
  const remove=fs.rmSync;
  let removalAttempt;
  fs.rmSync=(filename,options)=>{
    if(filename===path.dirname(calls.find(row=>row.args.includes('clone'))?.args.at(-1)||'/never')) {
      removalAttempt=filename; throw Error('private cleanup storage detail');
    }
    return remove(filename,options);
  };
  try {
    await assert.rejects(transfer(input),error => /Source transfer failed/.test(error.message) && error.uncertain &&
      error.reason==='timeout' && error.cleanupStatus==='staging-cleanup-failed' && !JSON.stringify(error).includes('private'));
    assert(removalAttempt);
  } finally {
    fs.rmSync=remove;
    if(removalAttempt)remove(removalAttempt,{recursive:true,force:true});
  }
  reset(); advertised = 'ref: refs/heads/other\tHEAD\n' + sha + '\tHEAD';
  await assert.rejects(transfer(input), /default branch changed/); assert.equal(pushes.length, 0);
  reset(); sourceRefs = [[historicalSha, 'refs/tags/tag-only']];
  await assert.rejects(transfer(input), /default branch changed/); assert.equal(pushes.length, 0);
  reset();
  await assert.rejects(transfer({...input, approvedFiles: [{path: '.gitlab/primary.yml', sha256: '0'.repeat(64)}]}), /producers differ/);
  assert.equal(pushes.length, 0);
  address = '169.254.169.254';
  await assert.rejects(transfer(input), /public network/); assert.equal(pushes.length, 0);
  address = '1.1.1.1';

  // Real bare Git repositories verify two server-side receive transactions and
  // actual push options, not just the client's argument construction.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-real-ref-transfer-'));
  try {
    const source = path.join(directory, 'source'), target = path.join(directory, 'target.git'), events = path.join(directory, 'receives');
    fs.mkdirSync(source); fixtureGit(source, 'init', '--quiet', '--initial-branch=master');
    fs.mkdirSync(path.join(source, '.gitlab')); fs.writeFileSync(path.join(source, '.gitlab/primary.yml'), producers);
    const binary=Buffer.alloc(5*1024*1024,0x81),binaryPath='.gitlab/cli/system-bootstrapper.tgz';
    fs.mkdirSync(path.join(source,'.gitlab/cli'));fs.writeFileSync(path.join(source,binaryPath),binary);
    const nativeInput={...input,approvedFiles:[...input.approvedFiles,{path:binaryPath,sha256:crypto.createHash('sha256').update(binary).digest('hex')}]};
    fixtureGit(source, 'add', '.'); fixtureGit(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Native CI fixture');
    for (let n = 0; n < 7; n++) fixtureGit(source, 'branch', 'codex/history-' + n);
    fixtureGit(source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'tag', '-a', 'v0.1.0', '-m', 'Historical tag', '--no-sign', '--', 'HEAD');
    fixtureGit(directory, 'init', '--quiet', '--bare', '--initial-branch=master', target);
    fixtureGit(target, 'config', 'receive.advertisePushOptions', 'true');
    fs.writeFileSync(path.join(target, 'hooks/pre-receive'), '#!/bin/sh\nset -eu\nprintf "push:%s:%s\\n" "${GIT_PUSH_OPTION_COUNT:-0}" "${GIT_PUSH_OPTION_0:-}" >> "$PREVIEW_TEST_RECEIVES"\ncat >> "$PREVIEW_TEST_RECEIVES"\n', {mode: 0o755});
    const previousEvents = process.env.PREVIEW_TEST_RECEIVES;
    process.env.PREVIEW_TEST_RECEIVES = events;
    native = {source, destination: target};
    try {
      assert.equal((await transfer(nativeInput)).imported, true);
      const transactions = fs.readFileSync(events, 'utf8').split('push:').filter(Boolean);
      assert.equal(transactions.length, 2);
      assert(transactions[0].startsWith('0:\n')); assert.equal(transactions[0].trim().split('\n').length, 2);
      assert(transactions[0].includes(' ' + master));
      assert(transactions[1].startsWith('1:ci.skip\n')); assert(!transactions[1].includes(' ' + master));
      assert.equal(fixtureGit(target, 'for-each-ref', '--format=%(refname)').split('\n').length, 9);
      assert.equal((await transfer(nativeInput)).unchanged, true);
      assert.equal(fs.readFileSync(events, 'utf8').split('push:').length - 1, 2);
      const resume = path.join(directory, 'resume.git'), reject = path.join(directory, 'reject-history');
      fixtureGit(directory, 'init', '--quiet', '--bare', '--initial-branch=master', resume);
      fixtureGit(resume, 'config', 'receive.advertisePushOptions', 'true');
      fs.writeFileSync(reject, 'reject one historical transaction');
      fs.writeFileSync(path.join(resume, 'hooks/pre-receive'), '#!/bin/sh\nset -eu\ncat >/dev/null\nif [ "${GIT_PUSH_OPTION_0:-}" = ci.skip ] && [ -e "' + reject + '" ]; then rm -- "' + reject + '"; exit 1; fi\n', {mode: 0o755});
      native.destination = resume;
      await assert.rejects(transfer(nativeInput), error => error.uncertain === true && error.action === 'preview-source-push');
      assert.equal(fixtureGit(resume, 'for-each-ref', '--format=%(refname)'), master);
      assert.equal((await transfer(nativeInput)).imported, true, 'Exact default-only state can resume after an inspected settled Git rejection');
      assert.equal(fixtureGit(resume, 'for-each-ref', '--format=%(refname)').split('\n').length, 9);

      const stalled=path.join(directory,'stalled.git'), exited=path.join(directory,'receive-termination');
      fixtureGit(directory,'init','--quiet','--bare','--initial-branch=master',stalled);
      fs.writeFileSync(path.join(stalled,'hooks/pre-receive'), '#!'+process.execPath+'\n' +
        'const fs=require("node:fs"); const timer=setInterval(()=>{},1000);\n' +
        'process.on("SIGTERM",()=>{clearInterval(timer);fs.writeFileSync(process.env.PREVIEW_TEST_TERMINATION,' +
        'fs.existsSync(process.env.PREVIEW_TEST_STAGING+"/source.git")?"settled\\n":"stage-removed\\n");process.exitCode=1;});\n' +
        'fs.writeFileSync(process.env.PREVIEW_TEST_TERMINATION,"started\\n");\n', {mode:0o755});
      const previousTermination = process.env.PREVIEW_TEST_TERMINATION;
      process.env.PREVIEW_TEST_TERMINATION=exited;
      try {
        native.destination=stalled;native.timeout=1500;
        await assert.rejects(transfer(nativeInput),error=>error.uncertain===true && error.action==='preview-source-push' &&
          error.reason==='timeout' && error.cleanupStatus===undefined);
        assert.equal(fs.readFileSync(exited,'utf8'),'settled\n','Receive-pack descendants must terminate before the clone is removed');
        assert(!fs.existsSync(native.staging));
        assert.equal(fixtureGit(stalled,'for-each-ref','--format=%(refname)'),'','A timed-out push is not replayed');
      } finally {
        if(previousTermination===undefined)delete process.env.PREVIEW_TEST_TERMINATION;
        else process.env.PREVIEW_TEST_TERMINATION=previousTermination;
      }
    } finally {
      native = undefined;
      if (previousEvents === undefined) delete process.env.PREVIEW_TEST_RECEIVES;
      else process.env.PREVIEW_TEST_RECEIVES = previousEvents;
    }
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
  console.log('Preview source transfer: default-first native CI, separate atomic historical ci.skip, exact partial/full retries, conservative uncertain mutations, producer/credential guards and actual bare-Git receive transactions passed.');
})().catch(error => {console.error(error); process.exitCode = 1;});
