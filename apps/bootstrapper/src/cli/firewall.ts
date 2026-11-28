import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { NestFactory } from '@nestjs/core';
import { installedHost } from './installation';
import { firewallRequire } from '../modules/firewall/address';
import { isFirewallOperation, serveFirewallControl } from '../modules/firewall/control';
import { FirewallModule } from '../modules/firewall/firewall.module';
import { FirewallService } from '../modules/firewall/firewall.service';
import { parsePolicy } from '../modules/firewall/policy';
import { firewallOperator } from '../modules/firewall/operatorOrigin';
import { FirewallLegacyMigration } from '../modules/firewall/legacyMigration';
import { FirewallProvisioning } from '../modules/firewall/provision';
import { firewallDigest } from '../modules/firewall/state';
import { HostInstallService } from '../modules/host/install';
import { HostModule } from '../modules/host/host.module';

function inputFile(filename: string): unknown {
  firewallRequire(path.isAbsolute(filename), 'absolute-firewall-input-required');
  const status = fs.lstatSync(filename);
  firewallRequire(
    status.isFile() && !status.isSymbolicLink() && status.size <= 256 * 1024,
    'unsafe-firewall-input',
  );
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

const output = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');

async function hostState(checkout: string, persistence: string): Promise<string> {
  const context = await NestFactory.createApplicationContext(HostModule.register(), {
    logger: false,
    abortOnError: false,
  });
  try {
    const host = context.get(HostInstallService);
    const { root } = host.storage(persistence, checkout);
    const state = path.join(root, 'configuration');
    firewallRequire(fs.realpathSync(state) === state, 'unsafe-firewall-state-directory');
    return state;
  } finally {
    await context.close();
  }
}

export async function firewallMain(args: readonly string[]): Promise<void> {
  const [operation, ...options] = args;

  if (!operation || operation === '--help') {
    process.stdout.write(
      'system-bootstrapper firewall status|stats|show|set|verify|apply|reset|banned|ban|unban|whitelist|allow|edit|remove|logs|install|migration-plan|migrate\n' +
        'Use --file /absolute/input.json with set or verify. Ban/unban take an address. Allow/edit/remove use --network, --description or --id. Logs accept --address, --port, --kind, --from, --to and --follow.\n' +
        'Use system-bootstrapper firewall migrate --file /absolute/migration-plan.json with a reviewed plan from system-bootstrapper firewall migration-plan.\n',
    );
    return;
  }

  const { values, positionals } = parseArgs({
    args: options,
    strict: true,
    allowPositionals: true,
    options: {
      checkout: { type: 'string' },
      state: { type: 'string' },
      'persistence-env': { type: 'string' },
      file: { type: 'string' },
      network: { type: 'string' },
      description: { type: 'string' },
      id: { type: 'string' },
      address: { type: 'string' },
      port: { type: 'string' },
      kind: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      follow: { type: 'boolean' },
    },
  });
  const internal = ['host-provision', 'host-refresh', 'host-serve'].includes(operation);
  firewallRequire(
    internal ||
      isFirewallOperation(operation) ||
      ['install', 'migration-plan', 'migrate'].includes(operation),
    'invalid-firewall-operation',
  );

  if (operation === 'verify' && values.file) {
    const policy = parsePolicy(inputFile(values.file));
    output({ valid: true, policy, sha256: firewallDigest(policy) });
    return;
  }

  firewallRequire(process.geteuid?.() === 0, 'firewall-host-root-required');
  firewallRequire(internal === Boolean(values.state), 'invalid-firewall-host-state-option');
  let checkout = values.checkout;
  let persistence = values['persistence-env'];

  if (!internal && !checkout) {
    const selection = await installedHost(false);
    firewallRequire(
      !persistence || persistence === selection.persistenceEnv,
      'firewall-persistence-selector-mismatch',
    );
    checkout = selection.checkout;
    persistence = selection.persistenceEnv;
  }

  const state =
    values.state ??
    (await hostState(checkout!, persistence ?? '/etc/system-bootstrapper/persistence.env'));
  firewallRequire(
    path.isAbsolute(state) && fs.realpathSync(state) === state,
    'unsafe-firewall-state-directory',
  );
  const context = await NestFactory.createApplicationContext(FirewallModule.register(state), {
    logger: false,
    abortOnError: false,
  });
  const service = context.get(FirewallService);
  const provision = new FirewallProvisioning();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    if (operation === 'migration-plan') {
      output(new FirewallLegacyMigration().plan());
    } else if (operation === 'migrate') {
      firewallRequire(
        checkout && path.isAbsolute(checkout) && values.file,
        'firewall-reviewed-migration-input-required',
      );
      const migration = new FirewallLegacyMigration();
      const origin = firewallOperator();
      let status: unknown;
      const reviewed = migration.apply(inputFile(values.file), service, origin, () => {
        status = provision.install(checkout, service, origin);
      });
      output({ migration: reviewed, status });
    } else if (operation === 'install' || operation === 'host-provision') {
      firewallRequire(checkout && path.isAbsolute(checkout), 'absolute-firewall-checkout-required');
      output(provision.install(checkout, service, firewallOperator()));
    } else if (operation === 'host-refresh') {
      firewallRequire(checkout && path.isAbsolute(checkout), 'absolute-firewall-checkout-required');
      provision.prepareJails(checkout, service);
      output(service.refresh());
    } else if (operation === 'host-serve') {
      const server = serveFirewallControl(service);
      const close = () => server.close();
      abort.signal.addEventListener('abort', close, { once: true });
      try {
        await once(server, 'close');
      } finally {
        abort.signal.removeEventListener('abort', close);
      }
    } else if (isFirewallOperation(operation)) {
      const origin = firewallOperator();
      let input: unknown;

      if (operation === 'set') {
        firewallRequire(values.file, 'firewall-policy-input-required');
        input = inputFile(values.file);
      } else if (operation === 'ban' || operation === 'unban') {
        firewallRequire(positionals.length === 1, 'firewall-address-required');
        input = { address: positionals[0] };
      } else if (['allow', 'edit', 'remove'].includes(operation)) {
        input = { id: values.id, network: values.network, description: values.description };
      } else if (operation === 'logs') {
        input = {
          address: values.address,
          port: values.port === undefined ? undefined : Number(values.port),
          kind: values.kind,
          from: values.from,
          to: values.to,
        };
      }

      if (operation === 'logs' && values.follow) {
        const emitted = new Set<string>();
        while (!abort.signal.aborted) {
          const events = service.execute('logs', input, origin) as { id: string }[];
          for (const event of events) {
            if (!emitted.has(event.id)) {
              process.stdout.write(JSON.stringify(event) + '\n');
            }
          }
          emitted.clear();
          for (const event of events) {
            emitted.add(event.id);
          }
          await delay(1000, undefined, { signal: abort.signal }).catch(() => undefined);
        }
      } else {
        output(service.execute(operation, input, origin));
      }
    }
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    await context.close();
  }
}
