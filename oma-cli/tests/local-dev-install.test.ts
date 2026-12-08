import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkoutAgentDirectory, checkoutArtifacts } from '../src/checkout-runtime';
import { stackOperationRunning, withStackOperation } from '../src/stack-operation';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;

async function fixture(use: (fixture: {
  oma: string; target: string; data: string;
  setup: (result?: string, host?: Record<string, string>) => { exitCode: number; stderr: Buffer };
  startBuild: (result?: string) => Bun.Subprocess<'ignore', 'ignore', 'pipe'>;
}) => void | Promise<void>) {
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
if [ "$BUILD_RESULT" = interrupted ]; then
  printf '%s %s\n' "$PPID" "$$" > ../.oma/build-running
  exec /bin/sleep 8
fi
while [ "$1" != --out ]; do shift; done
out=$2
/bin/mkdir -p "$out/bin" "$out/tools" "$out/site" "$out/repo"
/usr/bin/env | /usr/bin/grep -E '^(_*HERMES_|PYTHONHOME=|PYTHONPATH=|VIRTUAL_ENV=)' | /usr/bin/sed 's/=.*//' | /usr/bin/sort > "$out/build-env" || :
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
case "$BUILD_RESULT" in
  setup-fails) printf '#!/bin/sh\nexit 42\n' ;;
  setup-interrupted) /bin/cat <<'SEED'
#!/bin/sh
printf '%s %s\n' "$PPID" "$$" > ../setup-running
exec /bin/sleep 8
SEED
    ;;
  *) printf '#!/bin/sh\nexit 0\n' ;;
esac > "$out/bin/hermes"
/bin/chmod 755 "$out/tools/python" "$out/bin/hermes"
`, { mode: 0o755 });
    const args = [process.execPath, cli, 'dev-setup'];
    const options = (result: string, host: Record<string, string> = {}) => ({ cwd: root, env: { ...process.env, ...host, PATH: bin, BUILD_RESULT: result } });
    const setup = (result = 'built', host?: Record<string, string>) => Bun.spawnSync(args, options(result, host));
    const startBuild = (result = 'interrupted') => Bun.spawn(args, { ...options(result), detached: true, stdout: 'ignore', stderr: 'pipe' });
    await use({ oma, target, data, setup, startBuild });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const activeRuntime = (oma: string) => checkoutAgentDirectory(oma, checkoutArtifacts(oma).release);

test.skipIf(process.getuid?.() === 0)('dev setup replaces the prepared runtime on every call without deleting workspace data', () => fixture(({ oma, target, data, setup }) => {
  const first = setup();
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  expect(existsSync(join(target, 'old-only'))).toBe(false);
  const previous = activeRuntime(oma);
  expect(readFileSync(join(previous, 'new-only'), 'utf8')).toBe('built');
  const second = setup('rebuilt');
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(existsSync(previous)).toBe(false);
  expect(readFileSync(join(activeRuntime(oma), 'new-only'), 'utf8')).toBe('rebuilt');
  expect(readFileSync(data, 'utf8')).toBe('existing agent data');
  expect(readFileSync(join(oma, 'console', 'keep'), 'utf8')).toBe('existing console data');
}));

test.skipIf(process.getuid?.() === 0)('dev setup builds without the caller\'s Hermes session or activated interpreter', () => fixture(({ oma, setup }) => {
  const host = {
    HERMES_HOME: '/host/.hermes', HERMES_RUNTIME_DIR: '/host/.hermes/tools', HERMES_SESSION_ID: 'session',
    HERMES_GATEWAY_PROFILE_PIN: 'default', __HERMES_ACTIVATED: '/host/state', PYTHONPATH: '/host/repo', VIRTUAL_ENV: '/host/venv',
  };
  const attempt = setup('built', host);
  expect(attempt.exitCode, attempt.stderr.toString()).toBe(0);
  expect(readFileSync(join(activeRuntime(oma), 'build-env'), 'utf8')).toBe('HERMES_HOME\nHERMES_RUNTIME_DIR\n');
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

test.skipIf(process.getuid?.() === 0)('interrupting dev setup releases the stack lock and lets the next build run', () => fixture(async ({ oma, target, setup, startBuild }) => {
  const build = startBuild();
  const stderr = new Response(build.stderr).text();
  try {
    const running = join(oma, 'build-running');
    for (let i = 0; i < 150 && !existsSync(running); i++) await Bun.sleep(20);
    expect(existsSync(running)).toBe(true);
    const concurrent = setup();
    expect(concurrent.stderr.toString()).toContain('Another OMA stack operation is in progress');

    process.kill(-build.pid, 'SIGINT');
    const code = await build.exited;
    expect(code, await stderr).toBe(130);
    expect(existsSync(join(oma, '.operation'))).toBe(false);
    expect(readdirSync(join(oma, 'agent-runtime/releases'))).toEqual(['dev']);
    expect(readFileSync(join(target, 'old-only'), 'utf8')).toBe('previous runtime');

    const retry = setup('retried');
    expect(retry.exitCode, retry.stderr.toString()).toBe(0);
    expect(readFileSync(join(activeRuntime(oma), 'new-only'), 'utf8')).toBe('retried');
  } finally {
    if (build.exitCode === null && build.signalCode === null) build.kill('SIGTERM');
    await build.exited;
  }
}), 12_000);

test.skipIf(process.getuid?.() === 0)('a killed installer leaves the lock held until its build process exits', () => fixture(async ({ oma, target, setup, startBuild }) => {
  const build = startBuild();
  let writer: number | undefined;
  try {
    const running = join(oma, 'build-running');
    for (let i = 0; i < 150 && !existsSync(running); i++) await Bun.sleep(20);
    const [runnerPid, writerPid] = readFileSync(running, 'utf8').trim().split(' ').map(Number);
    expect(runnerPid).toBeGreaterThan(1);
    expect(writerPid).toBeGreaterThan(1);
    writer = writerPid;
    process.kill(runnerPid, 'SIGKILL');
    await build.exited;
    expect(setup().stderr.toString()).toContain('Another OMA stack operation is in progress');
    expect(readFileSync(join(target, 'old-only'), 'utf8')).toBe('previous runtime');

    process.kill(writer, 'SIGKILL');
    writer = undefined;
    for (let i = 0; i < 100 && stackOperationRunning(oma); i++) await Bun.sleep(20);
    await withStackOperation(oma, () => expect(existsSync(join(oma, '.operation'))).toBe(true));
    const retry = setup('retried');
    expect(retry.exitCode, retry.stderr.toString()).toBe(0);
    expect(existsSync(join(oma, '.operation'))).toBe(false);
    expect(readFileSync(join(activeRuntime(oma), 'new-only'), 'utf8')).toBe('retried');
  } finally {
    if (writer) process.kill(writer, 'SIGKILL');
    if (build.exitCode === null && build.signalCode === null) build.kill('SIGTERM');
    await build.exited;
  }
}), 12_000);

test.skipIf(process.getuid?.() === 0)('forced exit during workspace setup keeps the previous runtime active', () => fixture(async ({ oma, setup, startBuild }) => {
  expect(setup().exitCode).toBe(0);
  const previous = activeRuntime(oma);
  const install = startBuild('setup-interrupted');
  let writer: number | undefined;
  try {
    const running = join(oma, 'setup-running');
    for (let i = 0; i < 150 && !existsSync(running); i++) await Bun.sleep(20);
    const [runnerPid, writerPid] = readFileSync(running, 'utf8').trim().split(' ').map(Number);
    expect(runnerPid).toBeGreaterThan(1);
    expect(writerPid).toBeGreaterThan(1);
    writer = writerPid;
    process.kill(runnerPid, 'SIGKILL');
    await install.exited;
    expect(setup().stderr.toString()).toContain('Another OMA stack operation is in progress');
    process.kill(writer, 'SIGKILL');
    writer = undefined;

    for (let i = 0; i < 100 && stackOperationRunning(oma); i++) await Bun.sleep(20);
    await withStackOperation(oma, () => expect(activeRuntime(oma)).toBe(previous));
    expect(readFileSync(join(previous, 'new-only'), 'utf8')).toBe('built');
    const retry = setup('retried');
    expect(retry.exitCode, retry.stderr.toString()).toBe(0);
    expect(readFileSync(join(activeRuntime(oma), 'new-only'), 'utf8')).toBe('retried');
  } finally {
    if (writer) process.kill(writer, 'SIGKILL');
    if (install.exitCode === null && install.signalCode === null) install.kill('SIGTERM');
    await install.exited;
  }
}), 12_000);

test.skipIf(process.getuid?.() === 0)('cancelling workspace setup releases the lock without publishing the candidate', () => fixture(async ({ oma, setup, startBuild }) => {
  expect(setup().exitCode).toBe(0);
  const previous = activeRuntime(oma);
  const install = startBuild('setup-interrupted');
  try {
    const running = join(oma, 'setup-running');
    for (let i = 0; i < 150 && !existsSync(running); i++) await Bun.sleep(20);
    expect(existsSync(running)).toBe(true);
    process.kill(-install.pid, 'SIGINT');
    const code = await install.exited;
    expect(code, await new Response(install.stderr).text()).toBe(130);
    expect(existsSync(join(oma, '.operation'))).toBe(false);
    expect(activeRuntime(oma)).toBe(previous);
  } finally {
    if (install.exitCode === null && install.signalCode === null) install.kill('SIGTERM');
    await install.exited;
  }
}), 12_000);
