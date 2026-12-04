import { dlopen, FFIType, ptr, read } from 'bun:ffi';
import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs';
import { constants as osConstants } from 'node:os';

const darwin = process.platform === 'darwin';
const library = () => darwin ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
export type HeldFileLock = { fd: number; released: boolean };
const currentLocks = new AsyncLocalStorage<readonly HeldFileLock[]>();

export function runWithLock<T>(lock: HeldFileLock, work: () => T): T {
  return currentLocks.run([...(currentLocks.getStore() ?? []), lock], work);
}

export const operationLockDescriptors = () => (currentLocks.getStore() ?? []).filter(lock => !lock.released).map(lock => lock.fd);

export async function withStartupLocks<T>(count: number, work: (ready: () => void) => Promise<T>) {
  const locks = Array.from({ length: count }, (_, index) => {
    const fd = index + 3;
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.uid !== process.geteuid?.() || (entry.mode & 0o7777) !== 0o600) {
      throw new Error('Invalid inherited OMA startup lock.');
    }
    return { fd, released: false };
  });
  const release = () => {
    for (const lock of locks) {
      if (lock.released) continue;
      lock.released = true;
      closeSync(lock.fd);
    }
  };
  try { return await currentLocks.run(locks, () => work(release)); }
  finally { release(); }
}

const loadErrno = () => {
  const name = darwin ? '__error' : '__errno_location';
  const { symbols } = dlopen(library(), { [name]: { args: [], returns: FFIType.ptr } });
  return () => read.i32(symbols[name]()!);
};
let errno: (() => number) | undefined;
let flock: ((fd: number, flags: number) => number) | undefined;

export function tryFileLock(fd: number) {
  errno ??= loadErrno();
  flock ??= dlopen(library(), { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock;
  const lockExclusive = 2, lockNonblocking = 4;
  for (;;) {
    if (flock(fd, lockExclusive | lockNonblocking) === 0) return true;
    const error = errno();
    if (error === osConstants.errno.EAGAIN || error === osConstants.errno.EWOULDBLOCK) return false;
    if (error !== osConstants.errno.EINTR) throw new Error(`Could not acquire the OMA file lock (errno ${error}).`);
  }
}

const noReplace = () => {
  if (darwin) {
    const { renamex_np } = dlopen(library(), { renamex_np: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols;
    const renameExcl = 4;
    return (source: Uint8Array, target: Uint8Array) => renamex_np(ptr(source), ptr(target), renameExcl);
  }
  const { renameat2 } = dlopen(library(), { renameat2: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 } }).symbols;
  const atCurrentDirectory = -100, renameNoReplace = 1;
  return (source: Uint8Array, target: Uint8Array) => renameat2(atCurrentDirectory, ptr(source), atCurrentDirectory, ptr(target), renameNoReplace);
};
let renameExclusive: ReturnType<typeof noReplace> | undefined;

export function publishDirectory(source: string, target: string) {
  errno ??= loadErrno();
  renameExclusive ??= noReplace();
  if (renameExclusive(Buffer.from(`${source}\0`), Buffer.from(`${target}\0`)) === 0) return true;
  const error = errno();
  if (error === osConstants.errno.EEXIST || error === osConstants.errno.ENOTEMPTY) return false;
  throw new Error(`Could not publish OMA lock ${target} (errno ${error}).`);
}

export function matchesDescriptor(path: string, fd: number) {
  const entry = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  const held = fstatSync(fd, { bigint: true });
  return entry?.dev === held.dev && entry.ino === held.ino;
}

export function openPrivateLock(path: string, create = false) {
  const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | (create ? constants.O_CREAT : 0);
  const fd = openSync(path, flags, 0o600);
  try {
    const entry = fstatSync(fd);
    if (entry.isFile() && entry.uid === process.geteuid?.() && (entry.mode & 0o7777) === 0o600 && entry.nlink === 1) return fd;
    throw new Error(`Unsafe OMA lock file: ${path}`);
  } catch (error) { closeSync(fd); throw error; }
}
