import type { ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

export function signalOwnedGroup(child: ChildProcess, signal: NodeJS.Signals | 0) {
  if (!child.pid) return false;
  try { return process.kill(-child.pid, signal); }
  catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM' && signal === 0 && process.platform === 'darwin') {
      return child.exitCode === null && child.signalCode === null;
    }
    throw error;
  }
}

function linuxGroupRunning(group: number) {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const [state, , pgid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ', 3);
      if (Number(pgid) === group && state !== 'Z' && state !== 'X') return true;
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return true;
    }
  }
  return false;
}

/** kill(0) also sees zombies; an exited descendant cannot do any more work. */
export async function waitForOwnedGroup(child: ChildProcess) {
  while (signalOwnedGroup(child, 0)) {
    if (process.platform === 'linux' && child.pid && (child.exitCode !== null || child.signalCode !== null)) {
      if (!linuxGroupRunning(child.pid)) return;
    }
    await Bun.sleep(100);
  }
}
