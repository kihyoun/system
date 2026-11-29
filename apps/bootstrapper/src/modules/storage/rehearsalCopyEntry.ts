import path from 'node:path';
import { restore } from './copy';
import { requireValue } from './types';

export function rehearsalCopy(args: string[]): void {
  const [seed, directory, gitlab, generation, manifestSha256] = args;
  requireValue(
    args.length === 5 &&
      path.isAbsolute(seed) &&
      path.isAbsolute(directory) &&
      /^system-restore-check-[a-f0-9]{32}$/.test(gitlab) &&
      /^[a-f0-9]{64}$/.test(manifestSha256),
    'invalid-restore-rehearsal',
  );
  restore(
    {
      seed,
      gitlab,
      srv: path.join(directory, 'srv'),
      ssl: path.join(directory, 'ssl'),
      certbot: path.join(directory, 'letsencrypt'),
    },
    undefined,
    { generation, manifestSha256 },
    undefined,
    true,
  );
}

if (require.main === module) {
  try {
    rehearsalCopy(process.argv.slice(2));
  } catch {
    process.stderr.write(
      'Selected physical Seed restore failed. Inspect the private rehearsal directory.\n',
    );
    process.exitCode = 1;
  }
}
