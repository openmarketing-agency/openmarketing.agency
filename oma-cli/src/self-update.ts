import { chmodSync, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from './docker';
import { cliAsset, extract, releaseUrl, sha256 } from './release';

export const cliPath = '/usr/local/bin/oma';
export const cliArch = process.arch === 'x64' ? 'amd64' : process.arch;
declare const OMA_COMPILED: boolean;

function safe(path: string, file = false) {
  const value = lstatSync(path, { throwIfNoEntry: false });
  if (!value || value.uid !== 0 || (value.mode & 0o022) || (file ? !value.isFile() : !value.isDirectory())) {
    throw new Error(`${path} must be a root-owned ${file ? 'regular file' : 'directory'}, not a symlink or writable by group or others.`);
  }
}

function requireLinuxRoot(command: string) {
  if (process.platform !== 'linux' || !['amd64', 'arm64'].includes(cliArch) || process.getuid?.() !== 0) {
    throw new Error(`Run ${command} as root on x86-64 or ARM64 Linux.`);
  }
  if (typeof OMA_COMPILED === 'undefined' || !OMA_COMPILED) throw new Error('Use a compiled OMA CLI binary.');
}

export async function installCli() {
  requireLinuxRoot('sudo ./oma cli install');
  for (const directory of ['/usr', '/usr/local', dirname(cliPath)]) {
    if (!lstatSync(directory, { throwIfNoEntry: false })) mkdirSync(directory, { mode: 0o755 });
    safe(directory);
  }
  const source = '/proc/self/exe';
  if (lstatSync(cliPath, { throwIfNoEntry: false })) {
    safe(cliPath, true);
    if ((lstatSync(cliPath).mode & 0o111) === 0o111 && await sha256(source) === await sha256(cliPath)) return false;
    throw new Error(`${cliPath} already exists. Use sudo oma cli upgrade to update a managed binary.`);
  }
  const stage = mkdtempSync(join(dirname(cliPath), '.oma-install-'));
  try {
    const executable = join(stage, 'oma');
    copyFileSync(source, executable);
    chmodSync(executable, 0o755);
    linkSync(executable, cliPath);
  } finally { rmSync(stage, { force: true, recursive: true }); }
  return true;
}

export async function upgradeCli(version: string) {
  requireLinuxRoot('sudo oma cli upgrade');
  if (realpathSync(process.execPath) !== cliPath) throw new Error(`Install the CLI at ${cliPath} before upgrading it.`);
  for (const path of ['/usr', '/usr/local', dirname(cliPath), cliPath]) safe(path, path === cliPath);
  const asset = cliAsset(version, cliArch);
  const downloads = mkdtempSync(join(tmpdir(), 'oma-cli-release-'));
  const stage = mkdtempSync(join(dirname(cliPath), '.oma-upgrade-'));
  try {
    const download = (name: string) => {
      const path = join(downloads, name);
      run('curl', ['--proto', '=https', '--proto-redir', '=https', '-fsSL', '--retry', '2', '--max-time', '180', releaseUrl('cli', version, name), '-o', path]);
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
    if (run(executable, ['--version'], true).trim() !== version) throw new Error('Downloaded CLI version does not match the release.');
    console.error(`==> Replacing ${cliPath}`);
    renameSync(executable, cliPath);
  } finally {
    rmSync(stage, { force: true, recursive: true });
    rmSync(downloads, { force: true, recursive: true });
  }
}
