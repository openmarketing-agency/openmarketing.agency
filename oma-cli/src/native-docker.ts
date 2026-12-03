import { lstatSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { run } from './docker';

export const installedBaseEnv = {
  PATH: '/usr/local/bin:/usr/bin:/bin', HOME: process.geteuid?.() === 0 ? (process.platform === 'darwin' ? '/var/root' : '/root') : homedir(), LC_ALL: 'C',
};
export type NativeDockerPin = { binary: string; host: string };
export const dockerImagePlatform = (hostPlatform: string) => `linux/${hostPlatform.split('/')[1]}`;

const linuxDocker: NativeDockerPin = { binary: '/usr/bin/docker', host: 'unix:///var/run/docker.sock' };

function trustedExecutable(path: string, uid: number) {
  if (!isAbsolute(path)) throw new Error('OMA_DOCKER_BIN must be an absolute executable path.');
  const real = realpathSync(path);
  for (let current = real; ; current = dirname(current)) {
    const info = lstatSync(current);
    if (![0, uid].includes(info.uid) || (info.mode & 0o022) || (current === real ? !info.isFile() || !(info.mode & 0o111) : !info.isDirectory())) {
      throw new Error('Installed macOS OMA requires Docker to be owned by the stack user or administrator and not publicly writable.');
    }
    if (current === '/') break;
  }
  return real;
}

export function installedDocker(pin?: NativeDockerPin) {
  const mac = process.platform === 'darwin';
  const uid = process.geteuid!();
  const selected = mac ? pin ?? { binary: process.env.OMA_DOCKER_BIN || '/usr/local/bin/docker',
    host: process.env.DOCKER_HOST || 'unix:///var/run/docker.sock' } : linuxDocker;
  const { host } = selected;
  if (!host.startsWith('unix:///') || host.includes('\n') || host.includes('\r')) {
    throw new Error('Installed OMA requires a local Unix Docker socket, not a remote Docker context.');
  }
  const binary = mac ? trustedExecutable(selected.binary, uid) : selected.binary;
  const dockerPin = { binary, host };
  const env = { ...installedBaseEnv, DOCKER_HOST: host };
  const command = (args: string[], extra: NodeJS.ProcessEnv = {}) => run(binary, args, true, { ...env, ...extra });
  const probe = (args: string[]) => run(binary, args, true, env, 15_000);
  function verify(imagePlatform: string) {
    if (!mac && ((process.env.DOCKER_HOST && !['unix:///var/run/docker.sock', 'unix:///run/docker.sock'].includes(process.env.DOCKER_HOST)) ||
      (process.env.DOCKER_CONTEXT && process.env.DOCKER_CONTEXT !== 'default'))) {
      throw new Error('Native OMA requires the local rootful Docker socket, not a remote or rootless context.');
    }
    const socketPath = host.slice('unix://'.length);
    const socket = statSync(socketPath, { throwIfNoEntry: false });
    if (!socket?.isSocket()) {
      const issue = socket ? 'Not a Docker socket' : 'Docker socket not found';
      const help = mac
        ? 'Install Docker if needed, start your local Docker VM, and make sure its Unix socket is available at this path.'
        : 'Install Docker if needed. On systemd hosts, run `sudo systemctl start docker`. Verify with `sudo docker info` and `sudo docker compose version`.';
      throw new Error(`${issue} at ${socketPath}. OMA requires a running local Docker Engine with Compose v2 and does not install Docker. ${help}`);
    }
    let server: string;
    try { server = probe(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']).trim(); }
    catch (error) {
      if (uid !== 0 && /permission denied|EACCES/i.test(error instanceof Error ? error.message : '')) {
        throw new Error(`Your account (UID ${uid}) does not have permission to access Docker at ${host}. Ask an administrator to grant access, then verify with \`docker info\` without sudo.`, { cause: error });
      }
      throw error;
    }
    if (server !== imagePlatform ||
      /rootless/.test(probe(['info', '--format', '{{json .SecurityOptions}}']))) {
      throw new Error(`Installed OMA requires a local rootful Docker engine on ${imagePlatform}.`);
    }
    if (mac && !(Number(probe(['version', '--format', '{{.Server.Version}}']).split('.')[0]) >= 28)) {
      throw new Error('Installed macOS OMA needs Docker Engine 28 or later for loopback port publishing.');
    }
    probe(['compose', 'version']);
  }
  return { pin: dockerPin, binary, env, command, verify };
}
