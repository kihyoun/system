import fs from 'node:fs';

export interface ProcessIdentity {
  state: string;
  group: number;
  session: number;
  start: string;
}

interface GroupMember extends ProcessIdentity {
  pid: number;
}

/** Read one Linux kernel snapshot. A process can disappear before its stat is read. */
export function processIdentity(pid: number): ProcessIdentity | undefined {
  try {
    const raw = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const fields = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    return {
      state: fields[0],
      group: Number(fields[2]),
      session: Number(fields[3]),
      start: fields[19],
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code !== 'ENOENT' && code !== 'ESRCH') {
      throw error;
    }
  }
}

function isLive(process: ProcessIdentity): boolean {
  return process.state !== 'Z' && process.state !== 'X';
}

function* groupMembers(group: number): Generator<GroupMember> {
  for (const name of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) {
      continue;
    }

    const pid = Number(name);
    const identity = processIdentity(pid);

    if (identity?.group === group) {
      yield { pid, ...identity };
    }
  }
}

export function activeGroup(group: number): boolean {
  for (const member of groupMembers(group)) {
    if (isLive(member)) {
      return true;
    }
  }

  return false;
}

export class ProcessGroupIdentityChanged extends Error {}

export class OwnedProcessGroup {
  private members?: Map<number, string>;
  private drained = false;

  constructor(
    private readonly group: number,
    private readonly start: string,
  ) {}

  private leader(): ProcessIdentity | undefined {
    const leader = processIdentity(this.group);

    if (
      leader &&
      (leader.start !== this.start || leader.group !== this.group || leader.session !== this.group)
    ) {
      throw new ProcessGroupIdentityChanged();
    }

    return leader;
  }

  private exists(): boolean {
    try {
      return process.kill(-this.group, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        return false;
      }

      throw error;
    }
  }

  active(): boolean {
    if (this.drained) {
      return false;
    }

    const leader = this.leader();

    if (leader && isLive(leader)) {
      return true;
    }

    if (!this.exists()) {
      this.drained = true;
      return false;
    }

    // The group can consist solely of zombies. Rescan if no live member was
    // found in case a member forked and exited during enumeration.
    let members = [...groupMembers(this.group)];

    if (!members.some(isLive)) {
      members = [...groupMembers(this.group)];
    }

    this.leader();

    if (members.length === 0 && this.exists()) {
      throw Error('owned-process-group-members-unavailable');
    }

    // Linux reserves the original session ID while members remain. After the
    // leader is reaped, a disjoint set of members cannot establish continuity.
    if (
      members.some(
        (member) => member.session !== this.group || BigInt(member.start) < BigInt(this.start),
      ) ||
      (members.length > 0 &&
        this.members &&
        !members.some((member) => this.members?.get(member.pid) === member.start))
    ) {
      throw new ProcessGroupIdentityChanged();
    }

    this.members = new Map(members.map((member) => [member.pid, member.start]));
    this.drained = !members.some(isLive);
    return !this.drained;
  }

  signal(signal: NodeJS.Signals): void {
    if (!this.active()) {
      return;
    }

    try {
      process.kill(-this.group, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error;
      }
    }
  }
}
