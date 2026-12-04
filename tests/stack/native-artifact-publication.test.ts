import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const publisher = new URL('../../oma/publish-native-agent.py', import.meta.url).pathname;

test('an interrupted Agent publication leaves no old checksum next to a new archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'oma-publish-agent-'));
  const archive = 'oma-agent-v1.2.3-linux-amd64.tar.gz';
  const checksum = `${archive}.sha256`;
  try {
    const destination = join(root, 'release'), stage = join(root, 'stage');
    mkdirSync(destination);
    mkdirSync(stage);
    writeFileSync(join(destination, archive), 'old archive');
    writeFileSync(join(destination, checksum), 'old checksum');
    writeFileSync(join(stage, archive), 'first replacement');
    writeFileSync(join(stage, checksum), 'first replacement checksum');
    const interrupt = `
import os, runpy, sys
from pathlib import Path
script, stage, destination, archive = sys.argv[1:]
publish = runpy.run_path(script)['publish']
replace = os.replace
def interrupted(source, target):
    if target.name.endswith('.sha256'):
        os._exit(91)
    replace(source, target)
os.replace = interrupted
publish(Path(stage), Path(destination), archive)
`;
    const stopped = Bun.spawnSync(['python3', '-I', '-c', interrupt, publisher, stage, destination, archive]);
    expect(stopped.exitCode, stopped.stderr.toString()).toBe(91);
    expect(readFileSync(join(destination, archive), 'utf8')).toBe('first replacement');
    expect(existsSync(join(destination, checksum))).toBe(false);

    writeFileSync(join(stage, archive), 'retried archive');
    writeFileSync(join(stage, checksum), 'retried checksum');
    const retry = Bun.spawnSync(['python3', '-I', publisher, stage, destination, archive]);
    expect(retry.exitCode, retry.stderr.toString()).toBe(0);
    expect(readFileSync(join(destination, archive), 'utf8')).toBe('retried archive');
    expect(readFileSync(join(destination, checksum), 'utf8')).toBe('retried checksum');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
