import { nativeProcess, type ProcessRunner } from '../../common/runtime/process';
import { networkAddress } from './address';
import { firewallDigest, type FirewallEvent } from './state';
import { firewallObject } from './policy';

const maxJournalRows = 3000;
export interface JournalRead {
  events: FirewallEvent[];
  cursor?: string;
}

/** Logs are sampled at kernel rate limits. Kernel counters remain authoritative for packets. */
export class FirewallJournal {
  constructor(readonly process: ProcessRunner = nativeProcess) {}

  read(cursor: string | undefined, since: number): JournalRead {
    const run = (selection: string[]) =>
      this.process.run(
        'journalctl',
        [
          '-k',
          '--no-pager',
          '--output=json',
          '--grep=sb-firewall (ban|block) ',
          '--lines=' + maxJournalRows,
          ...selection,
        ],
        { timeout: 10000, maxBuffer: 8 * 1024 ** 2 },
      ).stdout;
    const from = ['--since=@' + Math.floor(since / 1000)];
    let raw: string;
    try {
      raw = run(cursor ? ['--after-cursor=' + cursor] : from);
    } catch {
      raw = run(from);
    }

    const events: FirewallEvent[] = [];
    let latest = cursor;
    for (const line of raw
      .split('\n')
      .filter((row) => row.startsWith('{'))
      .slice(-maxJournalRows)) {
      const entry = firewallObject(JSON.parse(line));
      const { __CURSOR: key, MESSAGE: message, __REALTIME_TIMESTAMP: timestamp } = entry;

      if (
        typeof key !== 'string' ||
        !/^[a-z0-9;=\-]{1,240}$/i.test(key) ||
        typeof message !== 'string' ||
        typeof timestamp !== 'string' ||
        !/^\d{12,18}$/.test(timestamp)
      ) {
        continue;
      }

      latest = key;
      const match =
        /sb-firewall (ban|block) .+?\bSRC=([0-9a-fA-F:.]+).*?\bPROTO=(?:TCP|UDP)\b.*?\bDPT=(\d{1,5})\b/.exec(
          message,
        );

      if (!match) {
        continue;
      }

      try {
        const address = networkAddress(match[2], false).address;
        const port = Number(match[3]);

        if (port < 1 || port > 65535) {
          continue;
        }

        events.push({
          id: firewallDigest(key),
          at: new Date(Number(timestamp) / 1000).toISOString(),
          kind: match[1] === 'ban' ? 'automatic-ban' : 'blocked',
          address,
          port,
          source: 'nftables',
        });
      } catch {
        // Malformed or unrelated kernel log records are outside the audit feed.
      }
    }
    return { events, cursor: latest };
  }
}
