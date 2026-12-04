import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { matchesDescriptor, openPrivateLock, publishDirectory, runWithLock, tryFileLock } from './file-lock';

const guardName = '.kernel-lock';
export const directoryLockGuard = (path: string) => join(path, guardName);

const ownedDirectory = (path: string) => {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  return entry?.isDirectory() && entry.uid === process.geteuid?.() && (entry.mode & 0o7777) === 0o700;
};

export function recoverDirectoryLock(path: string, remove = true, onRetire?: (directory: string) => void) {
  if (!ownedDirectory(path)) return false;
  const guard = directoryLockGuard(path);
  let fd: number;
  try { fd = openPrivateLock(guard); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
  try {
    if (!tryFileLock(fd) || !matchesDescriptor(guard, fd)) return false;
    if (remove) {
      // Take the complete marker out of service atomically, even if the reclaimer dies during cleanup.
      const retired = join(dirname(path), `.${basename(path)}-retired-${randomUUID()}`);
      renameSync(path, retired);
      try { onRetire?.(retired); }
      finally { rmSync(retired, { recursive: true, force: true }); }
    }
    return true;
  } finally { closeSync(fd); }
}

export function tryDirectoryLock(path: string, initialize?: (directory: string) => void, onRetire?: (directory: string) => void) {
  if (lstatSync(path, { throwIfNoEntry: false }) && !recoverDirectoryLock(path, true, onRetire)) return;
  const stage = mkdtempSync(join(dirname(path), `.${basename(path)}-pending-`));
  let published = false;
  let fd: number | undefined;
  try {
    fd = openPrivateLock(directoryLockGuard(stage), true);
    if (!tryFileLock(fd)) throw new Error(`Could not initialize OMA lock ${path}.`);
    initialize?.(stage);
    // The directory becomes visible only after its locked file and metadata are complete.
    published = publishDirectory(stage, path);
    if (!published) return;
    const ownedFd = fd;
    const ownership = { fd: ownedFd, released: false };
    return {
      run: <T>(work: () => T) => runWithLock(ownership, work),
      release() {
        if (ownership.released) return;
        ownership.released = true;
        try {
          if (!matchesDescriptor(directoryLockGuard(path), ownedFd)) {
            throw new Error(`OMA stack operation lost its ${basename(path)} lock.`);
          }
        } finally { closeSync(ownedFd); }
        // A subprocess may still own the kernel lock. Let a later caller reap it once the subprocess exits.
        recoverDirectoryLock(path);
      },
    };
  } finally {
    if (!published) {
      if (fd !== undefined) closeSync(fd);
      rmSync(stage, { recursive: true, force: true });
    }
  }
}
