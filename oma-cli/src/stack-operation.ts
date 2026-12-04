import { existsSync, lstatSync, mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { AppBridgeError } from './host-app-manager';
import { recoverDevInstallLock } from './dev-install-lock';

export function mkdirStackOperation(oma: string) {
  for (;;) {
    try { mkdirSync(join(oma, '.operation'), { mode: 0o700 }); return; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !recoverDevInstallLock(oma)) throw error;
    }
  }
}

export function stackOperationRunning(oma: string) {
  const path = join(oma, '.operation');
  recoverDevInstallLock(oma);
  return existsSync(path);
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
  const lock = join(oma, '.operation');
  while (true) {
    try { mkdirStackOperation(oma); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (bridge) throw new AppBridgeError('busy');
      if (!wait) throw new Error('Another OMA stack operation is in progress.');
      await Bun.sleep(100);
    }
  }
  const owner = stackOperationIdentity(oma);
  try { return await work(); }
  finally {
    assertStackOperation(oma, owner);
    rmdirSync(lock);
  }
}
