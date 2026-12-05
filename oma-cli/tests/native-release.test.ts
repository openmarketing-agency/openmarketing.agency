import { expect, spyOn, test } from 'bun:test';
import { cliAsset, cliVersions, extractorPythonMinimum, hostNativePlatform, nativeAgentAsset, nativeAgentTarget, nativeBundleAsset, nativeReleases, nativeRegistryManifest, nativeVersions,
  parseNativeManifest, releaseUrl, stageNativeAgent, verifyNativeConsoleImage, withNativeAgentDownload, withNativeBundle, withNativeBundleDownload } from '../src/release';
import { chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const version = '90.1.0';
const platform = 'linux/amd64';
const other = 'linux/arm64';
const digest = 'ab'.repeat(32);
const consoleImage = 'ghcr.io/openmarketing-agency/oma-console';
const agent = (arch: string, sha256 = digest) => ({ asset: `oma-agent-v${version}-${arch.replace('/', '-')}.tar.gz`, sha256 });
const camofox = `ghcr.io/jo-inc/camofox-browser@sha256:${digest}`;
const registry = () => ({ schema: 2 as const, version, images: { console: { ref: `${consoleImage}@sha256:${digest}` }, camofox }, agent: { [platform]: agent(platform), [other]: agent(other) } });
const offline = (sha256 = digest) => ({ schema: 2, version, platform, images: { console: { ref: `${consoleImage}:v${version}`, id: `sha256:${digest}` }, camofox }, agent: { [platform]: agent(platform, sha256) } } as const);
const parse = (value: unknown, source: 'registry' | 'bundle' | 'installed' = 'registry', expected = version) => parseNativeManifest(JSON.stringify(value), source, expected);

test('schema 2 separates digest-pinned online manifests from platform-specific offline manifests', () => {
  expect(parse(registry())).toEqual(registry());
  expect(parse(offline(), 'bundle')).toEqual(offline());
  expect(parse(offline(), 'installed')).toEqual(offline());
  expect(parse(registry(), 'installed')).toEqual(registry());
  expect(nativeAgentAsset(version, platform)).toBe(agent(platform).asset);
  expect(() => parse(registry(), 'bundle')).toThrow(/platform/);
  expect(() => parse(offline())).toThrow(/platform/);
  expect(() => parse({ ...registry(), schema: 1 })).toThrow(/schema/);
  expect(() => parse(registry(), 'registry', '90.1.1')).toThrow(/version/);
  expect(() => parse({ ...offline(), platform: 'linux/riscv64' }, 'bundle')).toThrow(/platform/);
  expect(() => parse({ ...offline(), agent: registry().agent }, 'bundle')).toThrow(/platform/);
  expect(() => parse({ ...registry(), agent: offline().agent })).toThrow(/platform/);
  expect(() => parse({ ...registry(), images: { ...registry().images, agent: {} } })).toThrow(/image/i);
});

test('native manifests reject noncanonical assets and digests', () => {
  for (const value of [{}, { asset: agent(platform).asset }, agent(platform, `sha256:${digest}`), agent(platform, digest.toUpperCase()),
    { ...agent(platform), asset: '../agent.tar.gz' }, { ...agent(platform), asset: 'https://example.test/agent.tar.gz' }, agent(other)]) {
    const manifest = registry();
    expect(() => parse({ ...manifest, agent: { ...manifest.agent, [platform]: value } })).toThrow(/agent/i);
  }
});

test('Darwin metadata preserves Linux registry compatibility and selects only the requested host', () => {
  const manifest = registry();
  const intel = 'darwin/amd64', arm = 'darwin/arm64';
  // Older CLI binaries require exactly the two Linux agent entries and
  // ignore new top-level metadata, so keep that object byte-compatible.
  const expanded = { ...manifest, darwinAgent: { [intel]: agent(intel), [arm]: agent(arm) } };
  expect(parse(expanded)).toEqual(expanded);
  expect(parse(expanded, 'installed')).toEqual(expanded);
  expect(() => parse({ ...manifest, darwinAgent: { [arm]: agent(arm) } })).toThrow(/platform/);
  expect(() => parse({ ...expanded, darwinAgent: { ...expanded.darwinAgent, 'freebsd/amd64': agent('freebsd/amd64') } })).toThrow(/platform/);
  for (const host of [intel, arm] as const) {
    const bundle = { ...offline(), platform: host, agent: { [host]: agent(host) } };
    expect(parse(bundle, 'bundle')).toEqual(bundle);
    expect(parse(bundle, 'installed')).toEqual(bundle);
    expect(nativeAgentAsset(version, host)).toBe(agent(host).asset);
    expect(cliAsset(version, host)).toBe(`oma-cli-v${version}-${host.replace('/', '-')}.tar.gz`);
  }
});

const r2Base = 'https://r2.example.test/downloads';

test('stack and CLI releases use the public release domain without configuration', async () => {
  const previous = process.env.OMA_R2_PUBLIC_URL;
  delete process.env.OMA_R2_PUBLIC_URL;
  try {
    const base = 'https://release.openmarketing.agency';
    const urls: string[] = [];
    const request = (async (url: string) => {
      urls.push(url);
      return Response.json({ versions: [version] });
    }) as typeof fetch;
    expect(await nativeVersions(platform, request)).toEqual([version]);
    expect(await cliVersions('amd64', request)).toEqual([version]);
    expect(urls).toEqual([`${base}/versions/releases.json`, `${base}/oma-cli/versions/releases.json`]);
    expect(releaseUrl('stack', version, 'oma-native-stack.json')).toBe(`${base}/versions/${version}/oma-native-stack.json`);
    expect(releaseUrl('cli', version, 'SHA256SUMS')).toBe(`${base}/oma-cli/versions/${version}/SHA256SUMS`);
  } finally {
    if (previous === undefined) delete process.env.OMA_R2_PUBLIC_URL;
    else process.env.OMA_R2_PUBLIC_URL = previous;
  }
});

test('discovers only the requested R2 release channel and sorts stable versions numerically', async () => {
  const request = (async (url: string) => {
    if (url === `${r2Base}/versions/${version}/oma-native-stack.json`) return Response.json(registry());
    if (url === `${r2Base}/versions/releases.json`) return Response.json({ versions: ['90.9.0', '90.10.0', '90.9.0'] });
    expect(url).toBe(`${r2Base}/oma-cli/versions/releases.json`);
    return Response.json({ versions: ['90.1.4'] });
  }) as typeof fetch;
  expect(await nativeRegistryManifest(version, request, r2Base)).toEqual(registry());
  expect(await nativeVersions(platform, request, r2Base)).toEqual(['90.10.0', '90.9.0']);
  expect(await nativeVersions(other, request, r2Base)).toEqual(['90.10.0', '90.9.0']);
  expect(await cliVersions('amd64', request, r2Base)).toEqual(['90.1.4']);
  expect(releaseUrl('cli', version, `oma-cli-v${version}-linux-arm64.tar.gz`, r2Base)).toBe(
    `${r2Base}/oma-cli/versions/${version}/oma-cli-v${version}-linux-arm64.tar.gz`);
});

test('R2 errors and malformed indexes fail closed without fallback', async () => {
  const urls: string[] = [];
  const request = (async (url: string) => {
    urls.push(url);
    return urls.length === 1 ? new Response(null, { status: 403 }) : Response.json({ versions: ['v90.1.0'] });
  }) as typeof fetch;
  await expect(nativeVersions(platform, request, r2Base)).rejects.toThrow(/R2 HTTP 403/);
  await expect(nativeVersions(platform, request, r2Base)).rejects.toThrow(/invalid.*index/i);
  expect(urls).toEqual(Array(2).fill(`${r2Base}/versions/releases.json`));
  for (const base of ['http://r2.example.test', 'https://user@r2.example.test', `${r2Base}?a=1`, `${r2Base}#a`]) {
    expect(() => releaseUrl('stack', version, 'oma-native-stack.json', base)).toThrow(/HTTPS/);
  }
});

test('Darwin catalogs omit Linux-only releases without changing the shared index URL or Linux ordering', async () => {
  const versions = ['89.0.0', '90.0.0', '90.1.0'];
  const urls: string[] = [];
  let payload: unknown = { versions };
  const request = (async (url: string) => { urls.push(url); return Response.json(payload); }) as typeof fetch;
  expect(await nativeVersions('darwin/arm64', request, r2Base)).toEqual([]);
  expect(await cliVersions('darwin/amd64', request, r2Base)).toEqual([]);
  payload = { versions, darwin: ['90.0.0', '90.1.0', '90.0.0'] };
  expect(await nativeVersions('darwin/amd64', request, r2Base)).toEqual(['90.1.0', '90.0.0']);
  expect(await cliVersions('darwin/arm64', request, r2Base)).toEqual(['90.1.0', '90.0.0']);
  expect(await nativeVersions('linux/arm64', request, r2Base)).toEqual(['90.1.0', '90.0.0', '89.0.0']);
  payload = { versions, darwin: ['88.0.0'] };
  await expect(nativeVersions('darwin/arm64', request, r2Base)).rejects.toThrow(/invalid.*index/i);
  expect(urls).toEqual(['versions', 'oma-cli/versions', 'versions', 'oma-cli/versions', 'versions', 'versions'].map(prefix => `${r2Base}/${prefix}/releases.json`));
});

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
test('stack discovery prefers the bundled format and leaves the CLI channel unchanged', async () => {
  const payload = { versions: ['90.1.0', '90.0.0'], darwin: ['90.0.0'], bundles: ['90.1.0', '90.2.0'] };
  const request = (async (_url: string) => Response.json(payload)) as typeof fetch;
  expect(await nativeReleases('darwin/arm64', request, r2Base)).toEqual([
    { version: '90.2.0', format: 'bundle' }, { version: '90.1.0', format: 'bundle' }, { version: '90.0.0', format: 'legacy' },
  ]);
  expect(await nativeVersions(platform, request, r2Base)).toEqual(['90.2.0', '90.1.0', '90.0.0']);
  expect(await cliVersions('darwin/arm64', request, r2Base)).toEqual(['90.0.0']);
  await expect(nativeVersions(platform, (async (_url: string) => Response.json({ ...payload, bundles: ['latest'] })) as typeof fetch, r2Base))
    .rejects.toThrow(/invalid.*index/i);
});

test('stack discovery offers restricted bundles only to the matching host', async () => {
  const payload = { versions: ['90.0.0'], darwin: ['90.0.0'], bundles: ['90.1.0'],
    bundlesByPlatform: { 'linux/amd64': ['90.2.0'] } };
  const request = (async (_url: string) => Response.json(payload)) as typeof fetch;
  expect(await nativeReleases('linux/amd64', request, r2Base)).toEqual([
    { version: '90.2.0', format: 'bundle' }, { version: '90.1.0', format: 'bundle' }, { version: '90.0.0', format: 'legacy' },
  ]);
  for (const other of ['linux/arm64', 'darwin/amd64', 'darwin/arm64']) {
    expect(await nativeVersions(other, request, r2Base)).toEqual(['90.1.0', '90.0.0']);
  }
  expect(await cliVersions('linux/amd64', request, r2Base)).toEqual(['90.0.0']);
  const invalid = (async (_url: string) => Response.json({ ...payload, bundlesByPlatform: { 'linux/amd64': ['latest'] } })) as typeof fetch;
  await expect(nativeVersions('linux/amd64', invalid, r2Base)).rejects.toThrow(/invalid.*index/i);
});

test('CLI discovery offers restricted binaries only to the matching host', async () => {
  const payload = { versions: ['90.0.0', '90.1.0'], darwin: ['90.1.0'],
    versionsByPlatform: { 'linux/amd64': ['90.2.0'] } };
  const request = (async (_url: string) => Response.json(payload)) as typeof fetch;
  expect(await cliVersions('linux/amd64', request, r2Base)).toEqual(['90.2.0', '90.1.0', '90.0.0']);
  expect(await cliVersions('linux/arm64', request, r2Base)).toEqual(['90.1.0', '90.0.0']);
  for (const other of ['darwin/amd64', 'darwin/arm64']) {
    expect(await cliVersions(other, request, r2Base)).toEqual(['90.1.0']);
  }
  expect(await nativeVersions('linux/amd64', request, r2Base)).toEqual(['90.1.0', '90.0.0']);
  const invalid = (async (_url: string) => Response.json({ ...payload, versionsByPlatform: { 'linux/amd64': ['latest'] } })) as typeof fetch;
  await expect(cliVersions('linux/amd64', invalid, r2Base)).rejects.toThrow(/invalid.*index/i);
});

const publishedBundle = () => ({ ...offline(), images: { console: { ref: `oma-stack-console:v${version}`, id: `sha256:${digest}` }, camofox },
  agent: { [platform]: agent(platform, hash('agent bytes')) } });
function makeFixtureRemovable(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return;
  if (!(stat.mode & 0o200)) chmodSync(path, 0o700);
  for (const name of readdirSync(path)) makeFixtureRemovable(join(path, name));
}

async function fixture(use: (runtimeDir: string, pack: (names: string[], metadata?: unknown, content?: Buffer | string) => string, dir: string) => Promise<void>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-native-release-')));
  try {
    const runtimeDir = join(dir, '.oma', 'agent-runtime');
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const pack = (names: string[], metadata: unknown = offline(hash('agent bytes')), content: Buffer | string = 'agent bytes') => {
      const archive = join(dir, 'bundle.tar.gz');
      for (const name of ['oma-native-stack.json', 'oma-stack.json']) writeFileSync(join(dir, name), JSON.stringify(metadata));
      writeFileSync(join(dir, 'agent.tar.gz'), content);
      writeFileSync(join(dir, 'images.tar'), 'console bytes');
      expect(Bun.spawnSync(['tar', '-czf', archive, '-C', dir, ...names]).exitCode).toBe(0);
      writeFileSync(`${archive}.sha256`, `${hash(readFileSync(archive))}\n`);
      return archive;
    };
    await use(runtimeDir, pack, dir);
  } finally {
    makeFixtureRemovable(dir);
    rmSync(dir, { recursive: true, force: true });
  }
}
const nativeMembers = ['oma-native-stack.json', 'images.tar', 'agent.tar.gz'];
// These tests launch the system Python repeatedly; hosted Intel Macs can exceed Bun's 5s default.
const extractionTestTimeout = 30_000;

test('published bundle download reports bytes before staging the verified payload', async () => fixture(async (runtimeDir, pack) => {
  const asset = nativeBundleAsset(version, platform);
  const archive = readFileSync(pack(nativeMembers, publishedBundle()));
  const request = (async (url: string) => url.endsWith('.sha256')
    ? new Response(`${hash(archive)}  ${asset}\n`)
    : new Response(archive, { headers: { 'Content-Length': String(archive.length) } })) as typeof fetch;
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await withNativeBundleDownload(version, platform, runtimeDir, () => {
      expect(output.mock.calls.flat()).toContain(`==> Downloaded ${archive.length} B`);
      expect(output.mock.calls.flat()).toContain('==> Verifying and unpacking the stack bundle');
    }, request, r2Base);
  } finally { output.mockRestore(); }
}), extractionTestTimeout);

const extractorPath = join(import.meta.dir, '../runtime/extract_agent.py');
// Runs the real extractor under the host python3 while reporting an older version.
const olderPython = (version: string) => `import sys
sys.version_info = tuple(map(int, ${JSON.stringify(version)}.split("."))) + ("final", 0)
args = sys.argv[1:]
code = args[args.index("-c") + 1]
sys.argv = ["-c", *args[args.index("-c") + 2:]]
exec(compile(code, "<extractor>", "exec"), {"__name__": "__main__"})
`;
const belowMinimum = () => {
  const [major, minor] = extractorPythonMinimum().split('.').map(Number);
  return `${major}.${minor - 1}.2`;
};

test('the extractor check names the host Python it found when it is too old', () => {
  const check = (version: string) => Bun.spawnSync(['python3', '-I', '-c', `import runpy, sys
path, version = sys.argv[1:]
sys.version_info = tuple(map(int, version.split("."))) + ("final", 0)
sys.argv = [path, "check"]
runpy.run_path(path, run_name="__main__")`, extractorPath, version]);
  expect(check(`${extractorPythonMinimum()}.0`).exitCode).toBe(0);
  const old = check(belowMinimum());
  expect(old.exitCode).toBe(1);
  expect(old.stderr.toString()).toContain(`requires host Python ${extractorPythonMinimum()} or newer`);
  expect(old.stderr.toString()).toContain(`is Python ${belowMinimum()}.`);
}, extractionTestTimeout);

// Root uses /usr/bin/python3 and macOS has a different fix, so emulate a user-owned Linux install.
test.skipIf(process.geteuid?.() === 0 || process.platform !== 'linux')('installs reject an old host Python before downloading or copying a release',
  async () => fixture(async (runtimeDir, pack, dir) => {
    const bin = join(dir, 'old-python');
    mkdirSync(bin);
    writeFileSync(join(bin, 'python3'), `#!${Bun.which('python3')}\n${olderPython(belowMinimum())}`, { mode: 0o755 });
    const archive = pack(nativeMembers, publishedBundle());
    let requests = 0;
    const request = (async (_url: string) => { requests++; return new Response('unused'); }) as typeof fetch;
    const use = () => { throw new Error('release payload must not be used'); };
    const minimum = extractorPythonMinimum();
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      for (const install of [
        () => withNativeBundleDownload(version, platform, runtimeDir, use, request, r2Base),
        () => withNativeAgentDownload(parse(registry()), platform, runtimeDir, use, request, r2Base),
        () => withNativeBundle(archive, platform, runtimeDir, use),
      ]) {
        const message = await install().then(() => 'resolved', (error: Error) => error.message);
        expect(message).toContain(`requires host Python ${minimum} or newer; `);
        expect(message).toContain(` is Python ${belowMinimum()}.\nOMA uses the first python3 on PATH.`);
        expect(message).toContain(`uv python install ${minimum} && ln -sf "$(uv python find ${minimum})" ~/.local/bin/python3`);
      }
    } finally { process.env.PATH = path; }
    expect(requests).toBe(0);
    expect(readdirSync(runtimeDir)).toEqual([]);
  }), extractionTestTimeout);

test('bundled Console verification returns the Docker image ID only when it proves the pinned configuration', async () => fixture(async (_runtimeDir, _pack, dir) => {
  const archive = join(dir, 'images.tar');
  const expected = `sha256:${digest}`;
  const blob = (config: string) => JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { digest: config }, layers: [] });
  const content = blob(expected);
  const manifestId = `sha256:${hash(content)}`;
  const bundleImage = (id: string, bytes: string, duplicate = false) => {
    const member = `blobs/sha256/${id.slice('sha256:'.length)}`;
    writeFileSync(join(dir, member), bytes);
    expect(Bun.spawnSync(['tar', '-cf', archive, '-C', dir, member, ...(duplicate ? [member] : [])]).exitCode).toBe(0);
  };
  mkdirSync(join(dir, 'blobs', 'sha256'), { recursive: true });
  bundleImage(manifestId, content);
  await expect(verifyNativeConsoleImage(`${manifestId} ${platform}`, platform, expected, archive)).resolves.toBe(manifestId);
  await expect(verifyNativeConsoleImage(`${expected} ${platform}`, platform, expected)).resolves.toBe(expected);
  await expect(verifyNativeConsoleImage(`${manifestId} ${platform}`, platform)).resolves.toBe(manifestId);
  await expect(verifyNativeConsoleImage(`invalid-id ${platform}`, platform)).rejects.toThrow(/image ID/);
  await expect(verifyNativeConsoleImage(`${manifestId} ${other}`, platform, expected, archive)).rejects.toThrow(/architecture/);
  await expect(verifyNativeConsoleImage(`${manifestId} ${platform}`, platform, expected)).rejects.toThrow(/image ID/);
  await expect(verifyNativeConsoleImage(`sha256:${'11'.repeat(32)} ${platform}`, platform, expected, archive)).rejects.toThrow(/image ID/);
  bundleImage(manifestId, `${content} `);
  await expect(verifyNativeConsoleImage(`${manifestId} ${platform}`, platform, expected, archive)).rejects.toThrow(/image ID/);
  bundleImage(manifestId, content, true);
  await expect(verifyNativeConsoleImage(`${manifestId} ${platform}`, platform, expected, archive)).rejects.toThrow(/image ID/);
  const foreign = blob(`sha256:${'cd'.repeat(32)}`);
  const foreignId = `sha256:${hash(foreign)}`;
  bundleImage(foreignId, foreign);
  await expect(verifyNativeConsoleImage(`${foreignId} ${platform}`, platform, expected, archive)).rejects.toThrow(/image ID/);
}), extractionTestTimeout);

test('published stack downloads only the platform bundle and exposes no unverified payloads', async () => fixture(async (runtimeDir, pack) => {
  const asset = `oma-v${version}-linux-amd64.tar.gz`;
  expect(nativeBundleAsset(version, platform)).toBe(asset);
  expect(nativeBundleAsset(version, 'darwin/arm64')).toBe(`oma-v${version}-darwin-arm64.tar.gz`);
  const url = `${r2Base}/versions/${version}/${asset}`;
  let archive = readFileSync(pack(nativeMembers, publishedBundle()));
  let checksum = `${hash(archive)}  ${asset}\n`;
  let status = 200;
  const urls: string[] = [];
  const request = (async (input: string, init?: RequestInit) => {
    urls.push(input);
    expect(init?.redirect).toBe('error');
    if (input === `${url}.sha256`) return new Response(checksum);
    expect(input).toBe(url);
    return new Response(archive, { status });
  }) as typeof fetch;
  let calls = 0;
  const download = () => withNativeBundleDownload(version, platform, runtimeDir, (manifest, files) => {
    calls++;
    expect(manifest).toEqual(publishedBundle());
    expect(readFileSync(files.images, 'utf8')).toBe('console bytes');
    return files.images;
  }, request, r2Base);
  expect(existsSync(await download())).toBe(false);
  expect(urls).toEqual([`${url}.sha256`, url]);
  status = 404;
  await expect(download()).rejects.toThrow(/HTTP 404/);
  status = 200;
  checksum = `${'0'.repeat(64)}  ${asset}\n`;
  await expect(download()).rejects.toThrow(/SHA-256 mismatch/);
  checksum = `${hash(archive)}  agent.tar.gz\n`;
  urls.length = 0;
  await expect(download()).rejects.toThrow(/checksum/);
  expect(urls).toEqual([`${url}.sha256`]);
  for (const [metadata, error] of [
    [{ ...publishedBundle(), version: '90.1.1' }, /version/],
    [{ ...publishedBundle(), platform: other, agent: { [other]: agent(other, hash('agent bytes')) } }, /platform/],
    [offline(hash('agent bytes')), /local Console/],
  ] as const) {
    archive = readFileSync(pack(nativeMembers, metadata));
    checksum = `${hash(archive)}  ${asset}\n`;
    await expect(download()).rejects.toThrow(error);
  }
  expect(calls).toBe(1);
  expect(readdirSync(runtimeDir)).toEqual([]);
}), extractionTestTimeout);

test('offline extraction rejects old and ambiguous bundles and checks the outer checksum', async () => fixture(async (runtimeDir, pack) => {
  const reject = (archive: string) => withNativeBundle(archive, platform, runtimeDir, () => { throw new Error('Unexpected bundle callback'); });
  await expect(reject(pack(['oma-stack.json', 'images.tar'], { schema: 1 }))).rejects.toThrow(/members/i);
  await expect(reject(pack([...nativeMembers, 'oma-stack.json']))).rejects.toThrow(/members/i);
  await expect(reject(pack([...nativeMembers, 'agent.tar.gz']))).rejects.toThrow(/members/i);
  const archive = pack(nativeMembers, { schema: 1 });
  await expect(reject(archive)).rejects.toThrow(/schema/i);
  writeFileSync(`${archive}.sha256`, `${'0'.repeat(64)}\n`);
  await expect(reject(archive)).rejects.toThrow(/SHA-256/);
}), extractionTestTimeout);

test('native bundle only exposes its fixed files after checking platform and both hashes', async () => fixture(async (runtimeDir, pack, dir) => {
  let calls = 0;
  const use = (_manifest: ReturnType<typeof parse>, files: { agent: string; images: string }) => {
    calls++;
    expect(readFileSync(files.agent, 'utf8')).toBe('agent bytes');
    expect(readFileSync(files.images, 'utf8')).toBe('console bytes');
    expect(existsSync(join(files.agent, '..', 'bundle.tar.gz'))).toBe(false);
    return files.agent;
  };
  const archive = pack(nativeMembers);
  const staged = await withNativeBundle(archive, platform, runtimeDir, use);
  expect(() => readFileSync(staged)).toThrow(/ENOENT/);
  await expect(withNativeBundle(archive, other, runtimeDir, use)).rejects.toThrow(/linux\/arm64/);
  await expect(withNativeBundle(pack(nativeMembers, offline()), platform, runtimeDir, use)).rejects.toThrow(/SHA-256/);
  await expect(withNativeBundle(pack([...nativeMembers, 'images.tar']), platform, runtimeDir, use)).rejects.toThrow(/members/i);
  rmSync(join(dir, 'images.tar'));
  symlinkSync('agent.tar.gz', join(dir, 'images.tar'));
  expect(Bun.spawnSync(['tar', '-czf', archive, '-C', dir, ...nativeMembers]).exitCode).toBe(0);
  writeFileSync(`${archive}.sha256`, `${hash(readFileSync(archive))}\n`);
  await expect(withNativeBundle(archive, platform, runtimeDir, use)).rejects.toThrow(/members/i);
  expect(calls).toBe(1);
}), extractionTestTimeout);

test('registry agent download checks the canonical URL and hides mismatched bytes', async () => fixture(async (runtimeDir) => {
  const source = registry();
  const manifest = parse({ ...source, agent: { ...source.agent, [platform]: agent(platform, hash('registry agent')) } });
  let calls = 0;
  const use = (file: string) => { calls++; expect(readFileSync(file, 'utf8')).toBe('registry agent'); return file; };
  const request = (async (url: string) => {
    expect(url).toBe(`${r2Base}/versions/${version}/${agent(platform).asset}`);
    return new Response('registry agent');
  }) as typeof fetch;
  expect(existsSync(await withNativeAgentDownload(manifest, platform, runtimeDir, use, request, r2Base))).toBe(false);
  await expect(withNativeAgentDownload(parse(source), platform, runtimeDir, use, request, r2Base)).rejects.toThrow(/SHA-256/);
  expect(calls).toBe(1);
}), extractionTestTimeout);

test('Darwin downloads use only Darwin registry metadata, never a Linux fallback', async () => fixture(async runtimeDir => {
  const selected = 'darwin/arm64';
  const payload = 'darwin agent';
  const artifact = agent(selected, hash(payload));
  const source = parse({ ...registry(), darwinAgent: { 'darwin/amd64': agent('darwin/amd64'), [selected]: artifact } });
  const urls: string[] = [];
  const request = (async (url: string) => { urls.push(url); return new Response(payload); }) as typeof fetch;
  const use = (file: string) => readFileSync(file, 'utf8');
  await expect(withNativeAgentDownload(parse(registry()), selected, runtimeDir, use, request, r2Base)).rejects.toThrow(/darwin\/arm64/);
  expect(urls).toEqual([]);
  expect(await withNativeAgentDownload(source, selected, runtimeDir, use, request, r2Base)).toBe(payload);
  expect(urls).toEqual([`${r2Base}/versions/${version}/${artifact.asset}`]);
}));

const buildPayload = `
import io, json, shlex, tarfile, sys
archive, kind, target = sys.argv[1:]
with tarfile.open(archive, 'w:gz') as tar:
    def add(name, data='', mode=0o644, type=tarfile.REGTYPE, link=''):
        info = tarfile.TarInfo(name)
        info.mode, info.type, info.linkname = mode, type, link
        info.uid = info.gid = 0
        payload = data.encode()
        info.size = len(payload)
        tar.addfile(info, io.BytesIO(payload))
    add('.', type=tarfile.DIRTYPE)
    add('./manifest.json', json.dumps({'schema': 1, 'target': target, 'runtime': {
        'storePython': 'venv/bin/python', 'sitePackages': 'venv/lib/site-packages', 'repoDir': 'repo',
        'commands': {'hermes': 'bin/hermes'}}}))
    add('./bin/hermes', '#!/bin/sh\\necho ran > ' + shlex.quote(archive + '.executed') + '\\nexit 17\\n', 0o4777)
    add('./venv/lib/site-packages', type=tarfile.DIRTYPE)
    add('./repo/sentinel', 'verified agent')
    add('./repo/sentinel-copy', type=tarfile.LNKTYPE, link='./repo/sentinel')
    add('./tools/python', 'synthetic executable', 0o755)
    add('./venv/bin/python', type=tarfile.SYMTYPE, link='../../tools/python')
    if kind == 'device':
        add('./not-a-file', type=tarfile.CHRTYPE)
    if kind == 'escape':
        add('./bad-link', type=tarfile.SYMTYPE, link='../outside')
    if kind == 'directory-through-link':
        add('./bad-link/child', 'cannot write')
        add('./bad-link', type=tarfile.SYMTYPE, link='repo')
    if kind == 'duplicate':
        add('./manifest.json', 'duplicate')
`;

const publisherUid = process.geteuid!();
const publisherGid = process.getegid!();
const hostPlatform = hostNativePlatform();
const hostTarget = nativeAgentTarget(hostPlatform);
const runtimeId = process.platform === 'darwin' ? 4294967294 : 65534; // nobody on each supported host
const workerUid = publisherUid === 0 ? runtimeId : publisherUid;
const workerGid = publisherUid === 0 ? runtimeId : publisherGid;
function releaseRegistry(sha256 = digest) {
  const source = registry();
  const darwinAgent = { 'darwin/amd64': agent('darwin/amd64'), 'darwin/arm64': agent('darwin/arm64') };
  return hostPlatform === 'darwin/amd64' || hostPlatform === 'darwin/arm64'
    ? { ...source, darwinAgent: { ...darwinAgent, [hostPlatform]: agent(hostPlatform, sha256) } }
    : { ...source, darwinAgent, agent: { ...source.agent, [hostPlatform]: agent(hostPlatform, sha256) } };
}

test.skipIf(publisherUid === 0)('unprivileged publication refuses a different UID or GID before touching releases', async () => fixture(async (runtimeDir, _pack, dir) => {
  const manifest = parse(releaseRegistry());
  for (const [uid, gid] of [[workerUid + 1, workerGid], [workerUid, workerGid + 1]]) {
    await expect(stageNativeAgent(manifest, hostPlatform, join(dir, 'unused'), runtimeDir, uid, gid)).rejects.toThrow(/calling UID\/GID/);
  }
  expect(readdirSync(runtimeDir)).toEqual([]);
}));

test('payload extraction rejects devices, escaping links, duplicate paths, and mismatched targets', async () => fixture(async (runtimeDir, _pack, dir) => {
  const outside = join(dir, 'outside');
  writeFileSync(outside, 'keep');
  for (const [kind, error] of [['escape', /link escapes/i], ['device', /unsupported.*member/i],
    ['directory-through-link', /collid/i], ['duplicate', /duplicate/i], ['wrong-target', /target/i]] as const) {
    const archive = join(dir, `${kind}.tar.gz`);
    expect(Bun.spawnSync(['python3', '-I', '-c', buildPayload, archive, kind, kind === 'wrong-target' ? 'incorrect' : hostTarget]).exitCode).toBe(0);
    const manifest = parse(releaseRegistry(hash(readFileSync(archive))));
    await expect(stageNativeAgent(manifest, hostPlatform, archive, runtimeDir, workerUid, workerGid)).rejects.toThrow(error);
    expect(readdirSync(join(runtimeDir, 'releases'))).toEqual([]);
    expect(readdirSync(runtimeDir)).toEqual(['releases']);
  }
  expect(readFileSync(outside, 'utf8')).toBe('keep');
}), extractionTestTimeout);

test.skipIf(publisherUid === 0)('caller publication works where renaming a read-only directory is denied', async () => fixture(async (runtimeDir, _pack, dir) => {
  const archive = join(dir, 'runtime.tar.gz');
  expect(Bun.spawnSync(['python3', '-I', '-c', buildPayload, archive, 'valid', hostTarget]).exitCode).toBe(0);
  const releases = join(runtimeDir, 'releases');
  mkdirSync(releases);
  const destination = join(releases, version);
  // Hosted macOS runners deny renaming the read-only release directory. Model
  // that restriction while exercising the real extractor on either platform.
  const probe = `
import os, runpy, stat, sys
from pathlib import Path
extractor, archive, destination, target, digest = sys.argv[1:]
rename = Path.rename
def require_writable_source(src, dst):
    entry = src.lstat()
    if stat.S_ISDIR(entry.st_mode) and not entry.st_mode & stat.S_IWUSR:
        raise PermissionError('fixture denied renaming a read-only directory')
    return rename(src, dst)
Path.rename = require_writable_source
publish = runpy.run_path(extractor)['publish']
publish(Path(archive), Path(destination).with_name('unused'), Path(destination), target, os.geteuid(), os.getegid(), digest)
`;
  const result = Bun.spawnSync(['python3', '-I', '-c', probe, join(import.meta.dir, '../runtime/extract_agent.py'),
    archive, destination, hostTarget, hash(readFileSync(archive))]);
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  expect(lstatSync(destination).mode & 0o7777).toBe(0o555);
  expect(readdirSync(releases)).toEqual([version]);
}), extractionTestTimeout);

test('publishes a sealed agent as root or the calling account without executing its launcher', async () => fixture(async (runtimeDir, pack, dir) => {
  const archive = join(dir, 'runtime.tar.gz');
  expect(Bun.spawnSync(['python3', '-I', '-c', buildPayload, archive, 'valid', hostTarget]).exitCode).toBe(0);
  const contents = readFileSync(archive);
  const checksum = hash(contents);
  const manifest = parse(releaseRegistry(checksum));
  const metadata = { ...offline(), platform: hostPlatform, agent: { [hostPlatform]: agent(hostPlatform, checksum) } };
  const bundle = pack(nativeMembers, metadata, contents);
  const release = await withNativeBundle(bundle, hostPlatform, runtimeDir, async (releaseManifest, files) => {
    const path = await stageNativeAgent(releaseManifest, hostPlatform, files.agent, runtimeDir, workerUid, workerGid);
    expect(readFileSync(files.images, 'utf8')).toBe('console bytes');
    return path;
  });
  expect(release).toBe(join(runtimeDir, 'releases', version));
  const initial = lstatSync(release);
  expect(initial.uid).toBe(publisherUid);
  expect(initial.mode & 0o7777).toBe(0o555);
  expect(lstatSync(join(runtimeDir, 'releases')).mode & 0o777).toBe(0o755);
  expect(await stageNativeAgent(manifest, hostPlatform, archive, runtimeDir, workerUid, workerGid)).toBe(release);
  expect(lstatSync(release).ino).toBe(initial.ino);
  expect(lstatSync(join(release, 'bin/hermes')).mode & 0o7777).toBe(0o555);
  expect(lstatSync(join(release, 'repo/sentinel')).mode & 0o7777).toBe(0o444);
  const receipt = join(release, '.oma-agent-sha256');
  expect(lstatSync(receipt).uid).toBe(publisherUid);
  expect(lstatSync(receipt).mode & 0o7777).toBe(0o444);
  expect(readFileSync(receipt, 'utf8')).toBe(`${checksum}\n`);
  expect(lstatSync(join(release, 'repo/sentinel-copy')).ino).toBe(lstatSync(join(release, 'repo/sentinel')).ino);
  expect(readFileSync(join(release, 'venv/bin/python'), 'utf8')).toBe('synthetic executable');
  expect(lstatSync(join(release, 'venv/bin/python')).isSymbolicLink()).toBe(true);
  expect(existsSync(`${archive}.executed`)).toBe(false);
  expect(readdirSync(runtimeDir)).toEqual(['releases']);
  await expect(stageNativeAgent(parse(releaseRegistry()), hostPlatform, archive, runtimeDir, workerUid, workerGid)).rejects.toThrow(/SHA-256/);
}), extractionTestTimeout);

test('a verified archive with a different digest cannot replace an existing release at the same version', async () => fixture(async (runtimeDir, _pack, dir) => {
  const first = join(dir, 'first.tar.gz');
  const second = join(dir, 'second.tar.gz');
  const stage = (archive: string) => stageNativeAgent(parse(releaseRegistry(hash(readFileSync(archive)))), hostPlatform,
    archive, runtimeDir, workerUid, workerGid);
  for (const archive of [first, second]) {
    expect(Bun.spawnSync(['python3', '-I', '-c', buildPayload, archive, 'valid', hostTarget]).exitCode).toBe(0);
  }
  const release = await stage(first);
  const initial = lstatSync(release);
  await expect(stage(second)).rejects.toThrow(/existing native release does not match/i);
  expect(lstatSync(release).ino).toBe(initial.ino);
  expect(readFileSync(join(release, '.oma-agent-sha256'), 'utf8')).toBe(`${hash(readFileSync(first))}\n`);
  expect(readdirSync(join(runtimeDir, 'releases'))).toEqual([version]);
}), extractionTestTimeout);
