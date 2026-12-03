import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCli, upgradeCli } from '../../src/self-update';
import { version } from '../../package.json';

try {
  const [mode, releases] = process.argv.slice(2);
  if (mode === 'install') await installCli();
  else if (mode === 'upgrade' && releases) {
    // Exercise the real staged update with a local copy of the release files.
    await upgradeCli(version, (_url, dest, name) => copyFileSync(join(releases, name), dest));
  } else throw new Error('Unknown self-update test mode.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
