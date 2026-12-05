import { expect, test } from 'bun:test';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../src/docker';
import { pruneNativeSnapshots, restoreNativeState, snapshotNativeState } from '../src/native-backup';

function fixture(use: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), 'oma-native-backup-'));
  try { use(home); }
  finally { run("/bin/chmod", ["-R", "u+rwx", "--", home], true); rmSync(home, { recursive: true, force: true }); }
}

test('restores stopped writers, keys and exact manifest without rewriting snapshot or catalog', () => fixture(home => {
  for (const dir of ['agent', 'console', 'keys', 'catalog-apps', 'connector-private', 'app-inventory-private']) mkdirSync(join(home, dir));
  const put = (path: string, value: string) => writeFileSync(join(home, path), value);
  const old = { 'agent/.env': 'synthetic service key', 'console/oma.sqlite': 'old database', 'console/oma.sqlite-wal': 'committed WAL', 'console/.integration-key': 'old encryption key', 'keys/gateway.key': 'old export', 'keys/app-manager.key': 'old console fixture', 'connector-private/wordpress.json': 'old connector fixture', 'app-inventory-private/inventory.key': 'old inventory fixture', 'camofox.key': 'old sidecar key', 'oma-native-stack.json': 'old version' };
  for (const [path, value] of Object.entries(old)) put(path, value);
  mkdirSync(join(home, 'app-provision-private'), { mode: 0o700 });
  put('app-provision-private/provision.key', 'old provision fixture');
  put('catalog-apps/version', 'keep catalog online');
  const snapshot = snapshotNativeState(home, '1.0.0');
  expect(statSync(snapshot).mode & 0o777).toBe(0o700);
  expect(existsSync(join(snapshot, 'catalog-apps/version'))).toBe(false);
  for (const path of Object.keys(old)) put(path, 'candidate overwrite');
  put('catalog-apps/version', 'catalog changed outside the stack');
  put('app-provision-private/provision.key', 'candidate provision fixture');
  restoreNativeState(home, snapshot);
  for (const [path, value] of Object.entries(old)) {
    expect(readFileSync(join(home, path), 'utf8')).toBe(value);
    expect(readFileSync(join(snapshot, path), 'utf8')).toBe(value);
  }
  expect(readFileSync(join(home, 'catalog-apps/version'), 'utf8')).toBe('catalog changed outside the stack');
  expect(readFileSync(join(home, 'app-provision-private/provision.key'), 'utf8')).toBe('old provision fixture');
  expect(statSync(join(home, 'app-provision-private')).mode & 0o777).toBe(0o700);
}));

test('fresh rollback parks candidate files without creating a previous manifest', () => fixture(home => {
  const snapshot = snapshotNativeState(home, 'fresh');
  mkdirSync(join(home, 'agent'));
  writeFileSync(join(home, 'agent/.env'), 'candidate fixture');
  restoreNativeState(home, snapshot);
  expect(existsSync(join(home, 'agent'))).toBe(false);
  expect(existsSync(join(home, 'oma-native-stack.json'))).toBe(false);
}));

test('reject a symlinked managed copy or backup root', () => fixture(home => {
  symlinkSync('.', join(home, 'agent'));
  expect(() => snapshotNativeState(home, 'fresh')).toThrow(/agent/);
  rmSync(join(home, 'agent'));
  symlinkSync('.', join(home, 'backups'));
  expect(() => snapshotNativeState(home, 'fresh')).toThrow(/backups/);
}));

test('snapshots skip the uv package cache but keep other Agent data, and rollback reuses the candidate cache', () => fixture(home => {
  mkdirSync(join(home, 'agent/cache/uv/archive'), { recursive: true });
  mkdirSync(join(home, 'agent/cache/oma-brand'), { recursive: true });
  writeFileSync(join(home, 'agent/cache/uv/archive/wheel'), 'large package cache');
  writeFileSync(join(home, 'agent/cache/oma-brand/logo.svg'), 'brand asset');
  writeFileSync(join(home, 'agent/.env'), 'old agent');
  const snapshot = snapshotNativeState(home, '1.0.0');
  expect(existsSync(join(snapshot, 'agent/cache/uv'))).toBe(false);
  expect(readFileSync(join(snapshot, 'agent/cache/oma-brand/logo.svg'), 'utf8')).toBe('brand asset');
  expect(statSync(join(snapshot, 'agent')).mode & 0o777).toBe(statSync(join(home, 'agent')).mode & 0o777);
  writeFileSync(join(home, 'agent/.env'), 'candidate agent');
  restoreNativeState(home, snapshot);
  expect(readFileSync(join(home, 'agent/.env'), 'utf8')).toBe('old agent');
  expect(readFileSync(join(home, 'agent/cache/uv/archive/wheel'), 'utf8')).toBe('large package cache');
}));

test('pruning keeps the newest snapshots and failed candidate and removes interrupted staging', () => fixture(home => {
  const root = join(home, 'backups');
  mkdirSync(root, { mode: 0o700 });
  const names = ['pre-1.0.0-a', 'pre-1.1.0-b', 'pre-1.2.0-c', 'failed-x', 'failed-y', '.staging-1.3.0-z', '.restore-q'];
  names.forEach(name => mkdirSync(join(root, name)));
  mkdirSync(join(root, 'pre-1.0.0-a/agent/ro'), { recursive: true });
  writeFileSync(join(root, 'pre-1.0.0-a/agent/ro/file'), 'x');
  chmodSync(join(root, 'pre-1.0.0-a/agent/ro'), 0o555);
  names.forEach((name, i) => utimesSync(join(root, name), 1_000 + i, 1_000 + i));
  writeFileSync(join(root, 'notes.txt'), 'operator file');
  expect(pruneNativeSnapshots(home).sort()).toEqual(['.restore-q', '.staging-1.3.0-z', 'failed-x', 'pre-1.0.0-a']);
  expect(readdirSync(root).sort()).toEqual(['failed-y', 'notes.txt', 'pre-1.1.0-b', 'pre-1.2.0-c']);
  expect(pruneNativeSnapshots(join(home, 'missing'))).toEqual([]);
}));

test('snapshots keep hard links, timestamps and modes inside the Agent home while leaving out the uv cache', () => fixture(home => {
  mkdirSync(join(home, 'agent/a'), { recursive: true }); mkdirSync(join(home, 'agent/b')); mkdirSync(join(home, 'agent/cache/uv'), { recursive: true });
  writeFileSync(join(home, 'agent/a/model.bin'), 'shared bytes'); linkSync(join(home, 'agent/a/model.bin'), join(home, 'agent/b/model.bin'));
  writeFileSync(join(home, 'agent/cache/uv/wheel'), 'cache');
  chmodSync(join(home, 'agent/b'), 0o750);
  utimesSync(join(home, 'agent/cache'), 1_000_000, 1_000_000); utimesSync(join(home, 'agent/a'), 2_000_000, 2_000_000);
  const snapshot = snapshotNativeState(home, '1.0.0');
  const a = statSync(join(snapshot, 'agent/a/model.bin')), b = statSync(join(snapshot, 'agent/b/model.bin'));
  expect(a.ino).toBe(b.ino);
  expect(statSync(join(snapshot, 'agent/a')).mtimeMs).toBe(2_000_000_000);
  expect(statSync(join(snapshot, 'agent/b')).mode & 0o777).toBe(0o750);
  expect(existsSync(join(snapshot, 'agent/cache'))).toBe(true);
  expect(existsSync(join(snapshot, 'agent/cache/uv'))).toBe(false);
  expect(readFileSync(join(home, 'agent/cache/uv/wheel'), 'utf8')).toBe('cache');
  expect(readdirSync(join(home, 'backups')).filter(n => n.startsWith('.'))).toEqual([]);
}));

test('a cache left parked by an interrupted snapshot goes back before the next one', () => fixture(home => {
  mkdirSync(join(home, 'agent/cache'), { recursive: true });
  mkdirSync(join(home, 'backups/.parked-agent-cache-uv'), { recursive: true, mode: 0o700 });
  chmodSync(join(home, 'backups'), 0o700);
  writeFileSync(join(home, 'backups/.parked-agent-cache-uv/wheel'), 'stranded cache');
  const snapshot = snapshotNativeState(home, '1.0.0');
  expect(readFileSync(join(home, 'agent/cache/uv/wheel'), 'utf8')).toBe('stranded cache');
  expect(existsSync(join(snapshot, 'agent/cache/uv'))).toBe(false);
  expect(existsSync(join(home, 'backups/.parked-agent-cache-uv'))).toBe(false);
}));
