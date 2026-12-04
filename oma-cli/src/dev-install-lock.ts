import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { recoverDirectoryLock } from './directory-lock';
import { matchesDescriptor, tryFileLock } from './file-lock';

const marker = 'OMA dev-install lock\n';
const lockPath = (oma: string) => join(oma, '.operation');
export function recoverDevInstallLock(oma: string, remove = true): boolean {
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
    if (opened.dev !== entry.dev || opened.ino !== entry.ino || !tryFileLock(fd) || readFileSync(fd, 'utf8') !== marker || !matchesDescriptor(path, fd)) return false;
    if (remove) unlinkSync(path);
    return true;
  } finally { closeSync(fd); }
}

export async function withDevInstallLock<T>(oma: string, work: (fd: number) => Promise<T>) {
  const path = lockPath(oma), temporary = join(oma, `.dev-install-lock-${randomUUID()}`);
  const fd = openSync(temporary, 'wx+', 0o600);
  try {
    try {
      writeFileSync(fd, marker);
      if (!tryFileLock(fd)) throw new Error('Could not acquire the OMA dev-install file lock.');
      // Publish the already-locked inode without replacing another operation's file or directory.
      for (;;) {
        try { linkSync(temporary, path); break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          if (!recoverDevInstallLock(oma) && !recoverDirectoryLock(path)) throw new Error('Another OMA stack operation is in progress.');
        }
      }
    } finally { unlinkSync(temporary); }
    try { return await work(fd); }
    finally {
      if (!matchesDescriptor(path, fd)) throw new Error('OMA stack operation lost its .operation lock.');
      unlinkSync(path);
    }
  } finally { closeSync(fd); }
}
