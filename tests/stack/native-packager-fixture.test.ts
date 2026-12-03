import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '../..');
const version = '90.1.0';
const repo = 'ghcr.io/openmarketing-agency/oma-console';
const ref = `${repo}:v${version}`;
const releaseRef = `oma-stack-console:v${version}`;
const id = `sha256:${'a'.repeat(64)}`;
const index = `sha256:${'b'.repeat(64)}`;
const camofox = `ghcr.io/jo-inc/camofox-browser@sha256:${'c'.repeat(64)}`;
const assetName = (arch: string, os = 'linux') => `oma-agent-v${version}-${os}-${arch}.tar.gz`;
const bundleName = `oma-v${version}-linux-arm64.tar.gz`;
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

function fixture(use: (f: ReturnType<typeof setup>) => void, dockerArch = 'arm64') {
  const dir = mkdtempSync(join(tmpdir(), 'oma-native-packager-'));
  try { use(setup(dir, dockerArch)); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function command(args: string[], options: { env?: typeof process.env } = {}) {
  return Bun.spawnSync(args, { cwd: root, ...options });
}

function stdout(result: ReturnType<typeof command>) {
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout;
}

function setup(dir: string, dockerArch: string) {
  const bin = join(dir, 'bin'), agents = join(dir, 'agents'), out = join(dir, 'out');
  const payload = join(dir, 'payload'), calls = join(dir, 'calls');
  for (const path of [bin, agents, payload, out]) mkdirSync(path);
  writeFileSync(calls, '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, AGENTS: agents,
    OMA_R2_PUBLIC_URL: 'https://r2.example.test/downloads' };
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
printf 'docker %s\n' "$*" >> "$CALLS"
case "$*" in
  'version --format {{.Server.Os}}/{{.Server.Arch}}') printf '%s\n' linux/arm64 ;;
  'image inspect --platform linux/arm64 --format {{.Id}} {{.Os}}/{{.Architecture}} '${repo}*|'image inspect --format {{.Id}} {{.Os}}/{{.Architecture}} '${repo}*) printf '%s\n' '${id} linux/arm64' ;;
  'image inspect --platform linux/${dockerArch} --format {{.Id}} {{.Os}}/{{.Architecture}} ${releaseRef}') printf '%s\n' '${id} linux/${dockerArch}' ;;
  'image inspect --format {{.Id}} {{.Os}}/{{.Architecture}} ghcr.io/openmarketing-agency/oma-agent:v${version}') printf '%s\n' '${id} linux/arm64' ;;
  'buildx imagetools inspect ${ref} --format {{json .Manifest}}'|'buildx imagetools inspect ghcr.io/openmarketing-agency/oma-agent:v${version} --format {{json .Manifest}}')
    printf '%s\n' '{"digest":"${index}","manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}' ;;
  'pull --platform linux/arm64 ${repo}@${index}'|'tag ${repo}@${index} ${ref}') ;;
  'save --platform linux/${dockerArch} -o '*) out=$5; shift 5; printf '%s\n' "$@" > "$out" ;;
  'save -o '*) out=$3; shift 3; printf '%s\n' "$@" > "$out" ;;
  *) exit 88 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
printf 'curl %s\n' "$*" >> "$CALLS"
while [ "$#" -gt 1 ]; do
  if [ "$1" = --output ]; then output=$2; shift; fi
  shift
done
asset=\${1##*/}
[ "$1" = "https://r2.example.test/downloads/versions/${version}/$asset" ] || exit 88
cp "$AGENTS/$asset" "$output"
`, { mode: 0o755 });
  function archive(arch: 'amd64' | 'arm64', target = arch === 'amd64' ? 'linux-x64' : 'linux-arm64', os = 'linux') {
    writeFileSync(join(payload, 'manifest.json'), JSON.stringify({ target, runtime: { commands: { hermes: 'bin/hermes' } } }));
    const asset = assetName(arch, os), path = join(agents, asset);
    stdout(command(['tar', '-czf', path, '-C', payload, '.']));
    const digest = sha256(readFileSync(path));
    writeFileSync(`${path}.sha256`, `${digest}  ${asset}\n`);
    return { asset, sha256: digest };
  }
  function packageStack(mode: string, value = version, agentDir = false, platform = 'linux/arm64') {
    return command([process.execPath, 'oma/package.ts', mode, value, out, ...(agentDir ? ['--agent-dir', agents] : []),
      ...(mode === 'registry' ? [] : ['--platform', platform])], { env });
  }
  function registry(agent: Record<string, { asset: string; sha256: string }>, schema = 2) {
    const file = join(dir, 'registry.json');
    writeFileSync(file, JSON.stringify({ schema, version, images: { console: { ref: `${repo}@${index}` }, camofox }, agent }));
    return file;
  }
  return { agents, out, archive, packageStack, registry, calls: () => readFileSync(calls, 'utf8') };
}

test.each(['amd64', 'arm64'])('local native bundle uses only its Linux %s archive and Console image', (arch: 'amd64' | 'arm64') => fixture(f => {
  const platform = `linux/${arch}`, name = `oma-v${version}-linux-${arch}.tar.gz`;
  const agent = f.archive(arch);
  stdout(f.packageStack('bundle-local', version, true, platform));
  const bundle = join(f.out, name);
  expect(readdirSync(f.out).sort()).toEqual([name, `${name}.sha256`]);
  expect(readFileSync(`${bundle}.sha256`, 'utf8')).toBe(`${sha256(readFileSync(bundle))}  ${name}\n`);
  const tar = (...args: string[]) => stdout(command(['tar', ...args]));
  expect(tar('-tzf', bundle).toString().trim().split('\n')).toEqual(['oma-native-stack.json', 'images.tar', 'agent.tar.gz']);
  const manifest = JSON.parse(tar('-xOzf', bundle, 'oma-native-stack.json').toString());
  expect(manifest).toEqual({ schema: 2, version, platform, images: { console: { ref: releaseRef, id }, camofox: expect.any(String) }, agent: { [platform]: agent } });
  expect(sha256(tar('-xOzf', bundle, 'agent.tar.gz'))).toBe(agent.sha256);
  expect(tar('-xOzf', bundle, 'images.tar').toString()).toBe(`${releaseRef}\n`);
  expect(f.calls()).toContain(`docker save --platform ${platform} -o `);
  expect(f.calls()).not.toMatch(/docker (pull|tag)|curl /);
}, arch));

test('local native bundle rejects tamper and correct-checksum wrong architecture before saving images', () => fixture(f => {
  const { asset } = f.archive('arm64');
  appendFileSync(join(f.agents, asset), 'tampered');
  const tampered = f.packageStack('bundle-local', version, true);
  expect(tampered.exitCode).not.toBe(0);
  expect(tampered.stderr.toString()).toContain('SHA-256 mismatch');
  f.archive('arm64', 'linux-x64');
  const wrong = f.packageStack('bundle-local', version, true);
  expect(wrong.exitCode).not.toBe(0);
  expect(wrong.stderr.toString()).toContain('Wrong native agent architecture');
  expect(f.calls()).not.toMatch(/docker (image|save|pull|tag)|curl /);
  expect(readdirSync(f.out)).toEqual([]);
}));

test('native registry requires all verified host archives and inspects only the Linux console index', () => fixture(f => {
  const amd = f.archive('amd64');
  expect(f.packageStack('registry', version, true).exitCode).not.toBe(0);
  expect(f.calls()).toBe('');
  const arm = f.archive('arm64');
  const intelMac = f.archive('amd64', 'darwin-x64', 'darwin');
  expect(f.packageStack('registry', version, true).exitCode).not.toBe(0);
  expect(f.calls()).toBe('');
  const armMac = f.archive('arm64', 'darwin-arm64', 'darwin');
  stdout(f.packageStack('registry', version, true));
  expect(readdirSync(f.out)).toEqual(['oma-native-stack.json']);
  expect(JSON.parse(readFileSync(join(f.out, 'oma-native-stack.json'), 'utf8'))).toEqual({
    schema: 2, version, images: { console: { ref: `${repo}@${index}` }, camofox: expect.any(String) },
    agent: { 'linux/amd64': amd, 'linux/arm64': arm },
    darwinAgent: { 'darwin/amd64': intelMac, 'darwin/arm64': armMac },
  });
  expect(f.calls().trim()).toBe(`docker buildx imagetools inspect ${ref} --format {{json .Manifest}}`);
}));

test('Darwin bundle records the native host but saves a matching Linux image', () => fixture(f => {
  const armMac = f.archive('arm64', 'darwin-arm64', 'darwin');
  stdout(f.packageStack('bundle-local', version, true, 'darwin/arm64'));
  const bundle = join(f.out, `oma-v${version}-darwin-arm64.tar.gz`);
  const manifest = JSON.parse(stdout(command(['tar', '-xOzf', bundle, 'oma-native-stack.json'])).toString());
  expect(manifest.platform).toBe('darwin/arm64');
  expect(manifest.agent).toEqual({ 'darwin/arm64': armMac });
  expect(f.calls()).toContain('docker image inspect --platform linux/arm64 ');
  expect(f.calls()).toContain('docker save --platform linux/arm64 ');
  expect(f.calls()).not.toContain('--platform darwin/arm64');
}));

test.each(['amd64', 'arm64'] as const)('release bundle pair shares one Linux/%s console export across matching native hosts', (arch: 'amd64' | 'arm64') => fixture(f => {
  const agents = { [`linux/${arch}`]: f.archive(arch), [`darwin/${arch}`]: f.archive(arch, arch === 'amd64' ? 'darwin-x64' : 'darwin-arm64', 'darwin') };
  stdout(f.packageStack('bundle-pair', version, true, `linux/${arch}`));
  const tar = (...args: string[]) => stdout(command(['tar', ...args]));
  const files = [];
  for (const [platform, agent] of Object.entries(agents)) {
    const name = `oma-v${version}-${platform.replace('/', '-')}.tar.gz`;
    const bundle = join(f.out, name);
    files.push(name, `${name}.sha256`);
    expect(readFileSync(`${bundle}.sha256`, 'utf8')).toBe(`${sha256(readFileSync(bundle))}  ${name}\n`);
    expect(tar('-tzf', bundle).toString().trim().split('\n')).toEqual(['oma-native-stack.json', 'images.tar', 'agent.tar.gz']);
    expect(JSON.parse(tar('-xOzf', bundle, 'oma-native-stack.json').toString())).toEqual({
      schema: 2, version, platform, images: { console: { ref: releaseRef, id }, camofox: expect.any(String) }, agent: { [platform]: agent },
    });
    expect(sha256(tar('-xOzf', bundle, 'agent.tar.gz'))).toBe(agent.sha256);
    expect(tar('-xOzf', bundle, 'images.tar').toString()).toBe(`${releaseRef}\n`);
  }
  expect(readdirSync(f.out).sort()).toEqual(files.sort());
  const calls = f.calls().trim().split('\n');
  expect(calls).toHaveLength(2);
  expect(calls[0]).toBe(`docker image inspect --platform linux/${arch} --format {{.Id}} {{.Os}}/{{.Architecture}} ${releaseRef}`);
  expect(calls[1]).toStartWith(`docker save --platform linux/${arch} -o `);
  expect(calls[1]).toEndWith(`/images.tar ${releaseRef}`);
}, arch));

test('release bundle pair rejects a wrong-platform Darwin archive without publishing a partial pair', () => fixture(f => {
  f.archive('arm64');
  f.archive('arm64', 'darwin-x64', 'darwin');
  const result = f.packageStack('bundle-pair', version, true);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(`Wrong native agent architecture in ${assetName('arm64', 'darwin')}`);
  expect(f.calls()).toContain('docker save --platform linux/arm64 -o ');
  expect(f.calls()).not.toMatch(/docker (pull|tag)|curl /);
  expect(readdirSync(f.out)).toEqual([]);
}));

test('native bundle downloads only the selected R2 archive and sidecar from native JSON', () => fixture(f => {
  const arm = f.archive('arm64');
  const amd = { asset: assetName('amd64'), sha256: 'd'.repeat(64) };
  const registry = f.registry({ 'linux/amd64': amd, 'linux/arm64': arm });
  stdout(f.packageStack('bundle', registry));
  expect(f.calls()).toContain(`docker pull --platform linux/arm64 ${repo}@${index}`);
  expect(f.calls()).toContain(`docker tag ${repo}@${index} ${ref}`);
  expect(f.calls()).toContain(`/versions/${version}/${arm.asset}\n`);
  expect(f.calls()).toContain(`/versions/${version}/${arm.asset}.sha256\n`);
  expect(f.calls()).not.toContain(amd.asset);
}));

test('native registry input rejects a mismatched archive hash or a renamed sidecar before pulling console', () => fixture(f => {
  const arm = f.archive('arm64');
  const amd = { asset: assetName('amd64'), sha256: 'd'.repeat(64) };
  const agent = { 'linux/amd64': amd, 'linux/arm64': { ...arm, sha256: 'e'.repeat(64) } };
  const wrong = f.packageStack('bundle', f.registry(agent), true);
  expect(wrong.exitCode).not.toBe(0);
  expect(wrong.stderr.toString()).toContain('SHA-256 mismatch');
  agent['linux/arm64'] = arm;
  writeFileSync(join(f.agents, `${arm.asset}.sha256`), `${arm.sha256}  not-the-archive.tar.gz\n`);
  const renamed = f.packageStack('bundle', f.registry(agent), true);
  expect(renamed.exitCode).not.toBe(0);
  expect(renamed.stderr.toString()).toContain('Invalid SHA-256 sidecar');
  expect(f.calls()).not.toMatch(/docker (pull|tag|save)|curl /);
  expect(readdirSync(f.out)).toEqual([]);
}));

test('local and registry packaging require native assets before touching Docker', () => fixture(f => {
  for (const mode of ['registry', 'bundle-local', 'bundle-pair']) {
    const result = f.packageStack(mode);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain('--agent-dir');
  }
  expect(f.calls()).toBe('');
  expect(readdirSync(f.out)).toEqual([]);
}));

test('--agent-dir cannot switch a legacy registry input to schema 2', () => fixture(f => {
  const result = f.packageStack('bundle', f.registry({}, 1), true);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain('Invalid OMA native release version or schema');
  expect(f.calls()).toBe('');
}));
