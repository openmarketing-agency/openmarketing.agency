import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stackProjectDirectory, validateInstallationDirectory } from '../src/installation-directory';

function fixture(use: (dir: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-directory-')));
  try { use(dir); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('an untrusted working directory cannot redirect the managed installation through its .oma', () => fixture(dir => {
  mkdirSync(join(dir, 'fake'));
  symlinkSync(join(dir, 'fake'), join(dir, '.oma'));
  expect(stackProjectDirectory(dir, '/usr/share/oma-test-managed')).toBe('/usr/share/oma-test-managed');
}));

test('managed directory creation rejects unsafe ancestors without creating state', () => fixture(dir => {
  const install = join(dir, 'oma');
  expect(() => validateInstallationDirectory(install, true)).toThrow(/root-owned.*not.*writable/);
  expect(existsSync(install)).toBe(false);
}));
