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

export function validateStackProjectDirectory(dir: string, uid = process.geteuid!()): void {
  if (uid === 0) return validateInstallationDirectory(dir);
  if (!canonical(dir) || realpathSync(dir) !== dir) throw new Error('Select a canonical OMA project directory.');
  for (let path = dir; ; path = dirname(path)) {
    const entry = stat(path);
    // Permit shared sticky ancestors such as /tmp, but never a shared project.
    const shared = entry ? (entry.mode & 0o022) !== 0 && (path === dir || !(entry.mode & 0o1000)) : true;
    if (!entry?.isDirectory() || shared || (path === dir ? entry.uid !== uid : ![0, uid].includes(entry.uid))) {
      throw new Error(`Unsafe OMA project directory: ${path}. Use a directory owned by your account and not writable by group or others.`);
    }
    if (path === '/') break;
  }
  const state = stat(join(dir, '.oma'));
  if (state && (!state.isDirectory() || state.uid !== uid || (state.mode & 0o7777) !== 0o700)) {
    throw new Error(`Expected a private .oma directory owned by your account at ${dir} (0700). Use its owning account or a separate directory.`);
  }
}

/** Recognize old or deliberately staged installations only under trusted paths. */
export function stackProjectDirectory(cwd = realpathSync(process.cwd()), managed = managedProject, uid = process.geteuid!()): string {
  if (uid !== 0) return cwd;
  if (canonical(cwd)) {
    const state = join(cwd, '.oma');
    const entry = stat(state);
    if (entry?.isDirectory() && entry.uid !== 0 && stat(join(state, 'native-install.json'))) {
      throw new Error('This OMA installation belongs to a regular user. Run stack commands as that user without sudo.');
    }
    if (!unsafeDirectory(cwd, 'reject') && trusted(entry)) return cwd;
  }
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
