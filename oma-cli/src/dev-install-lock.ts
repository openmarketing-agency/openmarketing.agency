import { dlopen, FFIType } from 'bun:ffi';
import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const marker = 'OMA dev-install lock\n';
const lockPath = (oma: string) => join(oma, '.operation');
let flock: ((fd: number, flags: number) => number) | undefined;

function tryLock(fd: number) {
  flock ??= dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols.flock;
  const lockExclusive = 2, lockNonblocking = 4;
  return flock(fd, lockExclusive | lockNonblocking) === 0;
}

function matches(path: string, fd: number) {
  const current = lstatSync(path, { throwIfNoEntry: false }), locked = fstatSync(fd);
  return current?.dev === locked.dev && current.ino === locked.ino;
}

export function recoverDevInstallLock(oma: string): boolean {
  const path = lockPath(oma), entry = lstatSync(path, { throwIfNoEntry: false });
  // Older commands use a directory here. Only reclaim a lock published by dev-install.
  if (!entry?.isFile() || entry.uid !== process.geteuid?.() || (entry.mode & 0o7777) !== 0o600 || entry.size !== marker.length) return false;
  let fd: number;
  try { fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (['ENOENT', 'EISDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
  try {
    const opened = fstatSync(fd);
    if (opened.dev !== entry.dev || opened.ino !== entry.ino || !tryLock(fd) || readFileSync(fd, 'utf8') !== marker || !matches(path, fd)) return false;
    unlinkSync(path);
    return true;
  } finally { closeSync(fd); }
}

export async function withDevInstallLock<T>(oma: string, work: (fd: number) => Promise<T>) {
  const path = lockPath(oma), temporary = join(oma, `.dev-install-lock-${randomUUID()}`);
  const fd = openSync(temporary, 'wx+', 0o600);
  try {
    try {
      writeFileSync(fd, marker);
      if (!tryLock(fd)) throw new Error('Could not acquire the OMA dev-install file lock.');
      // Publish the already-locked inode without replacing another operation's file or directory.
      for (;;) {
        try { linkSync(temporary, path); break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          if (!recoverDevInstallLock(oma)) throw new Error('Another OMA stack operation is in progress.');
        }
      }
    } finally { unlinkSync(temporary); }
    try { return await work(fd); }
    finally {
      if (!matches(path, fd)) throw new Error('OMA stack operation lost its .operation lock.');
      unlinkSync(path);
    }
  } finally { closeSync(fd); }
}
