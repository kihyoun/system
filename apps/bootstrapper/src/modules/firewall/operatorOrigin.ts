import fs from 'node:fs';
import type { FirewallOrigin } from './firewall.service';

/** sudo may remove the session address. Detect a known SSH ancestor without using process output as policy. */
export function firewallOperator(
  env: NodeJS.ProcessEnv = process.env,
  current = process.pid,
  read = (pid: number) => fs.readFileSync('/proc/' + pid + '/stat', 'utf8'),
): FirewallOrigin {
  if (env.SSH_CONNECTION) {
    return { sshConnection: env.SSH_CONNECTION };
  }

  let pid = current;
  for (let depth = 0; pid > 1 && depth < 24; depth++) {
    try {
      const stat = read(pid);
      const end = stat.lastIndexOf(') ');
      const command = stat.slice(stat.indexOf('(') + 1, end);

      if (command === 'sshd' || command === 'sshd-session') {
        return { sshSessionUnverified: true };
      }

      const next = Number(stat.slice(end + 2).split(' ')[1]);

      if (!Number.isSafeInteger(next) || next === pid) {
        break;
      }

      pid = next;
    } catch {
      break;
    }
  }
  return {};
}
