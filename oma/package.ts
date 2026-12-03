import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../oma-cli/src/docker';
import { bundledConsoleRef, darwinPlatforms, hostNativePlatform, imageRepository, linuxPlatforms, nativeAgentArtifact, nativeAgentAsset, nativeAgentTarget, nativeBundleAsset, nativeDockerPlatform, nativePlatform,
  parseNativeManifest, releaseUrl, sha256, versionArg, type NativePlatform } from '../oma-cli/src/release';
import { stackCamofoxImage } from './manifest';


const nativeManifest = 'oma-native-stack.json';

const [mode, value, destination, ...args] = Bun.argv.slice(2);
function invalid(): never {
  throw new Error('Use bun oma/package.ts registry|bundle-local|bundle-pair X.Y.Z OUT_DIR --agent-dir DIR or bundle NATIVE_STACK_JSON OUT_DIR [--agent-dir DIR]. Bundle modes accept [--platform OS/ARCH].');
}
if (!value || !destination || !['registry', 'bundle', 'bundle-local', 'bundle-pair'].includes(mode)) invalid();
let agentDir: string | undefined, bundlePlatform: NativePlatform | undefined;
for (let i = 0; i < args.length; i += 2) {
  const [flag, input] = [args[i], args[i + 1]];
  if (!input || input.startsWith('--')) invalid();
  if (flag === '--agent-dir' && !agentDir) agentDir = resolve(input);
  else if (flag === '--platform' && !bundlePlatform && mode !== 'registry') bundlePlatform = nativePlatform(input);
  else invalid();
}
const input = mode === 'bundle' ? readFileSync(value, 'utf8') : undefined;
if (input === undefined && !agentDir) throw new Error('Registry and local bundle packaging require --agent-dir DIR.');
const out = resolve(destination);
mkdirSync(out, { recursive: true });
const staged = mkdtempSync(join(out, '.oma-release-'));
const repo = `${imageRepository}/oma-console`;
const write = (name: string, content: string) => writeFileSync(join(staged, name), content);
const move = (name: string) => renameSync(join(staged, name), join(out, name));
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function registryImage(version: string) {
  const tag = `${repo}:v${version}`;
  const manifest = JSON.parse(run('docker', ['buildx', 'imagetools', 'inspect', tag, '--format', '{{json .Manifest}}'], true));
  const platforms = (manifest.manifests as { platform?: { os: string; architecture: string } }[] | undefined)
    ?.filter(entry => entry.platform?.os === 'linux').map(entry => entry.platform!.architecture) ?? [];
  if (!['amd64', 'arm64'].every(arch => platforms.includes(arch))) throw new Error(`${tag} must support linux/amd64 and linux/arm64.`);
  return { ref: `${repo}@${manifest.digest}` };
}

function bundleImage(ref: string, platform: string, origin?: string) {
  console.error(`==> Preparing console for offline ${platform}`);
  if (origin) run('docker', ['pull', '--platform', platform, origin]);
  const [id, arch] = run('docker', ['image', 'inspect', '--platform', platform, '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', origin ?? ref], true).trim().split(' ');
  if (arch !== platform) throw new Error(`Wrong local architecture for console: ${arch}`);
  if (origin && origin !== ref) run('docker', ['tag', origin, ref]);
  return { ref, id };
}

async function assembleBundle(version: string, platform: NativePlatform, payload: string) {
  const archive = nativeBundleAsset(version, platform);
  run('tar', ['-czf', join(staged, archive), '-C', payload, nativeManifest, '-C', staged, 'images.tar', '-C', payload, 'agent.tar.gz'],
    false, { ...process.env, COPYFILE_DISABLE: '1' });
  write(`${archive}.sha256`, `${await sha256(join(staged, archive))}  ${archive}\n`);
  return archive;
}

async function verifyAgent(archive: string, sidecar: string, asset: string, platform: NativePlatform, expected?: string) {
  const checksum = readFileSync(sidecar, 'utf8').replace(/\r?\n$/, '');
  const digest = checksum.slice(0, 64);
  if (!/^[a-f0-9]{64}$/.test(digest) || (checksum !== `${digest}  ${asset}` && checksum !== `${digest} *${asset}`)) {
    throw new Error(`Invalid SHA-256 sidecar for ${asset}.`);
  }
  if ((expected !== undefined && digest !== expected) || await sha256(archive) !== digest) throw new Error(`SHA-256 mismatch for ${asset}.`);
  // Read only the builder's fixed metadata member; do not unpack or run the payload.
  const { target } = JSON.parse(run('tar', ['-xOzf', archive, '--', './manifest.json'], true));
  const expectedTarget = nativeAgentTarget(platform);
  if (target !== expectedTarget) throw new Error(`Wrong native agent architecture in ${asset}: expected ${expectedTarget}.`);
  return { asset, sha256: digest };
}

function download(version: string, asset: string, path: string) {
  run('curl', ['-q', '--fail', '--silent', '--show-error', '--proto', '=https',
    '--retry', '2', '--output', path, releaseUrl('stack', version, asset)]);
}

async function packageNative() {
  if (mode === 'registry') {
    const version = versionArg(value);
    const verify = async (platform: NativePlatform) => {
      const asset = nativeAgentAsset(version, platform);
      const path = join(agentDir!, asset);
      return [platform, await verifyAgent(path, `${path}.sha256`, asset, platform)];
    };
    const [agent, darwinAgent] = await Promise.all([linuxPlatforms, darwinPlatforms].map(async platforms =>
      Object.fromEntries(await Promise.all(platforms.map(verify)))));
    const images = { console: registryImage(version), camofox: stackCamofoxImage };
    const metadata = json({ schema: 2, version, images, agent, darwinAgent });
    parseNativeManifest(metadata, 'registry', version);
    write(nativeManifest, metadata);
    move(nativeManifest);
    return;
  }

  const manifest = input === undefined ? undefined : parseNativeManifest(input, 'registry');
  const version = manifest?.version ?? versionArg(value);
  const platform = bundlePlatform ?? hostNativePlatform();
  const dockerPlatform = nativeDockerPlatform(platform);
  const paired = mode === 'bundle-pair';
  const platforms = paired ? [dockerPlatform, nativePlatform(dockerPlatform.replace('linux/', 'darwin/'))] : [platform];
  // Only reconstruction from a historical registry manifest uses the old tag.
  const ref = input === undefined ? bundledConsoleRef(version) : `${repo}:v${version}`;
  const archives = [];
  let exportedConsole: ReturnType<typeof bundleImage> | undefined;
  for (const target of platforms) {
    const asset = nativeAgentAsset(version, target);
    const selected = manifest && nativeAgentArtifact(manifest, target);
    const dir = join(staged, target.replace('/', '-'));
    mkdirSync(dir);
    const archive = join(dir, 'agent.tar.gz');
    const sidecar = join(dir, 'agent.tar.gz.sha256');
    if (agentDir) {
      copyFileSync(join(agentDir, asset), archive);
      copyFileSync(join(agentDir, `${asset}.sha256`), sidecar);
    } else {
      download(version, `${asset}.sha256`, sidecar);
      download(version, asset, archive);
    }
    const agent = { [target]: await verifyAgent(archive, sidecar, asset, target, selected?.sha256) };
    const consoleImage = exportedConsole ?? bundleImage(ref, dockerPlatform, manifest?.images.console.ref);
    const images = { console: consoleImage, camofox: manifest?.images.camofox ?? stackCamofoxImage };
    const metadata = json({ schema: 2, version, platform: target, images, agent });
    parseNativeManifest(metadata, 'bundle', version);
    writeFileSync(join(dir, nativeManifest), metadata);
    if (!exportedConsole) {
      console.error('==> Saving the console image to the offline bundle');
      run('docker', ['save', '--platform', dockerPlatform, '-o', join(staged, 'images.tar'), consoleImage.ref]);
      exportedConsole = consoleImage;
    }
    archives.push(await assembleBundle(version, target, dir));
    // Keep only one verified Agent snapshot on disk at a time.
    rmSync(dir, { recursive: true });
  }
  // Do not expose any outputs until every requested bundle is complete.
  for (const archive of archives) {
    move(archive);
    move(`${archive}.sha256`);
    console.log(join(out, archive));
  }
}

try {
  await packageNative();
} finally {
  rmSync(staged, { recursive: true, force: true });
}
