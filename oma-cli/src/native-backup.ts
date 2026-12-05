import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { run } from './docker';
import { operatorConfigName } from './operator-config';

const state = ['agent', 'console', 'keys', 'connector-private', 'app-inventory-private', 'app-provision-private', 'camofox.key', 'oma-native-stack.json', 'native-install.json', 'compose.native.yaml', operatorConfigName] as const;
const directories = new Set(['agent', 'console', 'keys', 'connector-private', 'app-inventory-private', 'app-provision-private']);
const regular = (path: string, directory: boolean) => {
  try {
    const info = lstatSync(path);
    if (directory ? !info.isDirectory() : !info.isFile()) throw new Error(`Unsafe managed path: ${path}`);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};
const copy = (source: string, dest: string) => run('/bin/cp', [process.platform === 'linux' ? '--reflink=auto' : '-a', ...(process.platform === 'linux' ? ['-a'] : []), '--', source, dest], true);

/**
 * Regenerable caches left out of snapshots. The uv package cache alone can be
 * gigabytes; the Agent refills it from the release payload or the network. Brand
 * assets, creatives and runtime environments elsewhere under the Agent stay included.
 */
const snapshotExclusions: Record<string, string[][]> = { agent: [['cache', 'uv']] };

const parkedName = (name: string, path: string[]) => `.parked-${[name, ...path].join('-')}`;

/**
 * Move excluded caches into the private backups directory for the length of the copy,
 * so each state entry can be copied with one `cp -a` that keeps ownership, timestamps,
 * extended attributes and hard links. A rename within one filesystem is instant; if it
 * can't be done (another filesystem), the cache is simply included in the snapshot.
 */
function parkExcluded(home: string, root: string) {
  const parked: { from: string; to: string }[] = [];
  for (const [name, paths] of Object.entries(snapshotExclusions)) {
    for (const path of paths) {
      const from = join(home, name, ...path), to = join(root, parkedName(name, path));
      if (!regular(from, true) || lstatSync(to, { throwIfNoEntry: false })) continue;
      try { renameSync(from, to); parked.push({ from, to }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error; }
    }
  }
  return parked;
}

/** Put caches back, including any left parked by an interrupted earlier snapshot. */
function unparkExcluded(home: string, root: string) {
  for (const [name, paths] of Object.entries(snapshotExclusions)) {
    for (const path of paths) {
      const from = join(home, name, ...path), to = join(root, parkedName(name, path));
      if (!regular(to, true)) continue;
      if (!lstatSync(from, { throwIfNoEntry: false }) && regular(dirname(from), true)) renameSync(to, from);
      else removeTree(to);
    }
  }
}

/** Remove a tree even when it holds read-only directories, as package caches can. */
function removeTree(path: string) {
  try { rmSync(path, { recursive: true, force: true }); }
  catch (error) {
    if (!['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    run('/bin/chmod', ['-R', 'u+rwx', '--', path], true);
    rmSync(path, { recursive: true, force: true });
  }
}

/** Caller holds the installation lock with all selected writers stopped. */
export function snapshotNativeState(home: string, prior: string) {
  if (!/^(?:fresh|\d+\.\d+\.\d+)$/.test(prior) || !regular(home, true)) throw new Error('Invalid OMA snapshot source.');
  const present = state.filter(name => regular(join(home, name), directories.has(name)));
  const root = join(home, 'backups');
  if (!regular(root, true)) mkdirSync(root, { mode: 0o700 });
  const mode = lstatSync(root);
  if ((mode.mode & 0o077) !== 0 || mode.uid !== process.getuid?.()) throw new Error('OMA backups must be in a private directory owned by the installer.');
  unparkExcluded(home, root);
  const staged = mkdtempSync(join(root, `.staging-${prior}-`));
  try {
    parkExcluded(home, root);
    try { for (const name of present) copy(join(home, name), join(staged, name)); }
    finally { unparkExcluded(home, root); }
    const snapshot = join(root, basename(staged).replace('.staging-', 'pre-'));
    renameSync(staged, snapshot);
    return snapshot;
  } finally { removeTree(staged); }
}

/** Copy from, never mutate, the saved snapshot. Keep candidate files parked for diagnosis. */
export function restoreNativeState(home: string, snapshot: string) {
  const root = join(home, 'backups');
  if (dirname(snapshot) !== root || !/^pre-/.test(basename(snapshot)) || !regular(root, true) || !regular(snapshot, true)) {
    throw new Error('Invalid OMA rollback snapshot.');
  }
  const candidate = mkdtempSync(join(root, 'failed-'));
  const restored = mkdtempSync(join(root, '.restore-'));
  try {
    for (const name of state) {
      const source = join(snapshot, name);
      if (regular(source, directories.has(name))) copy(source, join(restored, name));
    }
    for (const name of state) {
      const path = join(home, name);
      if (regular(path, directories.has(name))) renameSync(path, join(candidate, name));
      const replacement = join(restored, name);
      if (regular(replacement, directories.has(name))) renameSync(replacement, path);
    }
    // Move excluded caches back from the parked candidate instead of refilling them.
    for (const [name, paths] of Object.entries(snapshotExclusions)) {
      for (const path of paths) {
        const cache = join(candidate, name, ...path), target = join(home, name, ...path);
        if (!regular(cache, true) || lstatSync(target, { throwIfNoEntry: false }) || !regular(dirname(target), true)) continue;
        renameSync(cache, target);
      }
    }
  } finally { removeTree(restored); }
}

/**
 * Keep the newest upgrade snapshots and failed candidates; delete older ones and
 * staging leftovers from interrupted operations. Caller holds the installation lock.
 */
export function pruneNativeSnapshots(home: string, keep = { snapshots: 2, failed: 1 }) {
  const root = join(home, 'backups');
  if (!regular(root, true)) return [];
  const entries = readdirSync(root).map(name => ({ name, info: lstatSync(join(root, name)) }))
    .filter(entry => entry.info.isDirectory());
  const newest = (prefix: string) => entries.filter(entry => entry.name.startsWith(prefix))
    .sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || b.name.localeCompare(a.name));
  const stale = [...newest('pre-').slice(keep.snapshots), ...newest('failed-').slice(keep.failed),
    ...entries.filter(entry => /^\.(?:staging|restore)-/.test(entry.name))];
  for (const entry of stale) removeTree(join(root, entry.name));
  return stale.map(entry => entry.name);
}
