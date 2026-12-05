/**
 * Start an installed stack when the host boots.
 *
 * Docker restarts the Console container by itself (`restart: unless-stopped`), but the
 * native supervisor, Agent and tunnel connector only start through `oma start`. Without
 * this service a reboot leaves a Console that loads while every agent feature fails.
 *
 * - Linux, user-owned stack: a systemd user unit, plus lingering so it starts at boot
 *   without a login session. User managers can't order on docker.service, so the
 *   hidden `_boot-start` command waits for the Docker engine itself.
 * - Linux, administrator-managed stack (root): a system unit after docker.service.
 * - macOS: a launchd LaunchAgent (at login, like Docker Desktop) or, for root, a
 *   LaunchDaemon (at boot).
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';

export type BootHost = {
  platform: NodeJS.Platform;
  uid: number;
  home: string;
  user: string;
  executable: string;
  /** Root of the filesystem for unit files; tests point it at a temporary directory. */
  root: string;
  command(binary: string, args: string[]): { status: number | null; stdout: string; stderr: string };
};

export const defaultBootHost = (): BootHost => ({
  platform: process.platform, uid: process.geteuid!(), home: homedir(), user: userInfo().username,
  executable: realpathSync(process.execPath), root: '/',
  command(binary, args) {
    const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 30_000, env: { ...process.env, LC_ALL: 'C' } });
    return { status: result.error ? null : result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  },
});

export const bootServiceId = (dir: string) => `oma-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;
const launchdLabel = (dir: string) => `agency.openmarketing.${bootServiceId(dir)}`;
const basePath = '/usr/local/bin:/usr/bin:/bin';

type Kind = 'systemd-user' | 'systemd-system' | 'launchd-agent' | 'launchd-daemon';
function kind(host: BootHost): Kind {
  if (host.platform === 'linux') return host.uid === 0 ? 'systemd-system' : 'systemd-user';
  if (host.platform === 'darwin') return host.uid === 0 ? 'launchd-daemon' : 'launchd-agent';
  throw new Error('Boot startup is supported on Linux (systemd) and macOS (launchd).');
}

function serviceFile(host: BootHost, dir: string): string {
  const at = (...parts: string[]) => join(host.root, ...parts);
  switch (kind(host)) {
    case 'systemd-user': return join(host.root, host.home, '.config/systemd/user', `${bootServiceId(dir)}.service`);
    case 'systemd-system': return at('etc/systemd/system', `${bootServiceId(dir)}.service`);
    case 'launchd-agent': return join(host.root, host.home, 'Library/LaunchAgents', `${launchdLabel(dir)}.plist`);
    case 'launchd-daemon': return at('Library/LaunchDaemons', `${launchdLabel(dir)}.plist`);
  }
}

/** Quote one systemd command-line word; `%` would otherwise expand as a specifier. */
const unitWord = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
const unitPath = (value: string) => value.replace(/%/g, '%%');
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function systemdUnit(dir: string, executable: string, system: boolean): string {
  return [
    '[Unit]',
    `Description=Open Marketing Agency stack (${unitPath(dir)})`,
    ...(system ? ['Wants=docker.service network-online.target', 'After=docker.service network-online.target'] : []),
    '',
    '[Service]',
    // `oma start` leaves its supervisor running in this unit's cgroup and returns.
    'Type=oneshot',
    'RemainAfterExit=yes',
    `WorkingDirectory=${unitPath(dir)}`,
    `Environment=PATH=${basePath}`,
    `ExecStart=${unitWord(executable)} _boot-start`,
    `ExecStop=${unitWord(executable)} stop`,
    'TimeoutStartSec=20min',
    'TimeoutStopSec=10min',
    '',
    '[Install]',
    `WantedBy=${system ? 'multi-user.target' : 'default.target'}`,
    '',
  ].join('\n');
}

export function launchdPlist(dir: string, executable: string): string {
  const log = join(dir, '.oma', 'boot.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${xml(launchdLabel(dir))}</string>
  <key>ProgramArguments</key><array><string>${xml(executable)}</string><string>_boot-start</string></array>
  <key>WorkingDirectory</key><string>${xml(dir)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${basePath}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`;
}

/** A boot job runs this binary unattended; root must not run one that others can replace. */
function requireTrustedExecutable(host: BootHost) {
  const owners = host.uid === 0 ? [0] : [0, host.uid];
  for (const path of [host.executable, dirname(host.executable)]) {
    const info = lstatSync(join(host.root, path));
    if (!owners.includes(info.uid) || (info.mode & 0o022)) {
      throw new Error(`Boot startup needs an oma executable and directory that only ${host.uid === 0 ? 'root' : 'you or root'} can modify: ${path}. Install it with oma cli install.`);
    }
  }
}

function systemctl(host: BootHost, args: string[]) {
  const user = kind(host) === 'systemd-user';
  const result = host.command('systemctl', [...(user ? ['--user'] : []), ...args]);
  if (result.status === null) throw new Error('systemctl is not available. Boot startup on Linux requires systemd.');
  return result;
}

function linger(host: BootHost): boolean {
  const result = host.command('loginctl', ['show-user', host.user, '--property=Linger', '--value']);
  return result.status === 0 && result.stdout.trim() === 'yes';
}

export type BootServiceStatus = {
  kind: Kind; file: string; installed: boolean; enabled: boolean;
  /** Linux user units only: whether they can start before anyone logs in. */
  startsBeforeLogin?: boolean;
};

export function bootServiceStatus(dir: string, host = defaultBootHost()): BootServiceStatus {
  const file = serviceFile(host, dir), installed = existsSync(file), service = kind(host);
  if (service.startsWith('launchd')) return { kind: service, file, installed, enabled: installed };
  const enabled = installed && systemctl(host, ['is-enabled', `${bootServiceId(dir)}.service`]).stdout.trim() === 'enabled';
  return { kind: service, file, installed, enabled, ...(service === 'systemd-user' ? { startsBeforeLogin: linger(host) } : {}) };
}

function writeServiceFile(file: string, content: string, mode: number) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o755 });
  const staged = `${file}.${process.pid}.tmp`;
  writeFileSync(staged, content, { mode, flag: 'wx' });
  renameSync(staged, file);
}

export function enableBootService(dir: string, host = defaultBootHost()): BootServiceStatus & { notes: string[] } {
  const service = kind(host), file = serviceFile(host, dir), notes: string[] = [];
  requireTrustedExecutable(host);
  if (service.startsWith('systemd') && !existsSync(join(host.root, 'run/systemd/system'))) {
    throw new Error('systemd is not running on this host. On WSL2, enable systemd in /etc/wsl.conf and restart WSL.');
  }
  const content = service.startsWith('systemd') ? systemdUnit(dir, host.executable, service === 'systemd-system') : launchdPlist(dir, host.executable);
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  if (previous !== content) writeServiceFile(file, content, 0o644);
  if (service.startsWith('systemd')) {
    for (const args of [['daemon-reload'], ['enable', `${bootServiceId(dir)}.service`]]) {
      const result = systemctl(host, args);
      if (result.status !== 0) {
        throw new Error(`systemctl ${args.join(' ')} failed${result.stderr.trim() ? `: ${result.stderr.trim()}` : ''}. ${service === 'systemd-user'
          ? 'Run this from a login session with a systemd user manager (not a bare su or sudo shell).' : ''}`.trim());
      }
    }
    if (service === 'systemd-user' && !linger(host)) {
      host.command('loginctl', ['enable-linger', host.user]);
      if (!linger(host)) notes.push(`Run sudo loginctl enable-linger ${host.user} so OMA starts at boot before you log in. Until then it starts at your first login.`);
    }
  } else if (service === 'launchd-agent') {
    notes.push('macOS starts OMA when you log in, after Docker Desktop or your Docker VM is running. Enable your Docker app\'s "start at login" setting.');
  }
  notes.push('The stack was not started or stopped now. It starts at the next boot.');
  return { ...bootServiceStatus(dir, host), notes };
}

export function disableBootService(dir: string, host = defaultBootHost()): BootServiceStatus {
  const service = kind(host), file = serviceFile(host, dir);
  if (service.startsWith('systemd')) {
    if (existsSync(file)) systemctl(host, ['disable', `${bootServiceId(dir)}.service`]);
    rmSync(file, { force: true });
    systemctl(host, ['daemon-reload']);
  } else {
    if (existsSync(file)) host.command('launchctl', ['bootout', service === 'launchd-daemon' ? 'system' : `gui/${host.uid}`, file]);
    rmSync(file, { force: true });
  }
  return bootServiceStatus(dir, host);
}

/** Wait for the pinned Docker engine, which may still be starting at boot. */
export async function waitForDocker(probe: () => boolean, { timeoutMs = 10 * 60_000, intervalMs = 3000,
  sleep = (ms: number): Promise<unknown> => Bun.sleep(ms), now = Date.now } = {}) {
  const deadline = now() + timeoutMs;
  while (!probe()) {
    if (now() >= deadline) throw new Error('Docker did not become available. OMA was not started.');
    await sleep(intervalMs);
  }
}
