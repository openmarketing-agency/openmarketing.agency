import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;

function fixture(use: (fixture: { oma: string; target: string; data: string; setup: (result?: string) => { exitCode: number; stderr: Buffer } }) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oma-dev-install-')));
  try {
    const oma = join(root, '.oma'), target = join(oma, 'agent-runtime/releases/dev');
    for (const dir of [oma, join(oma, 'agent'), join(oma, 'console'), join(oma, 'agent-runtime'), join(oma, 'agent-runtime/releases'), target]) {
      mkdirSync(dir, { mode: 0o700 });
    }
    writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
    const data = join(oma, 'agent', 'keep');
    writeFileSync(data, 'existing agent data');
    writeFileSync(join(oma, 'console', 'keep'), 'existing console data');
    writeFileSync(join(target, 'old-only'), 'previous runtime');
    mkdirSync(join(root, 'oma-agent/scripts/bundles'), { recursive: true });
    writeFileSync(join(root, 'oma-agent/scripts/bundles/native.py'), '');
    mkdirSync(join(root, 'oma'));
    writeFileSync(join(root, 'oma/pyproject.toml'), '');
    writeFileSync(join(root, 'oma/versions.yaml'), `components:\n  camofox:\n    image: ghcr.io/jo-inc/camofox-browser@sha256:${'a'.repeat(64)}\n`);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'uv'), `#!/bin/sh
set -eu
[ "$BUILD_RESULT" != build-fails ] || exit 41
while [ "$1" != --out ]; do shift; done
out=$2
/bin/mkdir -p "$out/bin" "$out/tools" "$out/site" "$out/repo"
printf '%s' "$BUILD_RESULT" > "$out/new-only"
printf '%s' '{"runtime":{"storePython":"tools/python","sitePackages":"site","repoDir":"repo","commands":{"hermes":"bin/hermes"}}}' > "$out/manifest.json"
/bin/cat > "$out/tools/python" <<'BOOTSTRAP'
#!/bin/sh
for arg; do
  if [ "$arg" = --read-native-credentials ]; then
    printf '%s' '{"gateway":"fixture-gateway","workspace":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'
  fi
done
BOOTSTRAP
if [ "$BUILD_RESULT" = setup-fails ]; then printf '#!/bin/sh\nexit 42\n'; else printf '#!/bin/sh\nexit 0\n'; fi > "$out/bin/hermes"
/bin/chmod 755 "$out/tools/python" "$out/bin/hermes"
`, { mode: 0o755 });
    const setup = (result = 'built') => Bun.spawnSync([process.execPath, cli, 'dev-setup'], {
      cwd: root, env: { ...process.env, PATH: bin, BUILD_RESULT: result },
    });
    use({ oma, target, data, setup });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test.skipIf(process.getuid?.() === 0)('dev setup replaces the prepared runtime on every call without deleting workspace data', () => fixture(({ oma, target, data, setup }) => {
  const first = setup();
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  expect(existsSync(join(target, 'old-only'))).toBe(false);
  expect(readFileSync(join(target, 'new-only'), 'utf8')).toBe('built');
  const second = setup('rebuilt');
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(readFileSync(join(target, 'new-only'), 'utf8')).toBe('rebuilt');
  expect(readFileSync(data, 'utf8')).toBe('existing agent data');
  expect(readFileSync(join(oma, 'console', 'keep'), 'utf8')).toBe('existing console data');
}));

test.skipIf(process.getuid?.() === 0)('failed rebuild or candidate setup preserves the previous dev runtime', () => fixture(({ target, setup }) => {
  for (const [result, message] of [['build-fails', 'uv exited with 41'], ['setup-fails', 'Could not seed']]) {
    const attempt = setup(result);
    expect(attempt.exitCode).not.toBe(0);
    expect(attempt.stderr.toString()).toContain(message);
    expect(readFileSync(join(target, 'old-only'), 'utf8')).toBe('previous runtime');
    expect(existsSync(join(target, 'new-only'))).toBe(false);
  }
}));

test.skipIf(process.getuid?.() === 0)('dev setup refuses to replace a runtime owned by a session or an operation', () => fixture(({ oma, target, setup }) => {
  for (const lock of ['.dev-session', '.operation']) {
    const path = join(oma, lock);
    mkdirSync(path, { mode: 0o700 });
    try {
      const attempt = setup();
      expect(attempt.exitCode).not.toBe(0);
      expect(attempt.stderr.toString()).toMatch(/already owns this checkout|stack operation is in progress/);
      expect(existsSync(join(target, 'old-only'))).toBe(true);
    } finally { rmSync(path, { recursive: true }); }
  }
}));
