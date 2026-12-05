import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hostingTarget, requireHostingInstallation } from './hosting-command';
import { composeFileName, composeProject } from './checkout-runtime';

type Docker = { binary: string; env: NodeJS.ProcessEnv };
const script = '/app/.owner-bootstrap/scripts/owner-bootstrap.js';
const prefix = 'oma-owner-bootstrap-v1:';
const passwordRule = 'a password of at least 10 characters and no more than 72 bytes, with an uppercase letter, a lowercase letter, a number and a symbol.';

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

export function consoleOwnerBootstrap(dir: string, docker: Docker, kind: 'installed' | 'dev' = 'installed') {
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  const project = composeProject(`oma-${id}`, kind === 'dev');
  const compose = composeFileName(kind === 'dev');
  async function execute(action: 'status' | 'register' | 'reset-password', input?: string) {
    // Filter on Compose ownership, not a mutable container name or an HTTP port.
    // Use the full immutable container ID for exec, so replacement fails closed.
    const id = (await dockerCommand(docker, ['ps', '--quiet', '--no-trunc',
      '--filter', `label=com.docker.compose.project=${project}`,
      '--filter', 'label=com.docker.compose.service=console', '--filter', 'label=com.docker.compose.oneoff=False',
      '--filter', `label=com.docker.compose.project.config_files=${join(dir, '.oma', compose)}`,
    ])).trim();
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Private owner bootstrap requires exactly one running Console for this installation.');
    return dockerCommand(docker, ['exec', ...(action === 'status' ? [] : ['-i']), id, 'node', script, action], input);
  }
  return {
    async registerOwner(email: string, password: string): Promise<void> {
      const input = JSON.stringify({ email, password });
      if (Buffer.byteLength(input) > 4096) throw new Error('Owner registration input is too large.');
      switch (await execute('register', input)) {
        case `${prefix}registered\n`: return;
        case `${prefix}already-registered\n`: throw new Error('This Console installation already has an owner.');
        case `${prefix}invalid-input\n`: throw new Error(`Enter a valid email and ${passwordRule}`);
        default: throw new Error('Private Console owner bootstrap returned an unexpected reply.');
      }
    },
    async resetOwnerPassword(password: string): Promise<void> {
      const input = JSON.stringify({ password });
      if (Buffer.byteLength(input) > 4096) throw new Error('Owner password input is too large.');
      switch (await execute('reset-password', input)) {
        case `${prefix}password-reset\n`: return;
        case `${prefix}no-owner\n`: throw new Error('This Console installation has no owner yet. Use oma register.');
        case `${prefix}invalid-input\n`: throw new Error(`Enter ${passwordRule}`);
        default: throw new Error('Private Console owner bootstrap returned an unexpected reply. The Console image may predate password reset; upgrade OMA first.');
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

function requirePrivateMacDockerPin(oma: string) {
  // Never send a password to a Docker backend chosen from the ambient environment.
  const fd = openSync(join(oma, 'native-install.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o077) || info.size > 128 * 1024) {
      throw new Error('Expected a private OMA install pin owned by the stack operator.');
    }
    const { schema, docker } = JSON.parse(readFileSync(fd, 'utf8'));
    if (schema !== 1 || typeof docker?.binary !== 'string' || typeof docker.host !== 'string') {
      throw new Error('Owner bootstrap requires a pinned local Docker engine.');
    }
  } finally { closeSync(fd); }
}

async function installation(directory: string) {
  const { dir, oma, kind } = requireHostingInstallation(realpathSync(directory));
  if (process.platform === 'darwin') requirePrivateMacDockerPin(oma);
  const { docker } = await hostingTarget(dir);
  if (!docker.dockerBinary || !docker.dockerEnv) throw new Error('Owner bootstrap requires a pinned local Docker engine.');
  return consoleOwnerBootstrap(dir, { binary: docker.dockerBinary, env: docker.dockerEnv }, kind);
}

export async function registerOwner(email: string, password: string, directory = process.cwd()): Promise<void> {
  await (await installation(directory)).registerOwner(email, password);
}

export async function resetOwnerPassword(password: string, directory = process.cwd()): Promise<void> {
  await (await installation(directory)).resetOwnerPassword(password);
}

export async function hasInstallationOwner(directory = process.cwd()): Promise<boolean> {
  return (await installation(directory)).hasInstallationOwner();
}
