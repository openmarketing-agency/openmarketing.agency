import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { restoreNativeState, snapshotNativeState } from '../src/native-backup';

function fixture(use: (home: string) => void) {
  const home = mkdtempSync(join(tmpdir(), 'oma-native-backup-'));
  try { use(home); }
  finally { rmSync(home, { recursive: true, force: true }); }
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
