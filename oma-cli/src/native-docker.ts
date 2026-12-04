import { existsSync, lstatSync, realpathSync, statSync, type Stats } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { run } from './docker';

export const installedBaseEnv = {
  PATH: '/usr/local/bin:/usr/bin:/bin', HOME: process.geteuid?.() === 0 ? (process.platform === 'darwin' ? '/var/root' : '/root') : homedir(), LC_ALL: 'C',
};
export type NativeDockerPin = { binary: string; host: string };
export const dockerImagePlatform = (hostPlatform: string) => `linux/${hostPlatform.split('/')[1]}`;

const linuxDocker: NativeDockerPin = { binary: '/usr/bin/docker', host: 'unix:///var/run/docker.sock' };
const defaultMacDocker = '/usr/local/bin/docker';
const dockerDesktopBinary = '/Applications/Docker.app/Contents/Resources/bin/docker';
const homebrewPrefixes = ['/opt/homebrew', '/usr/local'];
const macAdminGid = 80;

type DockerPathInfo = Pick<Stats, 'uid' | 'gid' | 'mode' | 'isFile' | 'isDirectory' | 'isSymbolicLink'>;
type DockerPaths = { resolve(path: string): string; stat(path: string): DockerPathInfo };
const dockerPaths: DockerPaths = { resolve: realpathSync, stat: lstatSync };
function notTrusted() {
  return new Error('Installed macOS OMA requires Docker to be owned by the stack user or administrator and not publicly writable.');
}

export function trustedMacDocker(path: string, uid: number, paths = dockerPaths) {
  if (!isAbsolute(path)) throw new Error('OMA_DOCKER_BIN must be an absolute executable path.');
  const real = paths.resolve(path);
  const homebrewEntry = homebrewPrefixes.find(base => path === `${base}/bin/docker`);
  const cellar = `${homebrewEntry}/Cellar/docker/`;
  const prefix = uid !== 0 && homebrewEntry && real.startsWith(cellar) &&
    /^[^/]+\/bin\/docker$/.test(real.slice(cellar.length)) ? homebrewEntry : undefined;
  const desktop = uid !== 0 && real === dockerDesktopBinary;
  const trustedOwner = (entry: DockerPathInfo) => entry.uid === 0 || entry.uid === uid;
  const checkDirectories = (path: string) => {
    for (let current = path; ; current = dirname(current)) {
      const entry = paths.stat(current);
      // macOS allows administrators to manage apps in /Applications. The
      // Docker Desktop exception applies to this directory for caller-owned stacks.
      const desktopDirectory = desktop && current === '/Applications' && entry.uid === 0;
      const brewDirectory = prefix && (current === prefix || current.startsWith(`${prefix}/`));
      const adminWrite = (desktopDirectory || brewDirectory) && entry.gid === macAdminGid;
      if (!entry.isDirectory() || !trustedOwner(entry) || (entry.mode & (adminWrite ? 0o002 : 0o022))) throw notTrusted();
      if (current === '/') break;
    }
  };
  const executable = paths.stat(real);
  if (!executable.isFile() || !trustedOwner(executable) || (executable.mode & 0o022) || !(executable.mode & 0o111)) throw notTrusted();
  checkDirectories(dirname(real));
  if (homebrewEntry) {
    const link = paths.stat(path);
    if ((prefix && !link.isSymbolicLink()) || !trustedOwner(link)) throw notTrusted();
    checkDirectories(dirname(path));
  }
  // Save the standard Homebrew link so a formula upgrade doesn't strand the pin.
  return { binary: real, pin: prefix ? path : real };
}

const macDockerDiscovery = {
  locate: () => Bun.which('docker') ?? (existsSync('/opt/homebrew/bin/docker') ? '/opt/homebrew/bin/docker' : null),
  trust: trustedMacDocker,
  socket(binary: string, context?: string): string {
    const result = run(binary, ['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}', ...(context ? ['--', context] : [])], true, installedBaseEnv, 15_000);
    return JSON.parse(result);
  },
};

export function resolveMacDocker(pin: NativeDockerPin | undefined, env: NodeJS.ProcessEnv, uid: number, discovery = macDockerDiscovery) {
  const path = pin?.binary ?? (env.OMA_DOCKER_BIN || (uid === 0 ? null : discovery.locate()) || defaultMacDocker);
  let executable: ReturnType<typeof trustedMacDocker>;
  try { executable = discovery.trust(path, uid); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    throw new Error(`Docker executable not found at ${path}. Install the Docker CLI or select a trusted executable with OMA_DOCKER_BIN.`, { cause: error });
  }
  const host = pin?.host ?? (env.DOCKER_HOST || (uid === 0 ? linuxDocker.host : discovery.socket(executable.binary, env.DOCKER_CONTEXT)));
  if (typeof host !== 'string' || !host.startsWith('unix:///') || /[\x00\r\n]/.test(host)) {
    throw new Error('Installed OMA requires a local Unix Docker socket, not a remote Docker context.');
  }
  return { binary: executable.binary, pin: { binary: executable.pin, host } };
}

export function installedDocker(pin?: NativeDockerPin) {
  const mac = process.platform === 'darwin';
  const uid = process.geteuid!();
  const { binary, pin: dockerPin } = mac ? resolveMacDocker(pin, process.env, uid) : { binary: linuxDocker.binary, pin: linuxDocker };
  const { host } = dockerPin;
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
