import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installedDocker, type NativeDockerPin } from './native-docker';
import { installedNative } from './native-stack';

type Docker = { binary: string; env: NodeJS.ProcessEnv };
const script = '/app/.owner-bootstrap/scripts/owner-bootstrap.js';
const prefix = 'oma-owner-bootstrap-v1:';

// Docker exec uses a pipe, never a TTY. Retain only the private protocol reply,
// and discard Docker/Node diagnostics rather than risking a credential in an error.
function dockerCommand(docker: Docker, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const failure = () => reject(new Error('Could not run private Console owner bootstrap. Start the installed Console and verify its image supports owner bootstrap.'));
    try {
      const child = execFile(docker.binary, args, {
        cwd: '/', env: docker.env, timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 4096, encoding: 'utf8',
      }, (error, stdout) => error ? failure() : resolve(stdout));
      child.stdin?.on('error', failure);
      child.stdin?.end(input);
    } catch { failure(); }
  });
}

export function consoleOwnerBootstrap(dir: string, docker: Docker) {
  const project = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  async function execute(action: 'status' | 'register', input?: string) {
    // Filter on Compose ownership, not a mutable container name or an HTTP port.
    // Use the full immutable container ID for exec, so replacement fails closed.
    const id = (await dockerCommand(docker, ['ps', '--quiet', '--no-trunc',
      '--filter', `label=com.docker.compose.project=oma-native-${project}`,
      '--filter', 'label=com.docker.compose.service=console', '--filter', 'label=com.docker.compose.oneoff=False',
      '--filter', `label=com.docker.compose.project.config_files=${join(dir, '.oma', 'compose.native.yaml')}`,
    ])).trim();
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Private owner bootstrap requires exactly one running Console for this installation.');
    return dockerCommand(docker, ['exec', ...(action === 'register' ? ['-i'] : []), id, 'node', script, action], input);
  }
  return {
    async registerOwner(email: string, password: string): Promise<void> {
      const input = JSON.stringify({ email, password });
      if (Buffer.byteLength(input) > 4096) throw new Error('Owner registration input is too large.');
      switch (await execute('register', input)) {
        case `${prefix}registered\n`: return;
        case `${prefix}already-registered\n`: throw new Error('This Console installation already has an owner.');
        case `${prefix}invalid-input\n`: throw new Error('Enter a valid email and a password of 8 to 128 characters.');
        default: throw new Error('Private Console owner bootstrap returned an unexpected reply.');
      }
    },
    async hasInstallationOwner(): Promise<boolean> {
      switch (await execute('status')) {
        case `${prefix}ready\n`: return true;
        case `${prefix}empty\n`: return false;
        default: throw new Error('Private Console owner bootstrap returned an unexpected reply.');
      }
    },
  };
}

function pinnedMacDocker(oma: string): NativeDockerPin {
  // Unlike other native commands, never fall back to an ambient Docker socket
  // from sudo's environment when sending a password to the installed Console.
  const fd = openSync(join(oma, 'native-install.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== 0 || info.nlink !== 1 || (info.mode & 0o077) || info.size > 128 * 1024) {
      throw new Error('Expected a private, administrator-owned OMA install pin.');
    }
    const { schema, docker } = JSON.parse(readFileSync(fd, 'utf8'));
    if (schema !== 1 || typeof docker?.binary !== 'string' || typeof docker.host !== 'string') {
      throw new Error('Owner bootstrap requires a pinned local Docker engine.');
    }
    return docker;
  } finally { closeSync(fd); }
}

function installation(directory: string) {
  if (process.geteuid?.() !== 0) throw new Error('Run private Console owner commands as an administrator (sudo).');
  const dir = realpathSync(directory);
  const oma = join(dir, '.oma');
  const entry = lstatSync(oma, { throwIfNoEntry: false });
  if (!entry?.isDirectory() || entry.uid !== 0 || (entry.mode & 0o022) || !installedNative(oma)) {
    throw new Error('Private owner bootstrap requires a protected native OMA installation in this directory.');
  }
  return consoleOwnerBootstrap(dir, installedDocker(process.platform === 'darwin' ? pinnedMacDocker(oma) : undefined));
}

export async function registerOwner(email: string, password: string, directory = process.cwd()): Promise<void> {
  await installation(directory).registerOwner(email, password);
}

export async function hasInstallationOwner(directory = process.cwd()): Promise<boolean> {
  return installation(directory).hasInstallationOwner();
}
