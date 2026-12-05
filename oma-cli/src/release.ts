import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, constants, createReadStream, createWriteStream, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';

import { basename, dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { progress, trackProgress } from './progress';
// @ts-ignore Bun text asset, embedded in the compiled binary.
import extractor from '../runtime/extract_agent.py' with { type: 'text' };

export const imageRepository = 'ghcr.io/openmarketing-agency';
declare const OMA_BUILD_R2_PUBLIC_URL: string;
const hash = /^sha256:[a-f0-9]{64}$/;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
type Image = { ref: string; id?: string };
export function versionArg(value: string) {
  if (!stableVersion.test(value)) throw new Error('Use a version in X.Y.Z format, without a v prefix.');
  return value;
}
export function compare(a: string, b: string) {
  const left = a.split('.').map(BigInt), right = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}

export type Channel = 'stack' | 'cli';
function cliPlatform(platform: string) {
  // Retain the architecture-only helper input as an alias for legacy Linux callers.
  return nativePlatform(platform === 'amd64' || platform === 'arm64' ? `linux/${platform}` : platform);
}
export const cliAsset = (version: string, platform: string) => `oma-cli-v${versionArg(version)}-${cliPlatform(platform).replace('/', '-')}.tar.gz`;
const defaultReleaseBase = 'https://release.openmarketing.agency';
const releasePrefix = { stack: 'versions', cli: 'oma-cli/versions' } as const;

export function r2ReleaseBase(value = (typeof OMA_BUILD_R2_PUBLIC_URL !== 'undefined' && OMA_BUILD_R2_PUBLIC_URL)
    || process.env.OMA_R2_PUBLIC_URL || defaultReleaseBase) {
  const error = 'OMA_R2_PUBLIC_URL must be a public HTTPS base URL without credentials, a query, or a fragment.';
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(error); }
  if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(value)) throw new Error(error);
  return url.href.replace(/\/+$/, '');
}

export function releaseUrl(channel: Channel, version: string, asset: string, base?: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(asset)) throw new Error('Invalid OMA release asset filename.');
  return `${r2ReleaseBase(base)}/${releasePrefix[channel]}/${versionArg(version)}/${asset}`;
}

async function releaseIndex(channel: Channel, request: typeof fetch, base?: string) {
  const response = await request(`${r2ReleaseBase(base)}/${releasePrefix[channel]}/releases.json`, {
    signal: AbortSignal.timeout(15_000), redirect: 'error', headers: { 'Cache-Control': 'no-cache' },
  });
  if (!response.ok) throw new Error(`Could not list OMA ${channel} releases (R2 HTTP ${response.status}).`);
  const index = await response.json();
  const stableList = (value: unknown): value is string[] => Array.isArray(value)
    && value.every(v => typeof v === 'string' && stableVersion.test(v));
  const darwin = index?.darwin;
  const bundles = channel === 'stack' ? index?.bundles : undefined;
  const byPlatform: Partial<Record<NativePlatform, string[]>> | undefined = channel === 'stack'
    ? index?.bundlesByPlatform : index?.versionsByPlatform;
  if (!stableList(index?.versions) || (darwin !== undefined
      && (!stableList(darwin) || !darwin.every(v => index.versions.includes(v))))
      || (bundles !== undefined && !stableList(bundles))
      || (byPlatform !== undefined && (!byPlatform || typeof byPlatform !== 'object'
        || Array.isArray(byPlatform) || Object.entries(byPlatform).some(([key, releases]) =>
          !nativePlatforms.some(host => host === key) || !stableList(releases))))) {
    throw new Error(`Invalid OMA ${channel} release index in R2.`);
  }
  return { versions: index.versions, darwin: darwin ?? [], bundles: bundles ?? [], byPlatform: byPlatform ?? {} };
}

const orderedVersions = (versions: string[]) => [...new Set(versions)].sort((a, b) => compare(b, a));

export async function cliVersions(platform: string, request: typeof fetch = fetch, base?: string) {
  const selected = cliPlatform(platform);
  const { versions, darwin, byPlatform } = await releaseIndex('cli', request, base);
  const legacy = selected.startsWith('darwin/') ? darwin : versions;
  return orderedVersions([...legacy, ...(byPlatform[selected] ?? [])]);
}

export async function sha256(path: string) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

export function extract(archive: string, member: string, path: string) {
  // Extract a fixed member into a file we opened; never trust paths in the archive.
  const fd = openSync(path, 'wx', 0o600);
  try {
    const result = spawnSync('/usr/bin/tar', ['-xOzf', archive, '--', member], {
      cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, stdio: ['ignore', fd, 'inherit'],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Could not extract ${member} from the OMA archive.`);
  } finally { closeSync(fd); }
}

export const linuxPlatforms = ['linux/amd64', 'linux/arm64'] as const;
export const darwinPlatforms = ['darwin/amd64', 'darwin/arm64'] as const;
export const nativePlatforms = [...linuxPlatforms, ...darwinPlatforms] as const;
export type NativePlatform = typeof nativePlatforms[number];
export type DockerPlatform = typeof linuxPlatforms[number];
type DarwinPlatform = typeof darwinPlatforms[number];
type NativeAgentArtifact = { asset: string; sha256: string };
export type NativeManifest = {
  schema: 2;
  version: string;
  platform?: NativePlatform;
  images: { console: Image; camofox: string };
  agent: Partial<Record<NativePlatform, NativeAgentArtifact>>;
  // Registry extension: old Linux readers require exactly two keys in agent.
  darwinAgent?: Record<DarwinPlatform, NativeAgentArtifact>;
};

const nativeMetadata = 'oma-native-stack.json';
const rawHash = /^[a-f0-9]{64}$/;

export function nativePlatform(value: unknown): NativePlatform {
  const platform = nativePlatforms.find(p => p === value);
  if (platform) return platform;
  throw new Error(`Invalid OMA native release platform; expected ${nativePlatforms.join(', ')}.`);
}

export function hostNativePlatform(): NativePlatform {
  return nativePlatform(`${process.platform}/${process.arch === 'x64' ? 'amd64' : process.arch}`);
}

export function nativeDockerPlatform(platform: NativePlatform): DockerPlatform {
  return platform.endsWith('/amd64') ? 'linux/amd64' : 'linux/arm64';
}

export function nativeAgentTarget(platform: NativePlatform) {
  return platform.replace('/amd64', '-x64').replace('/arm64', '-arm64');
}

export function nativeAgentAsset(version: string, platform: string) {
  return `oma-agent-v${versionArg(version)}-${nativePlatform(platform).replace('/', '-')}.tar.gz`;
}

export function nativeBundleAsset(version: string, platform: string) {
  return `oma-v${versionArg(version)}-${nativePlatform(platform).replace('/', '-')}.tar.gz`;
}

export const bundledConsoleRef = (version: string) => `oma-stack-console:v${versionArg(version)}`;

export function nativeAgentArtifact(manifest: NativeManifest, platform: NativePlatform) {
  const artifact = manifest.platform === undefined && (platform === 'darwin/amd64' || platform === 'darwin/arm64')
    ? manifest.darwinAgent?.[platform] : manifest.agent?.[platform];
  if (!artifact) throw new Error(`OMA ${manifest.version} has no native agent release for ${platform}.`);
  if (artifact.asset !== nativeAgentAsset(manifest.version, platform)
      || typeof artifact.sha256 !== 'string' || !rawHash.test(artifact.sha256)) {
    throw new Error(`Invalid native agent asset or SHA-256 for ${platform}.`);
  }
  return artifact;
}

function exactKeys(value: unknown, keys: readonly string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function parseNativeManifest(text: string, source: 'registry' | 'bundle' | 'installed', expected?: string): NativeManifest {
  const value: NativeManifest = JSON.parse(text);
  if (value?.schema !== 2 || typeof value.version !== 'string' || !stableVersion.test(value.version)
      || (expected !== undefined && value.version !== expected)) throw new Error('Invalid OMA native release version or schema.');
  const platform = value.platform === undefined ? undefined : nativePlatform(value.platform);
  const targets = platform ? [platform] : linuxPlatforms;
  if ((source === 'bundle' && !platform) || (source === 'registry' && platform)
      || !exactKeys(value.agent, targets)
      || (value.darwinAgent !== undefined && (platform || !exactKeys(value.darwinAgent, darwinPlatforms)))) {
    throw new Error('Invalid platform selection in OMA native release manifest.');
  }
  for (const target of targets) nativeAgentArtifact(value, target);
  if (value.darwinAgent) for (const target of darwinPlatforms) nativeAgentArtifact(value, target);
  const consoleImage = value.images?.console;
  const repo = `${imageRepository}/oma-console`;
  if (!exactKeys(value.images, ['console', 'camofox']) || typeof consoleImage?.ref !== 'string' || (platform
    ? ![bundledConsoleRef(value.version), `${repo}:v${value.version}`].includes(consoleImage.ref) || typeof consoleImage.id !== 'string' || !hash.test(consoleImage.id)
    : !consoleImage.ref.startsWith(`${repo}@`) || !hash.test(consoleImage.ref.slice(repo.length + 1)) || consoleImage.id !== undefined)) {
    throw new Error('Invalid console image in OMA native release manifest.');
  }
  if (typeof value.images.camofox !== 'string' || !/^ghcr\.io\/jo-inc\/camofox-browser@sha256:[a-f0-9]{64}$/.test(value.images.camofox)) {
    throw new Error('Invalid Camofox image in OMA native release manifest.');
  }
  return value;
}

export async function nativeRegistryManifest(version: string, request: typeof fetch = fetch, base?: string) {
  const response = await request(releaseUrl('stack', version, nativeMetadata, base), { signal: AbortSignal.timeout(15_000), redirect: 'error' });
  if (!response.ok) throw new Error(`No native release manifest for OMA ${version} (R2 HTTP ${response.status}).`);
  return parseNativeManifest(await response.text(), 'registry', version);
}

export async function nativeReleases(platform: string, request: typeof fetch = fetch, base?: string) {
  const selected = nativePlatform(platform);
  const { versions, darwin, bundles, byPlatform } = await releaseIndex('stack', request, base);
  const bundled = new Set([...bundles, ...(byPlatform[selected] ?? [])]);
  const legacy = selected.startsWith('darwin/') ? darwin : versions;
  return orderedVersions([...legacy, ...bundled]).map(version => ({ version, format: bundled.has(version) ? 'bundle' as const : 'legacy' as const }));
}

export async function nativeVersions(platform: string, request: typeof fetch = fetch, base?: string) {
  return (await nativeReleases(platform, request, base)).map(entry => entry.version);
}

function bundleChecksum(archive: string) {
  const checksum = readFileSync(`${archive}.sha256`, 'utf8').trim().split(/\s+/, 1)[0];
  if (!rawHash.test(checksum)) throw new Error(`SHA-256 mismatch for ${archive}.`);
  return checksum;
}

async function verifyHash(archive: string, checksum: string, label = archive) {
  if (await sha256(archive) !== checksum) throw new Error(`SHA-256 mismatch for ${label}.`);
}

function nativeScratch(runtimeDir: string) {
  // Caller validates the installation's ancestor ownership and holds its lock.
  // Refuse links and group/other-writable parents.
  if (basename(runtimeDir) !== 'agent-runtime' || basename(dirname(runtimeDir)) !== '.oma') {
    throw new Error('Native release scratch must be under .oma/agent-runtime.');
  }
  for (const path of [dirname(runtimeDir), runtimeDir]) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.geteuid?.() || (stat.mode & 0o022) || realpathSync(path) !== resolve(path)) {
      throw new Error(`Unsafe native runtime directory: ${path}`);
    }
  }
  return mkdtempSync(join(runtimeDir, '.release-'));
}

async function copyArchive(source: string, target: string) {
  // Hash and consume the same private snapshot, never re-open a user-supplied
  // pathname after hashing it. Opening non-blocking also refuses pipes promptly.
  const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('OMA archive must be a regular file.');
    await pipeline(createReadStream(source, { fd, autoClose: false }), createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  } finally { closeSync(fd); }
}

const exec = promisify(execFile);
/** Keep in step with require_python() in runtime/extract_agent.py. */
export const extractorPythonMinimum = (platform = process.platform) => platform === 'darwin' ? '3.9' : '3.12';
async function runExtractor(...args: string[]) {
  const admin = process.geteuid?.() === 0;
  try {
    await exec(admin ? '/usr/bin/python3' : 'python3', ['-I', '-S', '-B', '-X', 'utf8', '-c', extractor, ...args], {
      cwd: '/', encoding: 'utf8', env: { PATH: admin ? '/usr/bin:/bin' : process.env.PATH, LC_ALL: 'C' },
    });
  } catch (error) {
    throw new Error((error as { stderr?: string }).stderr?.trim() || (process.platform === 'darwin'
      ? 'OMA native release extraction requires /usr/bin/python3 (install Xcode Command Line Tools).'
      : `OMA native release extraction requires host Python ${extractorPythonMinimum()} or newer; ${admin ? '/usr/bin/python3' : 'python3 on PATH'} could not be run.`));
  }
}

function extractorPythonFix() {
  const minimum = extractorPythonMinimum();
  if (process.platform === 'darwin') return 'Install Xcode Command Line Tools with `xcode-select --install`.';
  if (process.geteuid?.() === 0) {
    return `Administrator-managed installs use /usr/bin/python3 only. Use a host whose system Python is ${minimum} or newer (for example Debian 13 or Ubuntu 24.04), or install OMA as a non-root user with a user-level Python ${minimum}.`;
  }
  return `OMA uses the first python3 on PATH. Install Python ${minimum} or newer for this account, for example with uv: `
    + `\`uv python install ${minimum} && ln -sf "$(uv python find ${minimum})" ~/.local/bin/python3\`, `
    + 'then make sure ~/.local/bin comes before /usr/bin on PATH and run the command again.';
}

/** Fails before a multi-gigabyte download or copy when the host Python can't run the release extractor. */
export async function checkNativeExtractorHost() {
  try { await runExtractor('check'); }
  catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}\n${extractorPythonFix()}`); }
}

/** `images` must be the private Docker archive from an already verified bundle. */
export async function verifyNativeConsoleImage(inspect: string, expectedPlatform: string, expectedId?: string, images?: string) {
  const [id, actualPlatform] = inspect.trim().split(/\s+/);
  if (actualPlatform !== expectedPlatform) {
    throw new Error(`The native release console image architecture did not match (expected ${expectedPlatform}, got ${actualPlatform ?? 'unknown'}).`);
  }
  if (!hash.test(id)) throw new Error('Docker did not report a valid native release Console image ID.');
  if (!expectedId || id === expectedId) return id;

  // Depending on its image store, Docker can return the OCI manifest digest
  // instead of the config digest. Prove the link using the same archive we loaded.
  const message = `The native release console image ID did not match (expected ${expectedId}, got ${id || 'unknown'}).`;
  if (!images) throw new Error(message);
  try { await runExtractor('console-manifest', images, id, expectedId); }
  catch (cause) { throw new Error(message, { cause }); }
  return id;
}

export type NativeBundleFiles = { agent: string; images: string };

async function unpackNativeBundle(snapshot: string, scratch: string, checksum: string, selected: NativePlatform, label: string, version?: string) {
  await verifyHash(snapshot, checksum, label);
  await runExtractor('bundle', snapshot, scratch);
  rmSync(snapshot); // Agent staging uses the verified inner archive, not the outer copy.
  const manifest = parseNativeManifest(readFileSync(join(scratch, nativeMetadata), 'utf8'), 'bundle', version);
  if (manifest.platform !== selected) throw new Error(`Native bundle platform ${manifest.platform} does not match ${selected}.`);
  if (version !== undefined && manifest.images.console.ref !== bundledConsoleRef(version)) {
    throw new Error('Published OMA stack bundle must use the local Console image tag.');
  }
  const agent = join(scratch, 'agent.tar.gz');
  await verifyHash(agent, nativeAgentArtifact(manifest, selected).sha256, 'bundled native agent');
  return { manifest, files: { agent, images: join(scratch, 'images.tar') } };
}

/** Checks both hashes and the outer structure. Call stageNativeAgent before using images (including Docker load). */
export async function withNativeBundle<T>(archive: string, platform: string, runtimeDir: string,
  use: (manifest: NativeManifest, files: NativeBundleFiles) => T | Promise<T>): Promise<T> {
  const selected = nativePlatform(platform);
  const checksum = bundleChecksum(archive);
  await checkNativeExtractorHost();
  const scratch = nativeScratch(runtimeDir);
  try {
    const snapshot = join(scratch, 'bundle.tar.gz');
    const { manifest, files } = await trackProgress(async () => {
      await copyArchive(archive, snapshot);
      return unpackNativeBundle(snapshot, scratch, checksum, selected, archive);
    });
    return await use(manifest, files);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

async function publishedBundleChecksum(url: string, asset: string, request: typeof fetch) {
  const response = await request(`${url}.sha256`, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error(`Could not download ${asset}.sha256 (R2 HTTP ${response.status}).`);
  const reader = response.body.getReader();
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (text.length + value.length > 512) throw new Error(`Invalid checksum sidecar for ${asset}.`);
      text += Buffer.from(value).toString('latin1');
    }
  } finally { await reader.cancel().catch(() => {}); }
  const checksum = text.slice(0, 64);
  if (!rawHash.test(checksum) || text !== `${checksum}  ${asset}\n`) throw new Error(`Invalid checksum sidecar for ${asset}.`);
  return checksum;
}

async function downloadArchive(response: Response, destination: string, asset: string, signal: AbortSignal) {
  const body = response.body;
  if (!response.ok || !body) throw new Error(`Could not download ${asset} (R2 HTTP ${response.status}).`);
  const size = Number(response.headers.get('content-length'));
  // Fetch exposes decoded bytes; an encoded wire size can't be used for a percent.
  const encoding = response.headers.get('content-encoding');
  const total = Number.isSafeInteger(size) && size > 0 && (!encoding || encoding === 'identity') ? size : undefined;
  await trackProgress(async report => {
    let received = 0;
    report(received, total);
    const meter = new Transform({ transform(bytes: Buffer, _encoding, next) {
      received += bytes.length;
      report(received, total);
      next(null, bytes);
    } });
    await pipeline(body, meter, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
  });
}

export async function withNativeBundleDownload<T>(version: string, platform: string, runtimeDir: string,
  use: (manifest: NativeManifest, files: NativeBundleFiles) => T | Promise<T>, request: typeof fetch = fetch, base?: string): Promise<T> {
  const selected = nativePlatform(platform);
  const asset = nativeBundleAsset(version, selected);
  const url = releaseUrl('stack', version, asset, base);
  await checkNativeExtractorHost();
  const checksum = await publishedBundleChecksum(url, asset, request);
  const scratch = nativeScratch(runtimeDir);
  try {
    const snapshot = join(scratch, 'bundle.tar.gz');
    // Full stack bundles are several GB; unlike the checksum, allow a sizable download window.
    const signal = AbortSignal.timeout(30 * 60_000);
    const response = await request(url, { signal, redirect: 'error' });
    await downloadArchive(response, snapshot, asset, signal);
    progress('Verifying and unpacking the stack bundle');
    const { manifest, files } = await trackProgress(() => unpackNativeBundle(snapshot, scratch, checksum, selected, asset, version));
    return await use(manifest, files);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export async function withNativeAgentDownload<T>(manifest: NativeManifest, platform: string, runtimeDir: string,
  use: (archive: string) => T | Promise<T>, request: typeof fetch = fetch, base?: string): Promise<T> {
  if (manifest.platform !== undefined) throw new Error('Download requires a registry native release manifest.');
  const artifact = nativeAgentArtifact(manifest, nativePlatform(platform));
  await checkNativeExtractorHost();
  const scratch = nativeScratch(runtimeDir);
  try {
    const archive = join(scratch, artifact.asset);
    const signal = AbortSignal.timeout(180_000);
    const response = await request(releaseUrl('stack', manifest.version, artifact.asset, base), { signal, redirect: 'error' });
    await downloadArchive(response, archive, artifact.asset, signal);
    await verifyHash(archive, artifact.sha256, artifact.asset);
    return await use(archive);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/**
 * Verifies a private snapshot and publishes read-only modes without executing payload code.
 * In a caller-owned stack, the owner can change those modes; the seal is not protection from that account.
 */
export async function stageNativeAgent(manifest: NativeManifest, platform: string, archive: string,
  runtimeDir: string, uid: number, gid: number) {
  const selected = nativePlatform(platform);
  const host = hostNativePlatform();
  if (selected !== host) throw new Error(`Native release platform ${selected} does not match the host platform ${host}.`);
  if (![uid, gid].every(id => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff)) throw new Error('Invalid native runtime UID/GID.');
  const owner = process.geteuid?.();
  if (owner !== 0 && (uid !== owner || gid !== process.getegid?.())) {
    throw new Error('Unprivileged native publication requires the calling UID/GID.');
  }
  if (manifest.platform !== undefined && manifest.platform !== selected) throw new Error(`Native bundle platform does not match ${selected}.`);
  const artifact = nativeAgentArtifact(manifest, selected);
  const scratch = nativeScratch(runtimeDir);
  try {
    const snapshot = join(scratch, 'agent.tar.gz');
    await copyArchive(archive, snapshot);
    await verifyHash(snapshot, artifact.sha256, artifact.asset);
    const releases = join(runtimeDir, 'releases');
    if (!lstatSync(releases, { throwIfNoEntry: false })) {
      mkdirSync(releases, { mode: 0o755 });
      chmodSync(releases, 0o755); // The agent must be able to traverse this installer-managed directory even under umask 077.
    }
    const dir = lstatSync(releases);
    if (!dir.isDirectory() || dir.uid !== owner || (dir.mode & 0o022)) throw new Error(`Unsafe native releases directory: ${releases}`);
    const destination = join(releases, manifest.version);
    await runExtractor('publish', snapshot, join(scratch, 'payload'), destination,
      nativeAgentTarget(selected), String(uid), String(gid), artifact.sha256);
    return destination;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
