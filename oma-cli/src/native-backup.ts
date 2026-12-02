import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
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

/** Caller holds the installation lock with all selected writers stopped. */
export function snapshotNativeState(home: string, prior: string) {
  if (!/^(?:fresh|\d+\.\d+\.\d+)$/.test(prior) || !regular(home, true)) throw new Error('Invalid OMA snapshot source.');
  const present = state.filter(name => regular(join(home, name), directories.has(name)));
  const root = join(home, 'backups');
  if (!regular(root, true)) mkdirSync(root, { mode: 0o700 });
  const mode = lstatSync(root);
  if ((mode.mode & 0o077) !== 0 || mode.uid !== process.getuid?.()) throw new Error('OMA backups must be in a private directory owned by the installer.');
  const staged = mkdtempSync(join(root, `.staging-${prior}-`));
  try {
    for (const name of present) copy(join(home, name), join(staged, name));
    const snapshot = join(root, basename(staged).replace('.staging-', 'pre-'));
    renameSync(staged, snapshot);
    return snapshot;
  } finally { rmSync(staged, { recursive: true, force: true }); }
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
  } finally { rmSync(restored, { recursive: true, force: true }); }
}
