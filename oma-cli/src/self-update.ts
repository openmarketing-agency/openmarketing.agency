import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, copyFileSync, fstatSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cliAsset, extract, hostNativePlatform, releaseUrl, sha256 } from './release';

export const cliPath = '/usr/local/bin/oma';
export const cliHostPlatform = hostNativePlatform;
declare const OMA_COMPILED: boolean;
const systemEnv = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LC_ALL: 'C' };
const runSystem = (command: string, args: string[]) => spawnSync(command, args, {
  cwd: '/', env: systemEnv, encoding: 'utf8', timeout: 190_000, stdio: ['ignore', 'pipe', 'pipe'],
});

function safe(path: string, file = false) {
  const value = lstatSync(path, { throwIfNoEntry: false });
  if (!value || value.uid !== 0 || (value.mode & 0o022) || (file ? !value.isFile() : !value.isDirectory())) {
    throw new Error(`${path} must be a root-owned ${file ? 'regular file' : 'directory'}, not a symlink or writable by group or others.`);
  }
}

function requireRoot(command: string) {
  const platform = cliHostPlatform();
  if (process.getuid?.() !== 0 || process.geteuid?.() !== 0) {
    throw new Error(`Run ${command} as root on ${platform}.`);
  }
  if (typeof OMA_COMPILED === 'undefined' || !OMA_COMPILED) throw new Error('Use a compiled OMA CLI binary.');
}

function verifyExecutableVersion(stage: string, executable: string, version: string) {
  // Root never executes the downloaded binary. Permit traversal of this
  // root-owned stage only while an unprivileged, scrubbed version probe runs.
  chmodSync(stage, 0o711);
  try {
    const result = process.platform === 'darwin'
      ? runSystem('/usr/bin/sudo', ['-n', '-u', 'nobody', '--', executable, '--version'])
      : runSystem('/usr/sbin/runuser', ['-u', 'nobody', '--', executable, '--version']);
    if (result.error || result.status !== 0 || result.stdout.trim() !== version) {
      throw new Error('Downloaded CLI could not be verified as the requested release.');
    }
  } finally { chmodSync(stage, 0o700); }
}

export async function installCli() {
  requireRoot('sudo ./oma cli install');
  for (const directory of ['/usr', '/usr/local', dirname(cliPath)]) {
    if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory, { mode: 0o755 });
    safe(directory);
  }
  const stage = mkdtempSync(join(dirname(cliPath), '.oma-install-'));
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
      safe(cliPath, true);
      if ((lstatSync(cliPath).mode & 0o111) === 0o111 && await sha256(executable) === await sha256(cliPath)) return false;
      throw new Error(`${cliPath} already exists. Use sudo oma cli upgrade to update a managed binary.`);
    }
    chmodSync(executable, 0o755);
    linkSync(executable, cliPath);
  } finally { rmSync(stage, { force: true, recursive: true }); }
  return true;
}

export async function upgradeCli(version: string) {
  requireRoot('sudo oma cli upgrade');
  if (realpathSync(process.execPath) !== cliPath) throw new Error(`Install the CLI at ${cliPath} before upgrading it.`);
  for (const path of ['/usr', '/usr/local', dirname(cliPath), cliPath]) safe(path, path === cliPath);
  const asset = cliAsset(version, cliHostPlatform());
  const stage = mkdtempSync(join(dirname(cliPath), '.oma-upgrade-'));
  try {
    const download = (name: string) => {
      const path = join(stage, name);
      const result = runSystem('/usr/bin/curl', ['-q', '--proto', '=https', '-fsS', '--retry', '2', '--max-time', '180', releaseUrl('cli', version, name), '-o', path]);
      if (result.error || result.status !== 0) throw new Error(`Could not download ${name} from the OMA release registry.`);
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
    verifyExecutableVersion(stage, executable, version);
    console.error(`==> Replacing ${cliPath}`);
    renameSync(executable, cliPath);
  } finally {
    rmSync(stage, { force: true, recursive: true });
  }
}
