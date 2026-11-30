import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, constants, createReadStream, createWriteStream, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';

import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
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
export const cliAsset = (version: string, arch: string) => `oma-cli-v${version}-linux-${arch}.tar.gz`;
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

async function indexedVersions(channel: Channel, request: typeof fetch, base?: string) {
  const response = await request(`${r2ReleaseBase(base)}/${releasePrefix[channel]}/releases.json`, {
    signal: AbortSignal.timeout(15_000), redirect: 'error', headers: { 'Cache-Control': 'no-cache' },
  });
  if (!response.ok) throw new Error(`Could not list OMA ${channel} releases (R2 HTTP ${response.status}).`);
  const index = await response.json();
  if (!Array.isArray(index?.versions) || !index.versions.every((v: unknown) => typeof v === 'string' && stableVersion.test(v))) {
    throw new Error(`Invalid OMA ${channel} release index in R2.`);
  }
  return [...new Set<string>(index.versions)].sort((a, b) => compare(b, a));
}

export async function cliVersions(arch: string, request: typeof fetch = fetch, base?: string) {
  if (arch !== 'amd64' && arch !== 'arm64') throw new Error(`Unsupported OMA CLI architecture: ${arch}.`);
  return indexedVersions('cli', request, base);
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
    const result = spawnSync('tar', ['-xOzf', archive, '--', member], { stdio: ['ignore', fd, 'inherit'] });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Could not extract ${member} from the OMA archive.`);
  } finally { closeSync(fd); }
}

export type NativePlatform = 'linux/amd64' | 'linux/arm64';
type NativeAgentArtifact = { asset: string; sha256: string };
export type NativeManifest = {
  schema: 2;
  version: string;
  platform?: NativePlatform;
  images: { console: Image; camofox: string };
  agent: Partial<Record<NativePlatform, NativeAgentArtifact>>;
};
const nativePlatforms: readonly NativePlatform[] = ['linux/amd64', 'linux/arm64'];
const nativeMetadata = 'oma-native-stack.json';
const rawHash = /^[a-f0-9]{64}$/;

function nativePlatform(value: unknown): NativePlatform {
  if (value === 'linux/amd64' || value === 'linux/arm64') return value;
  throw new Error('Invalid OMA native release platform; expected linux/amd64 or linux/arm64.');
}

export function nativeAgentAsset(version: string, platform: string) {
  return `oma-agent-v${versionArg(version)}-${nativePlatform(platform).replace('/', '-')}.tar.gz`;
}

function agentArtifact(manifest: NativeManifest, platform: NativePlatform) {
  const artifact = manifest.agent?.[platform];
  if (artifact?.asset !== nativeAgentAsset(manifest.version, platform)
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
  if ((source === 'bundle' && !platform) || (source === 'registry' && platform)
      || !exactKeys(value.agent, platform ? [platform] : nativePlatforms)) {
    throw new Error('Invalid platform selection in OMA native release manifest.');
  }
  for (const arch of platform ? [platform] : nativePlatforms) agentArtifact(value, arch);
  const consoleImage = value.images?.console;
  const repo = `${imageRepository}/oma-console`;
  if (!exactKeys(value.images, ['console', 'camofox']) || typeof consoleImage?.ref !== 'string' || (platform
    ? consoleImage.ref !== `${repo}:v${value.version}` || typeof consoleImage.id !== 'string' || !hash.test(consoleImage.id)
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

export async function nativeVersions(platform: string, request: typeof fetch = fetch, base?: string) {
  nativePlatform(platform);
  return indexedVersions('stack', request, base);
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
  // Never let a managed path resolve through a link or an agent-writable parent.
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

function runExtractor(...args: string[]) {
  const admin = process.platform === 'linux' && process.geteuid?.() === 0;
  const result = spawnSync(admin ? '/usr/bin/python3' : 'python3', ['-I', '-S', '-B', '-c', extractor, ...args], {
    cwd: '/', encoding: 'utf8', env: { PATH: admin ? '/usr/bin:/bin' : process.env.PATH, LC_ALL: 'C.UTF-8' },
  });
  if (result.error || result.status !== 0) {
    throw new Error(result.stderr?.trim() || 'OMA native release extraction requires host Python 3.12 or newer.');
  }
}

export type NativeBundleFiles = { agent: string; images: string };

/** Checks both hashes and the outer structure. Call stageNativeAgent before using images (including Docker load). */
export async function withNativeBundle<T>(archive: string, platform: string, runtimeDir: string,
  use: (manifest: NativeManifest, files: NativeBundleFiles) => T | Promise<T>): Promise<T> {
  const selected = nativePlatform(platform);
  const checksum = bundleChecksum(archive);
  const scratch = nativeScratch(runtimeDir);
  try {
    const snapshot = join(scratch, 'bundle.tar.gz');
    await copyArchive(archive, snapshot);
    await verifyHash(snapshot, checksum, archive);
    runExtractor('bundle', snapshot, scratch);
    rmSync(snapshot); // Agent staging uses the verified inner archive, not the outer copy.
    const manifest = parseNativeManifest(readFileSync(join(scratch, nativeMetadata), 'utf8'), 'bundle');
    if (manifest.platform !== selected) throw new Error(`Native bundle platform ${manifest.platform} does not match ${selected}.`);
    const agent = join(scratch, 'agent.tar.gz');
    await verifyHash(agent, agentArtifact(manifest, selected).sha256, 'bundled native agent');
    return await use(manifest, { agent, images: join(scratch, 'images.tar') });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export async function withNativeAgentDownload<T>(manifest: NativeManifest, platform: string, runtimeDir: string,
  use: (archive: string) => T | Promise<T>, request: typeof fetch = fetch, base?: string): Promise<T> {
  if (manifest.platform !== undefined) throw new Error('Download requires a registry native release manifest.');
  const artifact = agentArtifact(manifest, nativePlatform(platform));
  const scratch = nativeScratch(runtimeDir);
  try {
    const archive = join(scratch, artifact.asset);
    const response = await request(releaseUrl('stack', manifest.version, artifact.asset, base), { signal: AbortSignal.timeout(180_000), redirect: 'error' });
    if (!response.ok || !response.body) throw new Error(`Could not download ${artifact.asset} (R2 HTTP ${response.status}).`);
    await pipeline(response.body, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
    await verifyHash(archive, artifact.sha256, artifact.asset);
    return await use(archive);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** Verifies the agent again on a private snapshot and returns the sealed release path. Never executes payload code. */
export async function stageNativeAgent(manifest: NativeManifest, platform: string, archive: string,
  runtimeDir: string, uid: number, gid: number) {
  const selected = nativePlatform(platform);
  const host = `linux/${process.arch === 'x64' ? 'amd64' : process.arch}`;
  if (process.platform !== 'linux' || process.geteuid?.() !== 0 || selected !== host) {
    throw new Error(`Native publication requires root on the selected Linux host platform (${selected}).`);
  }
  if (![uid, gid].every(id => Number.isSafeInteger(id) && id > 0 && id < 0xffffffff)) throw new Error('Invalid native runtime UID/GID.');
  if (manifest.platform !== undefined && manifest.platform !== selected) throw new Error(`Native bundle platform does not match ${selected}.`);
  const artifact = agentArtifact(manifest, selected);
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
    if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o022)) throw new Error(`Unsafe native releases directory: ${releases}`);
    const destination = join(releases, manifest.version);
    runExtractor('publish', snapshot, join(scratch, 'payload'), destination,
      selected === 'linux/amd64' ? 'linux-x64' : 'linux-arm64', String(uid), String(gid), artifact.sha256);
    return destination;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
