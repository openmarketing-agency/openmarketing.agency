import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { stackProjectDirectory, validateInstallationDirectory, validateStackProjectDirectory } from '../src/installation-directory';

function fixture(use: (dir: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-directory-')));
  try { use(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('an untrusted working directory cannot redirect the managed installation through its .oma', () => fixture(dir => {
  mkdirSync(join(dir, 'fake'));
  symlinkSync(join(dir, 'fake'), join(dir, '.oma'));
  // An unused direct child of / needs no privileged setup or runner-specific parent.
  const managed = join('/', basename(dir));
  expect(existsSync(managed)).toBe(false);
  expect(stackProjectDirectory(dir, managed, 0)).toBe(managed);
}));

test.skipIf(process.geteuid?.() === 0)('caller-owned stack stays in the current directory and rejects shared or symlinked state', () => fixture(dir => {
  expect(stackProjectDirectory(dir, '/opt/oma')).toBe(dir);
  validateStackProjectDirectory(dir);
  const state = join(dir, '.oma');
  symlinkSync(dir, state);
  expect(() => validateStackProjectDirectory(dir)).toThrow('private .oma');
  rmSync(state);
  mkdirSync(state, { mode: 0o700 });
  writeFileSync(join(state, 'native-install.json'), '{}');
  validateStackProjectDirectory(dir);
  expect(() => stackProjectDirectory(dir, '/opt/oma', 0)).toThrow('without sudo');
  chmodSync(state, 0o750);
  expect(() => validateStackProjectDirectory(dir)).toThrow('0700');
  chmodSync(dir, 0o770);
  expect(() => validateStackProjectDirectory(dir)).toThrow('not writable');
}));

test('managed directory creation rejects unsafe ancestors without creating state', () => fixture(dir => {
  const install = join(dir, 'oma');
  expect(() => validateInstallationDirectory(install, true)).toThrow(/root-owned.*not.*writable/);
  expect(existsSync(install)).toBe(false);
}));
