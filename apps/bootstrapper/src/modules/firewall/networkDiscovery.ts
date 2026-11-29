import fs from 'node:fs';
import path from 'node:path';
import { environmentAssignments } from '../../common/runtime/environmentAssignments';
import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { firewallRequire, networkAddress } from './address';
import { firewallObject } from './policy';
import { networkIdentity, type NetworkIdentity } from './rules';

const recognizedInternal = ['bridge', 'veth', 'dummy', 'tun', 'tap', 'wireguard', 'vxlan'];
const hostSettings = ['WIZARD_HOST', 'GITLAB_HOST', 'SYNC_HOST', 'GITLAB_REGISTRY_HOST'] as const;
const dnsName =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const resolverLifetimeMs = 60 * 60 * 1000;

export interface ResolvedAddress {
  host: string;
  addresses: string[];
  observedAt: string;
}

export interface NetworkDiscovery {
  network: NetworkIdentity;
  resolved: ResolvedAddress[];
}

function hostname(value: string | undefined): string | undefined {
  const raw = value?.trim().replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();
  return raw && raw.length <= 253 && dnsName.test(raw) ? raw : undefined;
}

export class FirewallNetworkDiscovery {
  constructor(readonly process: ProcessRunner = nativeProcess) {}

  discover(
    state: string,
    previous: readonly ResolvedAddress[],
    now = Date.now(),
  ): NetworkDiscovery {
    const run = (command: string, args: string[], timeout = 5000) =>
      this.process.run(command, args, { timeout, maxBuffer: 2 * 1024 ** 2 }).stdout;
    const table = (args: string[]) => {
      const input: unknown = JSON.parse(run('ip', args));
      firewallRequire(
        Array.isArray(input) && input.length <= 512,
        'invalid-firewall-network-inspection',
      );
      return input.map((entry) => firewallObject(entry));
    };
    const routes = ['-4', '-6'].flatMap((family) =>
      table(['-j', family, 'route', 'show', 'default']),
    );
    const uplinks = new Set(
      routes
        .map((route) => route.dev)
        .filter((device): device is string => typeof device === 'string' && device !== 'lo'),
    );
    const local = new Set<string>();
    for (const link of table(['-j', '-d', 'address', 'show'])) {
      const name = link.ifname;

      if (typeof name !== 'string' || name === 'lo' || !Array.isArray(link.addr_info)) {
        continue;
      }

      const kind = link.linkinfo ? firewallObject(link.linkinfo).info_kind : undefined;
      const global = link.addr_info
        .map((value) => firewallObject(value))
        .filter(
          (row) => row.scope === 'global' && row.tentative !== true && row.dadfailed !== true,
        );

      if (global.length && !recognizedInternal.includes(String(kind))) {
        uplinks.add(name);
      }

      if (uplinks.has(name)) {
        for (const row of global) {
          local.add(networkAddress(row.local, false).address);
        }
      }
    }

    const main = path.join(state, '.docker.env');
    const stat = fs.lstatSync(main, { throwIfNoEntry: false });
    firewallRequire(
      !stat || (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 5_000_000),
      'unsafe-firewall-hostname-source',
    );
    const values = stat ? environmentAssignments(fs.readFileSync(main, 'utf8')) : {};
    const hosts = [
      ...new Set(
        hostSettings
          .map((key) => hostname(values[key]))
          .filter((name): name is string => Boolean(name)),
      ),
    ].sort();
    const resolved: ResolvedAddress[] = [];
    for (const host of hosts) {
      const addresses = new Set<string>();
      for (const family of ['ahostsv4', 'ahostsv6']) {
        try {
          for (const line of run('getent', [family, host], 2000).split('\n').filter(Boolean)) {
            addresses.add(networkAddress(line.trim().split(/\s+/, 1)[0], false).address);
          }
        } catch {
          // Install can continue using locally assigned addresses and recent resolutions.
        }
      }

      if (addresses.size) {
        resolved.push({
          host,
          addresses: [...addresses].sort(),
          observedAt: new Date(now).toISOString(),
        });
        continue;
      }

      const cached = previous.find(
        (row) => row.host === host && now - Date.parse(row.observedAt) < resolverLifetimeMs,
      );

      if (cached) {
        resolved.push(cached);
      }
    }
    return {
      network: networkIdentity({
        interfaces: [...uplinks],
        self: [...local, ...resolved.flatMap((row) => row.addresses)],
      }),
      resolved,
    };
  }
}
