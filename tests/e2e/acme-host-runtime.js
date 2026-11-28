'use strict';
// Test-only native Certbot transport. The accepted controller image supplies the
// same compiled Nest certificate provider used on the real host.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const codes = Object.freeze({
  input: 'acme-native-input-runtime-failed',
  certbot: 'acme-native-certbot-invocation-failed',
  refused: 'acme-native-certbot-refused',
  deploy: 'acme-native-deploy-marker-failed',
  publish: 'acme-native-publish-reload-failed',
  canceled: 'canceled-or-overall-timeout',
  unconfirmed: 'acme-native-outcome-unconfirmed',
});
const failureLine = code => 'Native ACME host integration failure ' + code;
const failureCodes = Object.freeze(Object.fromEntries(Object.values(codes).map(code => [failureLine(code), code])));
const cleanupUnconfirmed = Symbol('ACME fixture cleanup unconfirmed');

function loadRuntime(layout) {
  if (layout !== 'controller' && layout !== 'checkout') throw Error('Invalid ACME runtime layout.');
  const root = path.resolve(__dirname, '../..');
  const runtime = layout === 'controller' ? root : path.join(root, 'apps/bootstrapper');
  const {NestFactory} = require(path.join(runtime, 'node_modules/@nestjs/core'));
  const {HostCertificateService} = require(path.join(runtime, 'dist/modules/host-bootstrap/certificate.service.js'));
  const {ManagedChildProcess} = require(path.join(runtime, 'dist/common/runtime/managedChild.js'));
  return {NestFactory, HostCertificateService, ManagedChildProcess};
}

function basePaths(base){
  if(!['/candidate-data/platform','/recovered-data/platform'].includes(base))throw Error('acme-owned-data-root-required');
  return {base,parent:path.posix.dirname(base),state:base+'/host/letsencrypt',tools:base+'/acme-test-tools',webroot:base+'/ssl/acme-http01'};
}

async function run(input, dependencies = {}) {
  if (!input || !net.isIPv4(input.caAddress) || input.certbotReference !== 'acme-certbot:under-test' ||
      !Array.isArray(input.args) || input.args.some(value => typeof value !== 'string' || /[\0\r\n]/.test(value)))
    throw Error('Invalid isolated ACME host input.');
  const selectedPaths = basePaths(input.base), paths = dependencies.paths || selectedPaths;
  const {NestFactory, HostCertificateService, ManagedChildProcess} = loadRuntime(dependencies.runtimeLayout ?? 'checkout');
  const native = dependencies.native || new ManagedChildProcess();
  const checkout = dependencies.checkout || '/system';
  const selector = dependencies.selector || '/tmp/acme-persistence.env';
  const marker = path.join(paths.state, '.fixture-deploy-fired');
  const environment = {...process.env, PERSISTENCE_ENV_FILE: selector};
  fs.writeFileSync(selector, 'PERSISTENCE_MODE=local\nPERSISTENT_MOUNT=/\nPERSISTENT_DIR=' + paths.base + '\n', {flag: 'wx', mode: 0o600});
  const abort = new AbortController(), cancel = () => abort.abort();
  process.on('SIGINT', cancel); process.on('SIGTERM', cancel);
  let app, primary;
  const markPhase = dependencies.markPhase ?? (() => {});
  const transport = {
    async run(binary, args, options) {
      if (binary !== '/usr/bin/certbot') return native.run(binary, args, options);
      markPhase('deploy');
      fs.rmSync(marker, {force: true});
      markPhase('certbot');
      const output = await native.run('docker', ['--host=unix:///var/run/docker.sock', 'run', '--rm', '--pull', 'never',
        '--name', 'acme-certbot-operation', '--memory', '256m', '--cpus', '0.5', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--tmpfs', '/var/lib/letsencrypt', '--tmpfs', '/var/log/letsencrypt', '--add-host', 'pebble:' + input.caAddress,
        '--env', 'REQUESTS_CA_BUNDLE=/fixture-tools/pebble.minica.pem',
        '--volume', paths.state + ':/etc/letsencrypt', '--volume', paths.tools + ':/fixture-tools:ro',
        '--volume', paths.webroot + ':' + paths.webroot, input.certbotReference, ...args,
        '--deploy-hook', 'touch /etc/letsencrypt/.fixture-deploy-fired'], {...options, discardOutput: true});
      markPhase('deploy');
      if (!fs.existsSync(marker)) throw Error('Real Certbot deploy hook did not fire.');
      markPhase('publish');
      // Publish and reload while renew() still holds the real durable lease.
      await app.get(HostCertificateService).publish(checkout, {...environment, RENEWED_LINEAGE: path.join(dependencies.systemRoot || '/', 'etc/letsencrypt/live/recovery-fixture')}, abort.signal);
      return output;
    },
  };
  class AcmeHostModule {}
  try {
    app = await NestFactory.createApplicationContext({module: AcmeHostModule,
      providers: [{provide: HostCertificateService, useFactory: () => new HostCertificateService(transport, dependencies.systemRoot || '/')}],
    }, {logger: false, abortOnError: false});
    await app.get(HostCertificateService).renew(checkout, input.args, environment, abort.signal);
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    process.off('SIGINT', cancel); process.off('SIGTERM', cancel);
    const failures = [];
    try { await app?.close(); } catch (error) { failures.push(error); }
    try { fs.unlinkSync(selector); } catch (error) { failures.push(error); }
    if (failures.length) {
      throw Object.assign(new AggregateError(primary ? [primary, ...failures] : failures,
        'Native ACME host integration cleanup unconfirmed.', { cause: primary }), { [cleanupUnconfirmed]: true });
    }
  }
}
module.exports = {run, basePaths};

function outcome(code, exitCode = 1) {
  return {line: failureLine(code), exitCode};
}

async function runCommand(raw, dependencies = {}) {
  let phase = 'input';
  try {
    await run(JSON.parse(raw), {...dependencies, markPhase(next) { phase = next; }});
  } catch (error) {
    const operation = error?.[cleanupUnconfirmed] ? error.cause : error;
    const combined = operation instanceof AggregateError &&
      operation.message === 'certificate-renewal-and-lease-cleanup-failed';
    const releaseFailed = combined || operation?.message === 'certificate-lease-owner-changed' ||
      operation?.message === 'certificate-lease-cleanup-failed';
    const child = combined ? operation.cause : operation;
    const native = child?.name === 'ProcessFailure';
    if (native && child.failureKind === 'cancelled') return outcome(codes.canceled);
    const exit = child?.status;
    const settled = native && child.spawned && child.failureKind === 'nonzero-exit' &&
      child.uncertain === false && child.signal === null && Number.isInteger(exit) && exit > 0 && exit <= 255;
    if (error?.[cleanupUnconfirmed] || releaseFailed || (native && child.uncertain)) {
      return outcome(codes.unconfirmed, settled ? exit : 1);
    }
    if (phase === 'certbot' && settled && exit === 1) return outcome(codes.refused, exit);
    return outcome(codes[phase], settled ? exit : 1);
  }
}
module.exports.failureCodes = failureCodes;
module.exports.runCommand = runCommand;

if (require.main === module) {
  function report(result) {
    if (!result) return;
    process.stderr.write(result.line + '\n');
    process.exitCode = result.exitCode;
  }

  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-runtime') {
    try { loadRuntime('controller'); } catch { report(outcome(codes.input)); }
  } else if (args.length) {
    report(outcome(codes.input));
  } else {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      raw += chunk;
      if (Buffer.byteLength(raw) > 65536) process.stdin.destroy(Error('Bounded fixture input required.'));
    });
    process.stdin.on('error', () => report(outcome(codes.input)));
    process.stdin.on('end', () => { void runCommand(raw, {runtimeLayout: 'controller'}).then(report); });
  }
}
