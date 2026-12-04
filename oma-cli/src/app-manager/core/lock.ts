import { closeSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fs, path, json } from './fs';
import { OmaError } from './errors';
import { directoryLockGuard, tryDirectoryLock } from '../../directory-lock';
import { openPrivateLock, tryFileLock } from '../../file-lock';
export type LockOwner = { pid: number; opId: string; command: string; started_at: string };

export function decodeLockOwner(value: unknown): LockOwner | undefined {
  if (!value || typeof value !== 'object') return;
  const { pid, opId, command, started_at, kernel_owner_pid } = value as LockOwner & { kernel_owner_pid?: number };
  const owner = kernel_owner_pid ?? pid;
  if (!Number.isSafeInteger(owner) || owner <= 0 || typeof opId !== 'string' || typeof command !== 'string' || typeof started_at !== 'string') return;
  return { pid: owner, opId, command, started_at };
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code !== 'ESRCH';
  }
}

function readOwner(directory: string): LockOwner | undefined {
  try { return decodeLockOwner(JSON.parse(readFileSync(path.join(directory, 'owner.json'), 'utf8'))); }
  catch { return undefined; }
}

function recoverLegacyLock(file: string, stale: (owner: LockOwner) => void) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isDirectory() || lstatSync(directoryLockGuard(file), { throwIfNoEntry: false })) return false;
  const fd = openPrivateLock(path.join(path.dirname(file), '.legacy-lock-recovery'), true);
  try {
    if (!tryFileLock(fd)) return;
    const before = lstatSync(file, { throwIfNoEntry: false });
    if (!before?.isDirectory() || before.uid !== process.geteuid?.() || (before.mode & 0o7777) !== 0o700 ||
        lstatSync(directoryLockGuard(file), { throwIfNoEntry: false })) return;
    // Older versions could exit between creating the directory and writing its owner.
    const owner = readOwner(file);
    if (owner ? alive(owner.pid) : Date.now() - before.mtimeMs <= 5000) return;
    const current = lstatSync(file, { throwIfNoEntry: false });
    if (current?.dev !== before.dev || current.ino !== before.ino || current.mtimeMs !== before.mtimeMs) return;
    const retired = `${file}.stale-${randomUUID()}`;
    renameSync(file, retired);
    try { if (owner) stale(owner); }
    finally { rmSync(retired, { recursive: true, force: true }); }
    return true;
  } finally { closeSync(fd); }
}
export async function acquireLock(
  home: string,
  owner: LockOwner,
  timeout: number,
  stale: (owner: LockOwner) => void = () => {},
) {
  const file = path.join(home, 'state', 'lock');
  const started = Date.now();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  for (;;) {
    const lock = tryDirectoryLock(file, directory => {
      // During a rolling upgrade, older workers interpret this as a live owner and leave recovery to the kernel-aware CLI.
      const record = { ...owner, pid: 1, kernel_owner_pid: owner.pid };
      writeFileSync(path.join(directory, 'owner.json'), `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
    }, directory => {
      const previous = readOwner(directory);
      if (previous && !alive(previous.pid)) stale(previous);
    });
    if (lock) {
      const release = async () => { lock.release(); };
      return Object.assign(release, { run: lock.run });
    }
    if (recoverLegacyLock(file, stale)) continue;
    const held = decodeLockOwner(await json<unknown>(path.join(file, 'owner.json')).catch(() => null)) ?? null;
    if (Date.now() - started >= timeout)
      throw new OmaError(
        'LOCK_HELD',
        'Another operation holds the mutation lock',
        4,
        'Inspect omactl history or increase --lock-timeout',
        { owner: held },
      );
    await Bun.sleep(Math.min(100, Math.max(1, timeout - (Date.now() - started))));
  }
}
