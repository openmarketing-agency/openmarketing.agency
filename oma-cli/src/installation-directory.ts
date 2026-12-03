import { chmodSync, lstatSync, mkdirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';

const managedProject = '/opt/oma';
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const trusted = (entry?: Stats) => !!entry?.isDirectory() && entry.uid === 0 && !(entry.mode & 0o022);
const canonical = (dir: string) => isAbsolute(dir) && normalize(dir) === dir && dir !== '/' && !/[\p{Cc}%]/u.test(dir);

function unsafeDirectory(dir: string, missing: 'reject' | 'allow' | 'create'): string | undefined {
  const ancestors = [dir];
  for (let path = dir; path !== '/'; ) ancestors.push(path = dirname(path));
  for (const path of ancestors.reverse()) {
    let entry = stat(path);
    if (!entry && missing === 'allow') return;
    if (!entry && missing === 'create') {
      try {
        mkdirSync(path, { mode: 0o755 });
        chmodSync(path, 0o755); // Ensure the Agent can traverse new directories even under umask 077.
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      entry = stat(path);
    }
    if (!trusted(entry)) return path;
  }
}

function unsafePath(path: string): never {
  throw new Error(`Unsafe OMA directory: ${path}. The installation and its parents must be real root-owned directories, not group- or other-writable.`);
}

export function validateInstallationDirectory(dir: string, create = false): void {
  if (!canonical(dir)) {
    throw new Error('Select a canonical native OMA installation directory.');
  }
  const unsafe = unsafeDirectory(dir, create ? 'create' : 'reject');
  if (unsafe) unsafePath(unsafe);
}

/** Recognize old or deliberately staged installations only under trusted paths. */
export function stackProjectDirectory(cwd = realpathSync(process.cwd()), managed = managedProject): string {
  if (canonical(cwd) && !unsafeDirectory(cwd, 'reject') && trusted(stat(join(cwd, '.oma')))) return cwd;
  if (!canonical(managed)) throw new Error('Select a canonical managed OMA installation directory.');
  const unsafe = unsafeDirectory(managed, 'allow');
  if (unsafe) unsafePath(unsafe);
  const state = join(managed, '.oma');
  const entry = stat(state);
  if (entry && !trusted(entry)) unsafePath(state);
  return managed;
}

/** Native supervisor sockets are relative to fit the Unix socket path limit. */
export async function inInstallationDirectory<T>(dir: string, work: () => T | Promise<T>): Promise<T> {
  const cwd = process.cwd();
  if (cwd === dir) return work();
  process.chdir(dir);
  try { return await work(); }
  finally { process.chdir(cwd); }
}
