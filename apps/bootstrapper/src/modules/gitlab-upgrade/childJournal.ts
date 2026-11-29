import fs from 'node:fs';
import path from 'node:path';
import { processIdentity } from '../../common/runtime/processGroup';
export { activeGroup } from '../../common/runtime/processGroup';
export interface ProcessIdentity {
  state: string;
  group: number;
  start: string;
}
export const uptime = (): number => Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
export function stat(pid: number): ProcessIdentity | null {
  const identity = processIdentity(pid);
  return identity ? { state: identity.state, group: identity.group, start: identity.start } : null;
}
export function record(filename: string, value: unknown): void {
  const temporary = filename + '.' + process.pid + '.tmp';
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filename);
    fd = fs.openSync(path.dirname(filename), 'r');
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }

    if (fs.existsSync(temporary)) {
      fs.unlinkSync(temporary);
    }
  }
}
