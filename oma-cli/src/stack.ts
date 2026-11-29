import { randomBytes } from 'node:crypto';
import { chownSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { version as cliVersion } from '../package.json';
import { changeChild, child, containers, createChild, dockerReady, imageId, run, type Container } from './docker';
import { type Service, agentHome, configureAgent, configureCamofox, nativeHealth, nativePid, processIdentity, readCamofoxSettings, services, startNative, stopNative } from './gateway';


const manifestPath = '/opt/oma/versions.yaml';
const control = '/run/oma-stack';
const stackState = join(agentHome, '.oma-stack');
const data = join(stackState, 'console');
const source = '/work/oma-console';
const preference = () => join(agentHome, '.oma', 'camofox-enabled');
const setupMarker = join(control, 'configured');
const dev = process.env.OMA_MODE === 'dev';
export const progress = (message: string) => console.error(`==> ${message}`);
export function appHome() {
  if (process.env.OMA_HOME) return;
  if (process.env.OMA_MODE) return join(agentHome, '.oma');
  // Keep direct app-only use of historical native state, without managing the old stack.
  if (existsSync('/opt/oma/omactl-data/omactl.yml')) return '/opt/oma/omactl-data';
}
export type Target = 'all' | 'agent' | Container;
const serviceLabel = {
  gateway: 'Hermes gateway', kanban: 'Kanban API', workspace: 'Workspace API',
  console: 'Console', camofox: 'Camofox',
} satisfies Record<Service | Container, string>;

function manifest() {
  const info = Bun.YAML.parse(readFileSync(manifestPath, 'utf8')) as {
    version: string; components: { 'oma-cli': { version: string }; 'oma-console': { version: string }; camofox: { image: string } };
    build_images: { node: string };
  };
  if (info.components['oma-cli'].version !== cliVersion || !/@sha256:[0-9a-f]{64}$/.test(info.components.camofox.image)) {
    throw new Error('Invalid bundled OMA manifest. Replace the outer image.');
  }
  return info;
}

export function requireOuter() {
  if (!existsSync(manifestPath) || !['dev', 'production'].includes(process.env.OMA_MODE ?? '')) {
    throw new Error('Stack commands run inside the outer OMA container (docker compose exec oma oma …).');
  }
  if (process.getuid?.() !== 0) throw new Error('Run stack commands as the outer container root user.');
}

async function waitForDocker(pid: number) {
  const until = Date.now() + 45_000;
  while (!dockerReady()) {
    if (Date.now() >= until || !processIdentity(pid)) throw new Error('The nested Docker daemon did not become ready.');
    await Bun.sleep(500);
  }
}

function persisted(name: string, generate: () => string) {
  const path = join(agentHome, '.oma', name);
  if (!existsSync(path)) writeFileSync(path, `${generate()}\n`, { mode: 0o600, flag: 'wx' });
  if (!lstatSync(path).isFile()) throw new Error(`Invalid managed state file: ${name}`);
  return readFileSync(path, 'utf8').trim();
}

function camofoxEnabled() {
  if (existsSync(preference())) return readFileSync(preference(), 'utf8').trim() === 'on';
  // Keep managed browsers from the former sibling Compose and nested dev layouts enabled.
  const [url, key] = readCamofoxSettings();
  return dev || Boolean(key && (url === 'http://camofox:9377' || url === 'http://127.0.0.1:9377'));
}

function prepareImage(image: string) {
  if (imageId(image)) return;
  progress(`Pulling ${image}`);
  run('docker', ['pull', image]);
}

function consoleIntegrationKey() {
  const keyFile = join(data, '.integration-key');
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('base64url') + '=', { mode: 0o600, flag: 'wx' });
  if (!lstatSync(keyFile).isFile()) throw new Error('Invalid console integration key file.');
  return readFileSync(keyFile, 'utf8').trim();
}

function createConsole() {
  const info = manifest();
  const image = dev ? info.build_images.node : `oma-console:${info.components['oma-console'].version}`;
  if (dev) prepareImage(image);
  else {
    const expected = readFileSync('/opt/oma/bundle/console.id', 'utf8').trim();
    if (imageId(image) !== expected) {
      progress(`Loading bundled ${image}`);
      run('docker', ['load', '-i', '/opt/oma/bundle/console.tar'], true);
      if (imageId(image) !== expected) throw new Error('Bundled console archive did not load the expected image ID.');
    }
  }
  for (const path of [stackState, data]) {
    if (existsSync(path) && !lstatSync(path).isDirectory()) throw new Error('Invalid console state directory.');
  }
  const checkout = dev ? lstatSync(source) : undefined;
  const uid = checkout?.uid ?? 1000;
  const gid = checkout?.gid ?? 1000;
  run('install', ['-d', '-m', '0750', '-o', 'root', '-g', 'hermes', stackState]);
  if (!existsSync(data)) run('install', ['-d', '-m', '0700', '-o', String(uid), '-g', String(gid), data]);
  else if (lstatSync(data).uid !== uid || lstatSync(data).gid !== gid) {
    // Mode changes can switch between the production UID and the live checkout
    // owner. Only re-own the scoped console tree, without following symlinks.
    run('chown', ['-hR', `${uid}:${gid}`, data]);
  }
  const signingKey = join(data, '.signing-key');
  if (!existsSync(signingKey)) {
    writeFileSync(signingKey, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    chownSync(signingKey, uid, gid);
  } else if (!lstatSync(signingKey).isFile()) throw new Error('Invalid console signing key file.');
  const env: Record<string, string> = {
    OMA_ENVIRONMENT: dev ? 'development' : 'production', OMA_DATA_DIR: '/app/data',
    OMA_CONSOLE_DB_ROLLBACK: '1',
    NEXT_TELEMETRY_DISABLED: '1', PORT: '3000', HOSTNAME: '0.0.0.0',
    OMA_AGENT_URL: 'http://oma:8642',
    OMA_AGENT_API_KEY_FILE: '/run/oma-console/gateway.key', OMA_WORKSPACE_SOCKET: '/run/oma-console/workspace.sock',
    OMA_APP_URL: process.env.OMA_APP_URL || 'http://localhost:3000', OMA_CONSOLE_PORT: process.env.OMA_CONSOLE_PORT || '3000',
    OMA_INTEGRATION_ENCRYPTION_KEY: consoleIntegrationKey(),
  };
  for (const name of ['OMA_COOKIE_SECURE', 'OMA_REGISTRATION_ENABLED', 'OMA_CORS_ORIGINS', 'OMA_DOCS_ENABLED']) {
    if (process.env[name]) env[name] = process.env[name]!;
  }
  const options = ['--publish', '0.0.0.0:3000:3000', '--group-add', '10000', '--user', `${uid}:${gid}`,
    '--security-opt', 'no-new-privileges',
    '--mount', `type=bind,source=${data},target=/app/data`, '--mount', 'type=bind,source=/run/oma-console,target=/run/oma-console,readonly',
    ...['oma', 'agent-runtime', 'vm'].flatMap(name => ['--add-host', `${name}:host-gateway`])];
  if (!dev) return createChild('console', image, [...options, '--cap-drop', 'ALL'], env);
  if (!existsSync(join(source, 'package-lock.json'))) throw new Error('Mount the real oma-console checkout at /work/oma-console in dev.');
  for (const [volume, target] of [['oma-console-node-modules', '/app/node_modules'], ['oma-console-next-cache', '/app/.next']]) {
    run('docker', ['volume', 'create', volume], true);
    options.push('--mount', `type=volume,source=${volume},target=${target},volume-nocopy`);
  }
  options.push('--mount', `type=bind,source=${source},target=/app`, '--workdir', '/app');
  // Bootstrap volume ownership as root, then run npm and Next with the data owner.
  options.splice(options.indexOf('--user'), 2);
  options.push('--mount', 'type=bind,source=/opt/oma/runtime/dev-console.sh,target=/run/dev-console.sh,readonly');
  return createChild('console', image, options, { ...env, WATCHPACK_POLLING: 'true', OMA_DEV_UID: String(uid), OMA_DEV_GID: String(gid) },
    ['/bin/sh', '/run/dev-console.sh']);
}

function createCamofox() {
  const image = manifest().components.camofox.image;
  prepareImage(image);
  const [, saved] = readCamofoxSettings();
  const key = persisted('camofox-key', () => saved || randomBytes(32).toString('hex'));
  const changed = createChild('camofox', image, ['--publish', '127.0.0.1:9377:9377', '--shm-size', '512m'], {
    CAMOFOX_API_KEY: key, CAMOFOX_ACCESS_KEY: key,
  });
  configureCamofox(key);
  return changed;
}

export async function setup() {
  if (!dockerReady()) throw new Error('The nested Docker daemon is not ready.');
  mkdirSync(control, { mode: 0o700, recursive: true });
  if (!existsSync(setupMarker)) {
    progress('Preparing native profiles and private service keys');
    configureAgent();
  }
  progress(dev ? 'Preparing the console with the live source mount' : 'Preparing the bundled console');
  progress(createConsole() ? 'Console container created (stopped)' : 'Reusing the console container');
  if (camofoxEnabled()) {
    progress('Preparing Camofox');
    progress(createCamofox() ? 'Camofox container created (stopped)' : 'Reusing the Camofox container');
  } else {
    changeChild('stop', 'camofox');
    progress('Camofox disabled; skipping');
  }
  writeFileSync(setupMarker, '', { mode: 0o600 });
  progress('OMA setup complete');
}

async function httpHealth(url: string) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1800) })).ok; } catch { return false; }
}

async function camofoxHealth() {
  try {
    const response = await fetch('http://127.0.0.1:9377/health', { signal: AbortSignal.timeout(1800) });
    const body = await response.json();
    return response.ok && body.ok === true && body.browserConnected === true && body.browserRunning === true;
  } catch { return false; }
}

async function childStatus(target: Container) {
  const state = child(target)?.state ?? 'not configured';
  const running = state === 'running';
  const healthy = running && (target === 'console' ? await httpHealth('http://127.0.0.1:3000/health/ready') : await camofoxHealth());
  return { name: containers[target], state, running, healthy };
}

export async function browserStatus() {
  return { enabled: camofoxEnabled(), ...(dockerReady() ? await childStatus('camofox') : { state: 'unknown', running: false, healthy: false }), toolAccess: 'not checked' };
}

export async function setBrowser(enabled: boolean) {
  if (!existsSync(setupMarker)) throw new Error('Run oma setup first.');
  if (enabled) createCamofox();
  else changeChild('stop', 'camofox');
  writeFileSync(preference(), enabled ? 'on\n' : 'off\n', { mode: 0o600 });
  progress(enabled ? 'Camofox enabled. Run oma start camofox to start it.' : 'Camofox disabled; its configuration was retained.');
}

export async function status() {
  const docker = dockerReady();
  const browser = await browserStatus();
  const [native, console] = await Promise.all([
    Promise.all(services.map(async name => [name, { running: !!nativePid(name), healthy: await nativeHealth(name) }] as const)),
    docker ? childStatus('console') : { state: 'unknown', running: false, healthy: false },
  ]);
  const info = manifest();
  const configured = existsSync(setupMarker);
  return {
    version: info.version, mode: dev ? 'dev' : 'production', agentRevision: process.env.OMA_SOURCE_REVISION,
    components: info.components, configured, docker, console, camofox: browser, ...Object.fromEntries(native) as Record<Service, { running: boolean; healthy: boolean }>,
    ready: configured && docker && console.healthy && native.every(([, item]) => item.healthy) && (!browser.enabled || browser.healthy),
  };
}

export async function start(target: Target) {
  if (!existsSync(setupMarker)) throw new Error('Run oma setup first.');
  const browser = (target === 'all' || target === 'camofox') && camofoxEnabled();
  if (target === 'camofox' && !browser) throw new Error('Camofox is disabled. Run oma camofox enable first.');
  const launch = async (name: Service | Container, running: boolean, runStart: () => void | Promise<void>) => {
    const label = serviceLabel[name];
    if (running) { progress(`${label} already running`); return; }
    progress(`Starting ${label}${name === 'console' && dev ? ' (checking dependencies, then starting Next.js)' : ''}`);
    await runStart();
    progress(`Started ${label}`);
  };
  if (browser) await launch('camofox', child('camofox')?.state === 'running', () => changeChild('start', 'camofox'));
  if (target === 'all' || target === 'agent') for (const name of services) {
    await launch(name, !!nativePid(name), () => startNative(name));
  }
  if (target === 'all' || target === 'console') {
    await launch('console', child('console')?.state === 'running', () => changeChild('start', 'console'));
  }
}

// Observe initial readiness without gating `oma start` or replacing the Compose healthcheck.
function startupReporter() {
  const probes: (readonly [Service | Container, () => Promise<boolean>])[] = [
    ...services.map(name => [name, () => nativeHealth(name)] as const),
    ['console', () => httpHealth('http://127.0.0.1:3000/health/ready')],
  ];
  if (camofoxEnabled()) probes.push(['camofox', camofoxHealth]);
  const announced = new Set<Service | Container>();
  let nextProbe = 0;
  let nextNotice = Date.now() + 15_000;
  const deadline = Date.now() + 300_000;
  let done = false;
  return async () => {
    if (done || Date.now() < nextProbe) return;
    const pending: string[] = [];
    await Promise.all(probes.map(async ([name, probe]) => {
      if (!await probe().catch(() => false)) { pending.push(serviceLabel[name]); return; }
      if (!announced.has(name)) { announced.add(name); progress(`${serviceLabel[name]} ready`); }
    }));
    const now = Date.now();
    nextProbe = now + 1000;
    if (!pending.length) {
      progress(`OMA is ready: ${process.env.OMA_APP_URL || 'http://localhost:3000'}`);
      done = true;
    } else if (now >= deadline) {
      progress(`OMA not ready yet: ${pending.join(', ')}. Run oma doctor and oma logs <target> for details.`);
      done = true;
    } else if (now >= nextNotice) {
      progress(`Waiting for ${pending.join(', ')} to become ready`);
      nextNotice = now + 15_000;
    }
  };
}

export async function stop(target: Target) {
  const outcomes = await Promise.allSettled([
    ...(target === 'all' || target === 'agent' ? services.map(stopNative) : []),
    ...(['console', 'camofox'] as const).filter(name => target === 'all' || target === name).map(async name => changeChild('stop', name)),
  ]);
  const failed = outcomes.filter(outcome => outcome.status === 'rejected');
  if (failed.length) throw new Error(failed.map(outcome => String(outcome.reason)).join('; '));
}

export async function serve(setupOnly: boolean, once = false) {
  const pid = Number(process.env.OMA_DOCKER_PID);
  const identity = processIdentity(pid);
  if (!identity) throw new Error('The OMA entrypoint must start the nested Docker daemon.');
  let stopping = false;
  const onSignal = () => { stopping = true; };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  try {
    await waitForDocker(pid);
    if (stopping) return;
    progress('Private Docker engine ready');
    rmSync(setupMarker, { force: true });
    await setup();
    if (once || stopping) return;
    if (!setupOnly) await start('all');
    const report = setupOnly ? undefined : startupReporter();
    while (!stopping && processIdentity(pid) === identity) {
      await report?.();
      await Bun.sleep(250);
    }
    if (!stopping) throw new Error('The nested Docker daemon exited.');
  } finally {
    try { if (!once && dockerReady()) await stop('all'); }
    finally {
      if (processIdentity(pid) === identity) process.kill(pid, 'SIGTERM');
      for (let i = 0; i < 200 && processIdentity(pid) === identity; i++) await Bun.sleep(100);
      if (processIdentity(pid) === identity) process.kill(pid, 'SIGKILL');
    }
  }
}
