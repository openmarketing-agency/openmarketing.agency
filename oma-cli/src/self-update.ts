import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, copyFileSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { cliAsset, extract, hostNativePlatform, releaseUrl, sha256 } from './release';

export const cliHostPlatform = hostNativePlatform;
declare const OMA_COMPILED: boolean;
const systemEnv = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LC_ALL: 'C' };
const runSystem = (command: string, args: string[]) => spawnSync(command, args, {
  cwd: '/', env: systemEnv, encoding: 'utf8', timeout: 190_000, stdio: ['ignore', 'pipe', 'pipe'],
});

function safe(path: string, owner: number, file = false) {
  const value = lstatSync(path, { throwIfNoEntry: false });
  if (!value || value.uid !== owner || (value.mode & 0o022) || (file ? !value.isFile() : !value.isDirectory())) {
    throw new Error(`${path} must be a ${file ? 'regular file' : 'directory'} owned by the current user, not a symlink or writable by group or others.`);
  }
}

function userInstallPath(command: string, create = false) {
  cliHostPlatform();
  const uid = process.getuid?.();
  if (!uid || process.geteuid?.() !== uid) {
    throw new Error(`Run ${command} as your regular user, without sudo.`);
  }
  if (typeof OMA_COMPILED === 'undefined' || !OMA_COMPILED) throw new Error('Use a compiled OMA CLI binary.');
  const home = homedir();
  if (!isAbsolute(home)) throw new Error('OMA CLI installation requires an absolute home directory.');
  const physicalHome = realpathSync(home);
  safe(physicalHome, uid);
  const local = join(physicalHome, '.local'), bin = join(local, 'bin');
  for (const directory of [local, bin]) {
    if (!lstatSync(directory, { throwIfNoEntry: false })) {
      if (!create) throw new Error('Install the CLI at ~/.local/bin/oma before upgrading it. Run ./oma cli install without sudo.');
      try { mkdirSync(directory, { mode: 0o755 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    safe(directory, uid);
  }
  return { uid, bin, executable: join(bin, 'oma'), pathBin: join(home, '.local', 'bin') };
}

function showPathHint(bin: string, pathBin: string) {
  const entries = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(entry => resolve(entry));
  if (entries.includes(bin) || entries.includes(pathBin)) return;
  console.error(`Add ~/.local/bin to PATH if needed. For Bash or Zsh, add to your shell startup file:\n  export PATH="$HOME/.local/bin:$PATH"`);
}

export async function installCli() {
  const { uid, bin, executable: cliPath, pathBin } = userInstallPath('./oma cli install', true);
  const stage = mkdtempSync(join(bin, '.oma-install-'));
  try {
    const executable = join(stage, 'oma');
    if (process.platform === 'linux') copyFileSync('/proc/self/exe', executable);
    else {
      // Darwin has no /proc/self/exe. Open once and refuse a symlink or a
      // non-regular replacement of the explicitly launched executable.
      const fd = openSync(process.execPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!fstatSync(fd).isFile()) throw new Error('The compiled OMA executable must be a regular file.');
        writeFileSync(executable, readFileSync(fd), { flag: 'wx', mode: 0o600 });
      } finally { closeSync(fd); }
    }
    if (lstatSync(cliPath, { throwIfNoEntry: false })) {
      safe(cliPath, uid, true);
      if ((lstatSync(cliPath).mode & 0o111) === 0o111 && await sha256(executable) === await sha256(cliPath)) {
        showPathHint(bin, pathBin);
        return { changed: false, executable: cliPath };
      }
      throw new Error(`${cliPath} already exists. Use oma cli upgrade to update a managed binary.`);
    }
    chmodSync(executable, 0o755);
    linkSync(executable, cliPath);
  } finally { rmSync(stage, { force: true, recursive: true }); }
  showPathHint(bin, pathBin);
  return { changed: true, executable: cliPath };
}

export function managedCliForUpgrade() {
  const { uid, bin, executable: cliPath } = userInstallPath('oma cli upgrade');
  if (realpathSync(process.execPath) !== cliPath) throw new Error(`Run ${cliPath} cli upgrade, or install it first with ./oma cli install.`);
  safe(cliPath, uid, true);
  return { bin, cliPath };
}

function downloadCliReleaseFile(url: string, path: string, name: string) {
  const result = runSystem('/usr/bin/curl', ['-q', '--proto', '=https', '-fsS', '--retry', '2', '--max-time', '180', url, '-o', path]);
  if (result.error || result.status !== 0) throw new Error(`Could not download ${name} from the OMA release registry.`);
}

export async function upgradeCli(version: string, downloadFile = downloadCliReleaseFile) {
  const { bin, cliPath } = managedCliForUpgrade();
  const asset = cliAsset(version, cliHostPlatform());
  const stage = mkdtempSync(join(bin, '.oma-upgrade-'));
  try {
    const download = (name: string) => {
      const path = join(stage, name);
      downloadFile(releaseUrl('cli', version, name), path, name);
      return path;
    };
    console.error(`==> Downloading oma-cli ${version}`);
    const archive = download(asset);
    const entries = readFileSync(download('SHA256SUMS'), 'utf8').split(/\r?\n/)
      .map(line => /^([a-f0-9]{64}) [ *](.+)$/.exec(line)).filter(entry => entry?.[2] === asset);
    if (entries.length !== 1 || entries[0]?.[1] !== await sha256(archive)) throw new Error(`SHA-256 verification failed for ${asset}.`);
    const executable = join(stage, 'oma');
    extract(archive, 'oma', executable);
    chmodSync(executable, 0o755);
    // This command refuses root; the staged candidate executes only as the caller.
    const result = runSystem(executable, ['--version']);
    if (result.error || result.status !== 0 || result.stdout.trim() !== version) {
      throw new Error('Downloaded CLI could not be verified as the requested release.');
    }
    console.error(`==> Replacing ${cliPath}`);
    renameSync(executable, cliPath);
  } finally {
    rmSync(stage, { force: true, recursive: true });
  }
}
