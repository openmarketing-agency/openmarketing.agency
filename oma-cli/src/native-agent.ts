import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, chownSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, mkdirSync,
  mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import type { createForegroundSupervisor } from './foreground-supervisor';
import type { RecoveryAuthorization } from './catalog-health';
import { incidentTaskId, type Incident } from './incidents';
import type { AgentWorkerState } from './native-supervisor';
import type { NativeDockerPin } from './native-docker';
import { validateInstallationDirectory, validateStackProjectDirectory } from './installation-directory';
import { signalOwnedGroup, waitForOwnedGroup } from './owned-process-group';
import { operationLockDescriptors } from './file-lock';
// @ts-ignore Bun embeds the Python source; TypeScript only knows the YAML text declaration.
import bootstrapSource from '../runtime/bootstrap.py' with { type: 'text' };

export interface NativeAgentIdentity { uid: number; gid: number }
interface CommandBudget { timeout?: number; signal?: AbortSignal }
interface CommandOptions extends CommandBudget {
  cwd?: string; env?: Record<string, string>; stdin?: string; lockFd?: number; onReady?: () => void;
}
interface CommandResult { code: number; stdout: string; stderr?: string }
export type NativeAgentRunner = (argv: readonly [string, ...string[]], options?: CommandOptions) => Promise<CommandResult>;

const baseEnv = { PATH: '/usr/bin:/bin', LANG: 'C' };
const run: NativeAgentRunner = async (argv, options = {}) => {
  const stopGroup = options.lockFd === undefined ? undefined : options.signal;
  stopGroup?.throwIfAborted();
  // Fixed executable, explicit environment, and only the checkout lock is inherited when supplied.
  const child = spawn(argv[0], argv.slice(1), {
    cwd: options.cwd, env: { ...baseEnv, ...options.env },
    stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe',
      ...operationLockDescriptors(), ...(options.lockFd === undefined ? [] : [options.lockFd])],
    timeout: options.timeout ?? 30_000, detached: Boolean(stopGroup), signal: stopGroup ? undefined : options.signal, killSignal: 'SIGKILL',
  });
  const output = { stdout: '', stderr: '' };
  let overflow = false;
  let onReady = options.onReady;
  for (const channel of ['stdout', 'stderr'] as const) {
    child[channel]?.setEncoding('utf8').on('data', (chunk: string) => {
      if (overflow) return;
      if (Buffer.byteLength(output[channel]) + Buffer.byteLength(chunk) > 16_384) {
        overflow = true;
        child.kill('SIGKILL');
      } else output[channel] += chunk;
      if (onReady && channel === 'stdout' && output.stdout.includes('\n')) {
        const ready = onReady;
        onReady = undefined;
        try {
          if (output.stdout === 'ready\n' && !overflow && !options.signal?.aborted && child.exitCode === null && child.signalCode === null) ready();
        } finally { child.stdin?.end(); }
      }
    });
  }
  child.stdin?.on('error', () => { /* early helper exit is reported by its status */ });
  if (onReady) child.stdin?.write(options.stdin ?? ''); // EOF releases the broker's board lock.
  else child.stdin?.end(options.stdin);
  const stop = () => { signalOwnedGroup(child, 'SIGTERM'); };
  stopGroup?.addEventListener('abort', stop, { once: true });
  try {
    return await new Promise<CommandResult>(resolve => {
      child.on('error', () => resolve({ code: -1, stdout: '' }));
      child.on('close', code => resolve(overflow ? { code: -1, stdout: '' } : { code: code ?? -1, ...output }));
    });
  } finally {
    stopGroup?.removeEventListener('abort', stop);
    if (stopGroup?.aborted) await waitForOwnedGroup(child);
  }
};

const validId = (id: number) => Number.isInteger(id) && id > 0 && id < 0xffffffff;
export function nativeCallerIdentity(): NativeAgentIdentity {
  const uid = process.geteuid!(), gid = process.getegid!();
  if (!validId(uid) || !validId(gid) || uid !== process.getuid?.() || gid !== process.getgid?.()) {
    throw new Error('Run OMA as a regular user with matching real and effective UID and GID.');
  }
  return { uid, gid };
}
const validPort = (port: number) => Number.isInteger(port) && port >= 1024 && port <= 65535;
const validPath = (path: string) => isAbsolute(path) && normalize(path) === path && !/[\p{Cc}%]/u.test(path);
const projectPattern = /^oma-[a-f0-9]{16}$/;
const accountPattern = /^[a-zA-Z_][a-zA-Z0-9_.-]*\$?$/;
const numericIdPattern = /^[1-9][0-9]*$/;

function requireNativeAdmin() {
  if (!['linux', 'darwin'].includes(process.platform) || process.geteuid?.() !== 0) {
    throw new Error('Installed OMA agent management requires Linux or macOS and root (sudo).');
  }
}

async function lookupAccount(user: string, runner: NativeAgentRunner) {
  // Darwin id -P uses master.passwd format; Linux getent uses passwd format.
  const darwin = process.platform === 'darwin';
  const result = await runner(darwin ? ['/usr/bin/id', '-P', '--', user] : ['/usr/bin/getent', 'passwd', user]);
  const record = result.stdout.trimEnd();
  const fields = record.split(':');
  const [name, , rawUid, rawGid] = fields;
  const uid = Number(rawUid), gid = Number(rawGid);
  if (result.code !== 0 || fields.length !== (darwin ? 10 : 7) || /[\r\n]/.test(record) || name === 'root' ||
    !accountPattern.test(name) || !numericIdPattern.test(rawUid ?? '') || !numericIdPattern.test(rawGid ?? '') ||
    !validId(uid) || !validId(gid) || (user !== name && user !== rawUid)) return undefined;
  return { name, uid, gid, record };
}

/** Resolve by account name or pinned numeric UID. Never creates/changes an account. */
export async function resolveNativeAgentUser(user: string, consoleUid: number | undefined, pinned?: NativeAgentIdentity,
  runner: NativeAgentRunner = run): Promise<NativeAgentIdentity> {
  if (runner === run) requireNativeAdmin();
  if ((consoleUid !== undefined && !validId(consoleUid)) || !(accountPattern.test(user) || numericIdPattern.test(user)) || user === 'root') {
    throw new Error('OMA requires a non-root Agent account and a distinct non-root Console UID.');
  }
  const account = await lookupAccount(user, runner);
  if (!account || account.uid === consoleUid) {
    throw new Error('The OMA Agent account must exist, be non-root, and be distinct from the Console UID.');
  }
  const { name, uid, gid, record } = account;
  if (pinned && (uid !== pinned.uid || gid !== pinned.gid)) throw new Error('The pinned OMA agent UID/GID mapping changed.');
  const canonical = await lookupAccount(user === name ? String(uid) : name, runner);
  if (canonical?.record !== record) {
    throw new Error('The OMA Agent UID must resolve unambiguously to the selected account.');
  }
  return { uid, gid };
}

export async function resolveNativeInstallUser(sudoUid: string | undefined, consoleUid?: number, runner?: NativeAgentRunner) {
  if (!sudoUid || !numericIdPattern.test(sudoUid) || !validId(Number(sudoUid))) {
    throw new Error('Run sudo oma install from the non-root account that should run the Agent.');
  }
  const identity = await resolveNativeAgentUser(sudoUid, consoleUid, undefined, runner);
  // UID 1000 is commonly both the installer and the default container user.
  return { agentUser: sudoUid, identity, consoleUid: consoleUid ?? (identity.uid === 1000 ? 10001 : 1000) };
}

// macOS has no setpriv. Its system Ruby exposes the credential syscalls and
// execs the final program in place (no shell, sudo policy, or monitor process).
const darwinDropPrivileges = [
  'require "etc"',
  'uid, gid = ARGV.shift(2).map { |id| Integer(id, 10) }',
  'abort "Invalid OMA agent identity." unless uid > 0 && gid > 0 && Process.euid == 0',
  'Process.initgroups(Etc.getpwuid(uid).name, gid)',
  'Process::Sys.setgid(gid)',
  'Process::Sys.setuid(uid)',
  'abort "Could not select the OMA agent identity." unless Process.uid == uid && Process.euid == uid &&',
  ' Process.gid == gid && Process.egid == gid',
  'command = ARGV.shift',
  'exec([command, command], *ARGV)',
].join('\n');

function installedAgentArgv({ uid, gid }: NativeAgentIdentity, argv: readonly [string, ...string[]]): readonly [string, ...string[]] {
  if (process.platform === 'darwin') {
    return ['/usr/bin/ruby', '--disable-gems', '-e', darwinDropPrivileges, '--', String(uid), String(gid), ...argv];
  }
  return ['/usr/bin/setpriv', `--reuid=${uid}`, `--regid=${gid}`, '--init-groups', '--', ...argv];
}

export interface NativeAgentOptions {
  project: string;
  omaDir: string;
  releaseDir: string;
  identity: NativeAgentIdentity;
  consoleIdentity: NativeAgentIdentity;
  ports: { gateway: number; workspace: number; dashboard: number; console: number; camofox?: number; appManager?: number };
  /** The Console's canonical origin, for full links and public file URLs. */
  consoleUrl?: string;
}

export const nativeAgentServices = ['gateway', 'kanban', 'workspace'] as const;
export type NativeAgentService = typeof nativeAgentServices[number];

const credentialNames = ['gateway', 'workspace'] as const;
type CredentialName = typeof credentialNames[number];
type OriginalName = CredentialName | 'kanban';
export type NativeCredentialState = 'ok' | 'unavailable' | 'missing-original' | 'invalid-original'
  | 'missing-copy' | 'invalid-copy' | 'mismatched-copy';
export type NativeCredentialDiagnostics = Record<OriginalName, NativeCredentialState>;

const bootstrapLoader = [
  'import os, site, stat, sys',
  'home = os.lstat(os.environ["HERMES_HOME"])',
  'if not stat.S_ISDIR(home.st_mode) or home.st_uid != os.getuid() or stat.S_IMODE(home.st_mode) != 0o700:',
  '    raise SystemExit("Unsafe OMA agent home.")',
  'os.umask(0o077)',
  'site_dir, repo_dir = sys.argv[1:3]',
  'del sys.argv[1:3]',
  'site.addsitedir(site_dir)',
  'sys.path.insert(0, repo_dir)',
  'exec(compile(sys.stdin.read(), "<oma-cli bootstrap>", "exec"), {"__name__": "__main__"})',
].join('\n');

const keyLimit = 4096;
const visibleToken = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
const workspaceToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const title = (name: OriginalName) => ({ gateway: 'Gateway', workspace: 'Workspace', kanban: 'Kanban' })[name];
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
const metadata = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const mode = (stat: { mode: number | bigint }) => Number(stat.mode) & 0o7777;

function readBounded(path: string, limit: number, check: (stat: ReturnType<typeof fstatSync>) => boolean): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit || !check(stat)) throw new Error('Unsafe OMA file.');
    const data = Buffer.alloc(limit + 1);
    let offset = 0;
    for (;;) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (!count) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, offset));
      offset += count;
      if (offset > limit) throw new Error('OMA file exceeds its size limit.');
    }
  } finally { closeSync(fd); }
}

function createOwnedFile(path: string, content: string, owner: NativeAgentIdentity, permissions: number) {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600);
  try {
    writeFileSync(fd, content);
    const stat = fstatSync(fd);
    if (stat.uid !== owner.uid || stat.gid !== owner.gid) fchownSync(fd, owner.uid, owner.gid);
    fchmodSync(fd, permissions);
  } finally { closeSync(fd); }
}

function privateDirectory(path: string, adminUid: number, create: boolean) {
  if (create && !metadata(path)) mkdirSync(path, { mode: 0o700 });
  const stat = metadata(path);
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== adminUid || mode(stat) !== 0o700) {
    throw new Error(`Unsafe OMA ${basename(path)} directory; expected an administrator-owned real directory (0700).`);
  }
  return true;
}

function resolveRelease(omaDir: string, releaseDir: string, adminUid: number) {
  const runtimeDir = join(omaDir, 'agent-runtime');
  const releases = join(runtimeDir, 'releases');
  const immutable = (stat: { uid: number | bigint; mode: number | bigint }) => stat.uid === adminUid && !(Number(stat.mode) & 0o022);
  if (dirname(releaseDir) !== releases) throw new Error('Native OMA release must be a direct child of .oma/agent-runtime/releases.');
  for (const path of [runtimeDir, releases, releaseDir]) {
    const stat = metadata(path);
    if (!stat?.isDirectory() || !immutable(stat)) throw new Error('Unsafe or missing verified OMA release directory.');
  }
  let runtime: Record<string, unknown>;
  try {
    runtime = JSON.parse(readBounded(join(releaseDir, 'manifest.json'), 1_048_576,
      stat => stat.nlink === 1 && immutable(stat)))?.runtime;
    if (!runtime || typeof runtime !== 'object') throw new Error();
  } catch { throw new Error('Invalid verified OMA release manifest.'); }

  function resolveEntry(name: string, entry: unknown, executable: boolean) {
    try {
      if (typeof entry !== 'string' || !entry || isAbsolute(entry) || /[\\\p{Cc}%]/u.test(entry) ||
        entry.split('/').some(piece => !piece || piece === '.' || piece === '..')) throw new Error();
      const path = join(releaseDir, entry);
      const target = realpathSync(path);
      const inside = relative(releaseDir, target);
      if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error();
      const stat = lstatSync(target);
      if (!immutable(stat) || (executable ? !stat.isFile() || !(stat.mode & 0o111) : !stat.isDirectory())) throw new Error();
      // Preserve the verified launcher path, including legitimate internal relative links.
      return path;
    } catch { throw new Error(`Invalid ${name} in verified OMA release manifest.`); }
  }

  return { storePython: resolveEntry('runtime.storePython', runtime.storePython, true),
    sitePackages: resolveEntry('runtime.sitePackages', runtime.sitePackages, false),
    repoDir: resolveEntry('runtime.repoDir', runtime.repoDir, false),
    hermes: resolveEntry('runtime.commands.hermes', (runtime.commands as { hermes?: unknown } | undefined)?.hermes, true),
    tools: resolveEntry('runtime.toolsDir', runtime.toolsDir ?? 'tools', false) };
}

class OriginalCredentialError extends Error {
  constructor(readonly credential?: OriginalName, readonly state: 'missing-original' | 'invalid-original' = 'invalid-original') {
    super(credential ? `${title(credential)} original credential is ${state === 'missing-original' ? 'missing' : 'invalid'}.`
      : 'Could not read the original gateway and workspace credentials as the OMA agent account.');
  }
}

function originalError(code: number) {
  // The bootstrap returns fixed statuses so no error has to inspect or quote credential bytes.
  const name = (['gateway', 'workspace', 'kanban'] as const)[Math.floor((code - 10) / 2)];
  return new OriginalCredentialError(name, code % 2 ? 'invalid-original' : 'missing-original');
}

function decodeOriginals(result: CommandResult): Record<CredentialName, string> {
  if (result.code !== 0) throw originalError(result.code);
  let data;
  try { data = JSON.parse(result.stdout); }
  catch { throw new OriginalCredentialError(); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new OriginalCredentialError();
  if (!visibleToken(data.gateway)) throw new OriginalCredentialError('gateway', data.gateway == null ? 'missing-original' : 'invalid-original');
  if (!workspaceToken(data.workspace) || data.workspace === data.gateway) {
    throw new OriginalCredentialError('workspace', data.workspace == null ? 'missing-original' : 'invalid-original');
  }
  return { gateway: data.gateway, workspace: data.workspace };
}

interface NativeAgentDependencies {
  run?: NativeAgentRunner;
  lockFd?: number;
  adminUid?: number;
  callerOwned?: boolean;
  foreground?: Pick<ReturnType<typeof createForegroundSupervisor<NativeAgentService>>, 'state' | 'start' | 'stop'>;
  serviceStates?: () => Promise<Record<NativeAgentService, AgentWorkerState>>;
  signal?: AbortSignal;
  request?: (url: string, options: RequestInit) => Promise<Response>;
  portAvailable?: (port: number) => Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}

export function freeLoopbackPort(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

// Bun implements both fetch and node:http via a proxy-aware client. Use a
// direct loopback socket for these fixed, bounded JSON health endpoints.
export function loopbackRequest(url: string, { headers, signal }: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = [`GET ${target.pathname} HTTP/1.0`, `Host: ${target.host}`, 'Connection: close',
      ...Array.from(new Headers(headers), ([name, value]) => `${name}: ${value}`), '', ''].join('\r\n');
    const socket = createConnection({ host: '127.0.0.1', port: Number(target.port) }, () => socket.write(request));
    const chunks: Buffer[] = [];
    let size = 0;
    const abort = () => socket.destroy(new Error('Native OMA readiness request timed out.'));
    socket.on('error', reject);
    socket.once('close', () => {
      signal?.removeEventListener('abort', abort);
      reject(new Error('Native OMA readiness connection closed.'));
    });
    socket.on('data', chunk => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += bytes.length;
      if (size > 2 * 1024 * 1024) socket.destroy(new Error('Native OMA readiness response exceeds its size limit.'));
      else chunks.push(bytes);
    });
    socket.once('end', () => {
      const data = Buffer.concat(chunks);
      const separator = data.indexOf('\r\n\r\n');
      const head = separator >= 0 && separator <= 16_384 ? data.subarray(0, separator).toString('latin1') : '';
      const length = /^content-length: *([0-9]+)\r?$/im.exec(head)?.[1];
      const body = data.subarray(separator + 4);
      if (!/^HTTP\/1\.[01] 200(?: |\r\n)/.test(head) || /^transfer-encoding:/im.test(head) ||
        (length !== undefined && Number(length) !== body.length)) resolve(new Response(null, { status: 502 }));
      else resolve(new Response(body.toString('utf8')));
    });
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

const dashboardReader = [
  'import os, re, stat, sys',
  'with os.fdopen(os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:',
  '    st = os.fstat(f.fileno())',
  '    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1 or st.st_mode & 0o077:',
  '        raise SystemExit(1)',
  '    token = f.read(129)',
  '    if len(token) > 128 or not re.fullmatch(rb"[0-9a-f]{64}", token.strip()):',
  '        raise SystemExit(1)',
  '    sys.stdout.buffer.write(token.strip())',
].join('\n');

export async function verifyInstallDockerAccess(identity: NativeAgentIdentity, docker: NativeDockerPin, runner: NativeAgentRunner = run) {
  if (runner === run) requireNativeAdmin();
  if (![identity.uid, identity.gid].every(validId)) throw new Error('Invalid native OMA agent identity.');
  const result = await runner(installedAgentArgv(identity, [docker.binary, 'version', '--format', '{{.Server.Version}}']), {
    cwd: '/', env: { HOME: '/nonexistent', DOCKER_CONFIG: '/nonexistent', DOCKER_HOST: docker.host }, timeout: 15_000,
  });
  if (result.code !== 0 || !result.stdout.trim()) {
    const account = `The installing account (UID ${identity.uid})`;
    if (/\bpermission denied\b/i.test(result.stderr ?? '')) {
      throw new Error(`${account} does not have permission to access Docker at ${docker.host}. Ask an administrator to grant Docker access, then run \`docker info\` without sudo before retrying.`);
    }
    throw new Error(`${account} could not reach Docker at ${docker.host}. Run \`docker info\` without sudo as that user and check that the local daemon is running.`);
  }
}

/** Call before creating .oma, to avoid modifying an unsupported installation directory. */
export async function validateNativeAgentProject(projectDir: string, identity: NativeAgentIdentity, create = false) {
  requireNativeAdmin();
  if (![identity.uid, identity.gid].every(validId)) throw new Error('Invalid native OMA agent identity.');
  validateInstallationDirectory(projectDir, create);
  const access = await run(installedAgentArgv(identity, ['/bin/test', '-x', projectDir]));
  if (access.code !== 0) throw new Error('The OMA installation directory must be traversable by the Agent account.');
}

/** The stack layer serializes mutations and publishes only a verified, immutable release. */
export function nativeAgent(options: NativeAgentOptions, dependencies: NativeAgentDependencies = {}) {
  const runner = dependencies.run ?? run;
  const { callerOwned: sameUser, foreground } = dependencies;
  const adminUid = sameUser ? process.geteuid?.() ?? 0 : dependencies.adminUid ?? 0;
  const now = dependencies.now ?? (() => performance.now());
  const sleep = dependencies.sleep ?? ((ms: number) => Bun.sleep(ms));
  const request = dependencies.request ?? loopbackRequest;
  const portAvailable = dependencies.portAvailable ?? freeLoopbackPort;
  const { omaDir, releaseDir, project, identity, consoleIdentity, ports } = options;
  if (!projectPattern.test(project) || !validPath(omaDir) || basename(omaDir) !== '.oma' || !validPath(releaseDir)) {
    throw new Error('Invalid native OMA project or managed paths.');
  }
  if (sameUser) {
    const caller = nativeCallerIdentity();
    if (identity.uid !== caller.uid || identity.gid !== caller.gid || consoleIdentity.uid !== caller.uid || consoleIdentity.gid !== caller.gid) {
      throw new Error('Run OMA as the account that owns this installation.');
    }
  }
  if (![identity.uid, identity.gid, consoleIdentity.uid, consoleIdentity.gid].every(validId) || (!sameUser && identity.uid === consoleIdentity.uid)) {
    throw new Error('Invalid native OMA identity; agent and console need distinct non-root UIDs.');
  }
  const usedPorts = [ports.gateway, ports.workspace, ports.dashboard, ports.console,
    ...[ports.camofox, ports.appManager].filter(port => port !== undefined)];
  if (!usedPorts.every(validPort) || new Set(usedPorts).size !== usedPorts.length) throw new Error('Native OMA ports must be valid and distinct.');
  const home = join(omaDir, 'agent');
  const keys = join(omaDir, 'keys');
  const connectorPrivate = join(omaDir, 'connector-private');
  const inventoryPrivate = join(omaDir, 'app-inventory-private');
  const inventoryPath = join(inventoryPrivate, 'inventory.key');
  const provisionPrivate = join(omaDir, 'app-provision-private');
  const provisionPath = join(provisionPrivate, 'provision.key');
  const recoveryPath = join(inventoryPrivate, 'recovery.key');
  const logs = join(omaDir, 'logs');
  const dashboardKey = join(home, '.oma-dashboard-token');
  const agentPorts = { gateway: ports.gateway, kanban: ports.dashboard, workspace: ports.workspace };
  const copyPath = (name: CredentialName) => join(keys, `${name}.key`);
  const externalAdminPath = join(connectorPrivate, 'external-mcp-admin.key');
  const fileOwner = (stat: { uid: number | bigint; gid: number | bigint }, owner: NativeAgentIdentity) => stat.uid === owner.uid && stat.gid === owner.gid;

  function checkInstallation() {
    if (runner === run) {
      if (!sameUser) requireNativeAdmin();
      validateStackProjectDirectory(dirname(omaDir));
    }
    const stat = metadata(omaDir);
    if (!stat?.isDirectory() || realpathSync(omaDir) !== omaDir || !fileOwner(stat, { uid: adminUid, gid: identity.gid }) || mode(stat) !== (sameUser ? 0o700 : 0o710)) {
      throw new Error(sameUser ? 'OMA requires a private, user-owned real .oma directory (0700).' :
        'Unsafe .oma directory; expected an administrator-owned real directory with the agent GID (0710).');
    }
  }

  function runtime() {
    checkInstallation();
    const state = metadata(home);
    if (!state?.isDirectory() || mode(state) !== 0o700 || (sameUser && !fileOwner(state, identity))) throw new Error('Unsafe OMA agent home; expected a real directory (0700).');
    return resolveRelease(omaDir, releaseDir, adminUid);
  }

  const env = (release: ReturnType<typeof runtime>) => ({ HOME: home, HERMES_HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin',
    HERMES_INSTALL_ROOT: release.repoDir, HERMES_RUNTIME_DIR: release.tools, XDG_CACHE_HOME: join(home, '.cache'),
    PYTHONPYCACHEPREFIX: join(home, '.cache', 'hermes-pycache'), OMA_GATEWAY_PORT: String(ports.gateway), OMA_MAINTENANCE_QUEUE: '1' });

  const agentArgv = (command: readonly [string, ...string[]]) => sameUser ? command : installedAgentArgv(identity, command);
  const asAgent = (command: readonly [string, ...string[]], settings: CommandOptions) => runner(agentArgv(command), {
    cwd: home, ...settings, ...(sameUser && dependencies.lockFd !== undefined ? { lockFd: dependencies.lockFd } : {}),
  });

  const bootstrap = (release: ReturnType<typeof runtime>, args: string[], extra: Record<string, string> = {}, budget?: CommandBudget) =>
    asAgent([release.storePython, '-I', '-B', '-c', bootstrapLoader, release.sitePackages, release.repoDir, ...args],
      { stdin: bootstrapSource, env: { ...env(release), ...extra }, ...budget });

  const originals = async (release: ReturnType<typeof runtime>, budget?: CommandBudget) =>
    decodeOriginals(await bootstrap(release, ['--read-native-credentials'], {}, budget));

  function copyState(name: CredentialName, original: string): NativeCredentialState {
    try {
      if (!privateDirectory(keys, adminUid, false)) return 'missing-copy';
      const bytes = readBounded(copyPath(name), keyLimit, stat => stat.nlink === 1 && fileOwner(stat, consoleIdentity) && mode(stat) === 0o400);
      return bytes === original ? 'ok' : 'mismatched-copy';
    } catch (error) { return isMissing(error) ? 'missing-copy' : 'invalid-copy'; }
  }

  function mirror(original: Record<CredentialName, string>): boolean {
    privateDirectory(keys, adminUid, true);
    const update = credentialNames.filter(name => {
      const stat = metadata(copyPath(name));
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Unsafe ${name} credential copy.`);
      return copyState(name, original[name]) !== 'ok';
    });
    if (!update.length) return false;
    const staging = mkdtempSync(join(keys, '.stage-'));
    try {
      for (const name of update) createOwnedFile(join(staging, name), original[name], consoleIdentity, 0o400);
      for (const name of update) renameSync(join(staging, name), copyPath(name));
    } finally { rmSync(staging, { recursive: true, force: true }); }
    return true;
  }

  function bridgeCredentials(provision: boolean, originals: Record<CredentialName, string>) {
    checkInstallation();
    const adminGroup = { uid: adminUid, gid: identity.gid };
    const directory = (path: string, owner: NativeAgentIdentity, permissions: number, allowLegacy = false) => {
      if (provision && !metadata(path)) {
        mkdirSync(path, { mode: 0o700 });
        if (!fileOwner(lstatSync(path), owner)) chownSync(path, owner.uid, owner.gid);
        chmodSync(path, allowLegacy ? 0o700 : permissions);
      }
      const stat = metadata(path);
      if (!stat?.isDirectory() || !fileOwner(stat, owner) || (mode(stat) !== permissions && !(allowLegacy && mode(stat) === 0o700))) {
        throw new Error('Unsafe OMA workspace private directory.');
      }
      return mode(stat);
    };
    directory(connectorPrivate, identity, 0o700);
    const provisionMode = directory(provisionPrivate, adminGroup, sameUser ? 0o700 : 0o710, provision && !sameUser);
    directory(inventoryPrivate, adminGroup, sameUser ? 0o700 : 0o710);
    if (!privateDirectory(keys, adminUid, provision)) throw new Error('Missing OMA service credentials.');
    let credentialsChanged = false;
    const readKey = (path: string, owner: NativeAgentIdentity) => {
      try {
        const token = readBounded(path, 64, info => info.nlink === 1 && fileOwner(info, owner) && mode(info) === 0o400);
        if (workspaceToken(token)) return token;
      } catch (error) { if (provision && isMissing(error)) return undefined; }
      throw new Error('Missing or invalid app-manager bridge credential.');
    };
    const createKey = (path: string, owner: NativeAgentIdentity, token = randomBytes(32).toString('hex')) => {
      createOwnedFile(path, token, owner, 0o400);
      credentialsChanged = true;
      return token;
    };
    const key = (path: string, owner: NativeAgentIdentity) => readKey(path, owner) ?? createKey(path, owner);
    const operatorKey = key(join(keys, 'app-manager.key'), consoleIdentity);
    const incidentKey = key(join(keys, 'incidents.key'), consoleIdentity);
    const inventoryKey = key(inventoryPath, identity);
    const provisionKey = key(provisionPath, identity);
    const recoveryKey = key(recoveryPath, identity);
    const consoleAdminPath = join(keys, 'external-mcp-admin.key');
    const consoleAdmin = readKey(consoleAdminPath, consoleIdentity);
    const agentAdmin = readKey(externalAdminPath, identity);
    if (consoleAdmin && agentAdmin && consoleAdmin !== agentAdmin) {
      throw new Error('The protected External MCP administration credentials do not match.');
    }
    const externalKey = consoleAdmin ?? agentAdmin ?? randomBytes(32).toString('hex');
    const audiences = [operatorKey, incidentKey, inventoryKey, provisionKey, recoveryKey, externalKey, originals.gateway, originals.workspace];
    if (new Set(audiences).size !== audiences.length) {
      throw new Error('OMA credential audiences must use different keys.');
    }
    if (!consoleAdmin) createKey(consoleAdminPath, consoleIdentity, externalKey);
    if (!agentAdmin) createKey(externalAdminPath, identity, externalKey);
    if (!sameUser && provisionMode === 0o700) {
      // Old Linux installs hand Workspace this file via stdin. Keep its bytes,
      // inode and Agent-only 0400 mode; allow only group traversal of the root-owned parent.
      chmodSync(provisionPrivate, 0o710);
      credentialsChanged = true;
    }
    return { operatorKey, incidentKey, inventoryKey, provisionKey, recoveryKey, credentialsChanged };
  }

  async function prepare(release: ReturnType<typeof runtime>, provisionMissing = false, signal?: AbortSignal) {
    // On repair/start, refuse a missing authoritative key before any state-changing helper runs.
    if (!provisionMissing) await originals(release, { signal });
    const result = await bootstrap(release, ['--native', ...(provisionMissing ? ['--provision-missing'] : [])], {}, { signal });
    if (result.code >= 10 && result.code <= 15) throw originalError(result.code);
    if (result.code !== 0) throw new Error('Could not configure the native OMA agent. Check its home permissions and managed credentials.');
    const seed = await asAgent([release.hermes, '--run-module', 'hermes_cli.oma_campaigns.standalone', 'seed',
      '--install-dir', release.repoDir, '--ensure-maintenance'], { env: env(release), timeout: 120_000, signal });
    if (seed.code !== 0) throw new Error('Could not seed the native OMA agent workspace and maintenance profile.');
    const credentials = await originals(release, { signal });
    signal?.throwIfAborted();
    const credentialsChanged = mirror(credentials);
    const bridge = ports.appManager === undefined ? undefined : bridgeCredentials(true, credentials);
    return { credentials, credentialsChanged: credentialsChanged || Boolean(bridge?.credentialsChanged) };
  }

  async function setup({ provisionMissing = false, signal }: { provisionMissing?: boolean; signal?: AbortSignal } = {}) {
    const { credentialsChanged } = await prepare(runtime(), provisionMissing, signal);
    return { credentialsChanged };
  }

  async function credentialDiagnostics(): Promise<NativeCredentialDiagnostics> {
    const release = runtime();
    try {
      const credential = await originals(release);
      return { gateway: copyState('gateway', credential.gateway), workspace: copyState('workspace', credential.workspace), kanban: 'ok' };
    } catch (error) {
      const result: NativeCredentialDiagnostics = { gateway: 'unavailable', workspace: 'unavailable', kanban: 'unavailable' };
      if (error instanceof OriginalCredentialError && error.credential) result[error.credential] = error.state;
      return result;
    }
  }

  async function configureCamofox(enabled: boolean) {
    const release = runtime();
    if (!enabled) {
      if ((await bootstrap(release, ['--disable-native-camofox'])).code !== 0) throw new Error('Could not disable managed Camofox.');
      return;
    }
    if (ports.camofox === undefined) throw new Error('Set the native Camofox port before configuring the agent.');
    let key: string;
    try {
      key = readBounded(join(omaDir, 'camofox.key'), keyLimit, stat => stat.nlink === 1 && stat.uid === adminUid &&
        (mode(stat) === 0o600 || mode(stat) === 0o400)).trim();
      if (!visibleToken(key)) throw new Error();
    } catch (error) { throw new Error(`The managed Camofox credential is ${isMissing(error) ? 'missing' : 'invalid'}.`); }
    const stage = mkdtempSync(join(omaDir, '.camofox-handoff-'));
    try {
      if (lstatSync(stage).gid !== identity.gid) chownSync(stage, adminUid, identity.gid);
      const path = join(stage, 'key');
      createOwnedFile(path, key, identity, 0o400);
      chmodSync(stage, 0o710);
      if ((await bootstrap(release, ['--configure-native-camofox'], {
        CAMOFOX_URL: `http://127.0.0.1:${ports.camofox}`, OMA_CAMOFOX_KEY_FILE: path,
      }, { timeout: 300_000 })).code !== 0) throw new Error('Could not configure managed Camofox.');
    } finally { rmSync(stage, { recursive: true, force: true }); }
  }

  const logFile = (service: NativeAgentService) => join(logs, `oma-${service}.log`);

  function logPath(service: NativeAgentService) {
    if (!nativeAgentServices.includes(service)) throw new Error('Unknown native OMA agent log.');
    checkInstallation();
    privateDirectory(logs, adminUid, false);
    const path = logFile(service);
    const stat = metadata(path);
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== adminUid || mode(stat) !== 0o600)) {
      throw new Error(`Unsafe ${service} log; expected an administrator-owned regular file (0600).`);
    }
    return path;
  }

  const supervisedState = (service: NativeAgentService) => foreground?.state(service) ?? 'inactive';
  async function status(): Promise<Record<NativeAgentService, AgentWorkerState>> {
    checkInstallation();
    return dependencies.serviceStates?.() ?? {
      gateway: supervisedState('gateway'), kanban: supervisedState('kanban'), workspace: supervisedState('workspace'),
    };
  }

  async function stopWorkers(services: readonly NativeAgentService[]) {
    const failed: NativeAgentService[] = [];
    for (const service of [...services].reverse()) {
      try { await foreground?.stop(service); } catch { failed.push(service); }
    }
    return failed;
  }

  async function dashboardToken(release: ReturnType<typeof runtime>, budget?: CommandBudget) {
    const result = await asAgent([release.storePython, '-I', '-B', '-c', dashboardReader, dashboardKey], { env: env(release), ...budget });
    if (result.code !== 0 || !visibleToken(result.stdout)) throw new OriginalCredentialError('kanban');
    return result.stdout;
  }

  async function probe(service: NativeAgentService, token: string, timeout = 1_800) {
    const path = { gateway: '/v1/models', kanban: '/api/plugins/kanban/boards', workspace: '/health' }[service];
    const headers: Record<string, string> = service === 'kanban' ? { 'X-Hermes-Session-Token': token } : { Authorization: `Bearer ${token}` };
    const deadline = AbortSignal.timeout(timeout);
    const signal = dependencies.signal ? AbortSignal.any([dependencies.signal, deadline]) : deadline;
    try {
      const response = await request(`http://127.0.0.1:${agentPorts[service]}${path}`, {
        headers, redirect: 'error', signal,
      });
      if (!response.ok) { await response.body?.cancel(); return false; }
      const payload = await response.json();
      return service === 'workspace' ? payload?.status === 'ok' : Array.isArray(payload?.[service === 'gateway' ? 'data' : 'boards']);
    } catch { return false; }
  }

  async function readiness() {
    const signal = dependencies.signal;
    signal?.throwIfAborted();
    const states = await status();
    const services = { gateway: false, kanban: false, workspace: false };
    if (nativeAgentServices.some(service => states[service] === 'active')) {
      const release = runtime();
      const budget = { timeout: 5_000, signal };
      const tokens = await Promise.all([
        states.gateway === 'active' || states.workspace === 'active' ? originals(release, budget).catch(() => undefined) : undefined,
        states.kanban === 'active' ? dashboardToken(release, budget).catch(() => undefined) : undefined,
      ]);
      signal?.throwIfAborted();
      await Promise.all(nativeAgentServices.map(async service => {
        const token = service === 'kanban' ? tokens[1] : tokens[0]?.[service];
        if (states[service] === 'active' && token) services[service] = await probe(service, token);
      }));
    }
    signal?.throwIfAborted();
    return { ready: nativeAgentServices.every(service => services[service]), services };
  }

  async function start() {
    if (!foreground) throw new Error('OMA agent startup requires an OMA supervisor.');
    const release = runtime();
    const before = await status();
    for (const service of nativeAgentServices) {
      if (before[service] === 'active') continue;
      if (!['inactive', 'failed'].includes(before[service])) throw new Error(`Native OMA ${service} is ${before[service]}; try again once steady.`);
      if (!(await portAvailable(agentPorts[service]))) throw new Error(`Native OMA ${service} port ${agentPorts[service]} is already in use.`);
    }

    privateDirectory(logs, adminUid, true);
    const logFiles = nativeAgentServices.map(logPath);
    for (const path of logFiles) {
      if (!metadata(path)) createOwnedFile(path, '', { uid: adminUid, gid: lstatSync(logs).gid }, 0o600);
    }
    const { credentials, credentialsChanged } = await prepare(release);
    const tokens = { ...credentials, kanban: await dashboardToken(release) };
    const started: NativeAgentService[] = [];
    const deadline = now() + 90_000;
    const remaining = () => Math.max(0, Math.floor(deadline - now()));
    const command = {
      gateway: [release.hermes, 'gateway', 'run'],
      kanban: [release.hermes, 'serve', '--host', '127.0.0.1', '--port', String(ports.dashboard)],
      workspace: [release.hermes, '--run-module', 'hermes_cli.oma_workspace.server'],
    } as const;
    try {
      for (const [i, service] of nativeAgentServices.entries()) {
        dependencies.signal?.throwIfAborted();
        if (before[service] !== 'active') {
          if (!remaining()) throw new Error(`Timed out before starting native OMA ${service}.`);
          const settings: Record<string, string> = env(release);
          settings.OMA_EXTERNAL_MCP_ENDPOINTS_FILE = join(omaDir, 'external-mcp-endpoints.json');
          settings.OMA_STATIC_DIR = join(omaDir, 'static');
          if (options.consoleUrl) settings.OMA_CONSOLE_URL = options.consoleUrl;
          if (service === 'gateway') Object.assign(settings, { API_SERVER_ENABLED: 'true', API_SERVER_HOST: '127.0.0.1', API_SERVER_PORT: String(ports.gateway) });
          if (service === 'kanban') settings.HERMES_DASHBOARD_SESSION_TOKEN = `file:${dashboardKey}`;
          if (service !== 'workspace' && ports.appManager !== undefined) Object.assign(settings, {
            OMA_APP_MANAGER_URL: `http://127.0.0.1:${ports.appManager}`,
            OMA_APP_MANAGER_RECOVERY_KEY_FILE: recoveryPath,
          });
          if (service === 'workspace') Object.assign(settings, { OMA_WORKSPACE_HOST: '127.0.0.1', OMA_WORKSPACE_PORT: String(ports.workspace),
            OMA_WORKSPACE_API_KEY_FILE: join(home, '.oma', 'workspace.key'), HERMES_DASHBOARD_PORT: String(ports.dashboard) });
          if (service === 'workspace' && ports.appManager !== undefined) Object.assign(settings, {
            OMA_APP_MANAGER_URL: `http://127.0.0.1:${ports.appManager}`,
            OMA_APP_MANAGER_INVENTORY_KEY_FILE: inventoryPath,
            OMA_CONNECTOR_PRIVATE_DIR: connectorPrivate,
            OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: externalAdminPath,
            OMA_APP_MANAGER_PROVISION_KEY_FILE: provisionPath,
          });
          foreground.start(service, { argv: agentArgv(command[service]), cwd: home,
            env: { ...baseEnv, ...settings }, log: logFiles[i] });
          started.push(service);
        }
        let ready = false;
        while (remaining() > 0) {
          dependencies.signal?.throwIfAborted();
          const state = foreground.state(service);
          if (state === 'active' && remaining() && await probe(service, tokens[service], Math.min(1_800, remaining()))) {
            ready = true;
            break;
          }
          if (state === 'failed') break;
          await sleep(Math.min(250, remaining()));
        }
        if (!ready) throw new Error(`Native OMA ${service} did not become ready; check oma logs ${service}.`);
      }
      return { credentialsChanged };
    } catch (error) {
      const failed = await stopWorkers(started);
      if (failed.length) throw new Error(`Native OMA startup failed; could not clean up workers: ${failed.join(', ')}.`, { cause: error });
      throw error;
    }
  }

  async function appManagerCredentials() {
    const credentials = await originals(runtime());
    return { ...bridgeCredentials(false, credentials), workspaceKey: credentials.workspace };
  }

  async function maintenance(incident?: Incident) {
    const release = runtime();
    const result = await asAgent([release.hermes, '--run-module', 'hermes_cli.oma_maintenance', incident ? 'publish' : 'ensure'],
      { env: env(release), timeout: 5_000, ...(incident ? { stdin: JSON.stringify(incident) + '\n' } : {}) });
    if (result.code === 0) {
      try {
        const receipt = JSON.parse(result.stdout);
        if (receipt?.board === 'maintenance') {
          if (!incident && Object.keys(receipt).length === 1) return null;
          if (incident && Object.keys(receipt).length === 2 && (receipt.task_id === null || incidentTaskId.safeParse(receipt.task_id).success)) {
            return receipt.task_id as string | null;
          }
        }
      } catch { /* Never quote helper output in supervisor logs. */ }
    }
    throw new Error('The Maintenance board could not accept the incident.');
  }

  const authorizeRecovery = (ticket: string): RecoveryAuthorization => async (incident, dispatch) => {
    const release = runtime();
    let dispatched: ReturnType<typeof dispatch> | undefined;
    await asAgent([release.hermes, '--run-module', 'hermes_cli.oma_maintenance', 'gate-recovery'], {
      env: { ...env(release), HERMES_KANBAN_HOME: home }, timeout: 4_000, signal: dependencies.signal,
      stdin: JSON.stringify({ incident_id: incident.id, task_id: incident.task_id, ticket }) + '\n',
      onReady() {
        // dispatch synchronously spends the journal attempt and starts the CLI before its first await.
        dispatched = dispatch().catch(() => 'failed' as const);
      },
    });
    return dispatched ?? 'refused';
  };

  return { setup, start, status, readiness, logPath, credentialDiagnostics, configureCamofox, appManagerCredentials, maintenance, authorizeRecovery };
}
