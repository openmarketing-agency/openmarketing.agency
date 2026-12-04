import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { AppBridgeError } from './host-app-manager';
import { recoverDevInstallLock } from './dev-install-lock';
import { recoverDirectoryLock, tryDirectoryLock } from './directory-lock';

export function tryStackOperation(oma: string) {
  recoverDevInstallLock(oma);
  return tryDirectoryLock(join(oma, '.operation'));
}

export function stackOperationRunning(oma: string) {
  const path = join(oma, '.operation');
  return existsSync(path) && !recoverDevInstallLock(oma, false) && !recoverDirectoryLock(path, false) && existsSync(path);
}

export function stackOperationIdentity(oma: string) {
  const entry = lstatSync(join(oma, '.operation'), { throwIfNoEntry: false });
  if (!entry?.isDirectory() || entry.uid !== process.geteuid?.() || (entry.mode & 0o7777) !== 0o700) {
    throw new Error('OMA stack operation lost its .operation lock.');
  }
  return `${entry.dev}:${entry.ino}`;
}

export function assertStackOperation(oma: string, owner: string) {
  if (stackOperationIdentity(oma) !== owner) throw new Error('OMA stack operation lost its .operation lock.');
}

/** Stack and artifact work use the same per-installation inode-bound mutex. */
export async function withStackOperation<T>(oma: string, work: () => T | Promise<T>, bridge = false, wait = false): Promise<T> {
  while (true) {
    const lock = tryStackOperation(oma);
    if (lock) {
      try { return await lock.run(work); }
      finally { lock.release(); }
    }
    if (bridge) throw new AppBridgeError('busy');
    if (!wait) throw new Error('Another OMA stack operation is in progress.');
    await Bun.sleep(100);
  }
}
