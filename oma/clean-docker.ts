import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { acquireLock } from '../oma-cli/src/app-manager/core/lock';
import { isCheckout } from '../oma-cli/src/checkout-runtime';
import { installedCatalogDocker } from '../oma-cli/src/native-stack';
import { lifecycle } from '../oma-cli/src/stack';
import { operationLockDescriptors } from '../oma-cli/src/file-lock';
import { stackOperationRunning, withStackOperation } from '../oma-cli/src/stack-operation';

const fullId = /^[a-f0-9]{64}$/;
const appId = /^[a-z0-9][a-z0-9-]*$/;
const containerFormat = '[{{json .Id}},{{json .Name}},{{json .Config.Labels}},{{json .State.Status}},{{json .Image}},{{json .Mounts}}]';
const networkFormat = '[{{json .Id}},{{json .Name}},{{json .Labels}},{{json .Containers}}]';
const volumeFormat = '[{{json .Name}},{{json .Driver}},{{json .Labels}},{{json .Options}},{{json .CreatedAt}}]';
type Docker = (...args: string[]) => string;
type Labels = Record<string, string> | null;
type Container = [id: string, name: string, labels: Labels, state: string, image: string, mounts: { Type: string; Name?: string }[] | null];
type Network = [id: string, name: string, labels: Labels, attached: Record<string, unknown> | null];
type Volume = [name: string, driver: string, labels: Labels, options: Record<string, string> | null, createdAt: string];
const projectOf = (labels: Labels) => labels?.['com.docker.compose.project'] ?? '';
const hash = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16);
const lines = (value: string) => value.split('\n').filter(Boolean);
const tunnelOwner = 'oma.managed-tunnel.owner';
const managed = (labels: Labels) => labels?.['oma.managed'] === 'true';
const tunnelManaged = (labels: Labels) => managed(labels) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(labels?.[tunnelOwner] ?? '');
const stopped = (state: string) => ['created', 'exited', 'dead'].includes(state);
const canonicalAbsolute = (path: string) => isAbsolute(path) && normalize(path) === path && path !== '/';
const catalogHome = (root: string) => join(root, '.oma/catalog-apps');
const devName = (root: string) => `oma-dev-${hash(root)}`;
const catalogName = (root: string, app: string) => `oma-${hash(catalogHome(root))}-${app}`;

function composeRoot([, , labels]: Container) {
  const project = projectOf(labels), cwd = labels?.['com.docker.compose.project.working_dir'] ?? '';
  if (!canonicalAbsolute(cwd)) return;
  const config = labels?.['com.docker.compose.project.config_files'];
  if ((project === devName(cwd) && config === join(cwd, '.oma/compose.local-dev.yaml')) ||
    (project === 'oma-console' && config === join(cwd, 'oma-console/compose.dev.yaml'))) return cwd;
  const app = labels?.['oma.app'] ?? '';
  if (!managed(labels) || !appId.test(app)) return;
  const suffix = `/.oma/catalog-apps/apps/${app}`;
  if (!cwd.endsWith(suffix)) return;
  const root = cwd.slice(0, -suffix.length);
  if (canonicalAbsolute(root) && project === catalogName(root, app)) return root;
}

function dockerCommand(env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = Bun.spawnSync(['docker', ...args], { env, stdio: ['ignore', 'pipe', 'pipe', ...operationLockDescriptors()] });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || `Docker ${args[0]} failed`);
  return result.stdout.toString().trim();
}

export function localDockerHost(docker: Docker, env: NodeJS.ProcessEnv) {
  const endpoint = !env.DOCKER_CONTEXT && env.DOCKER_HOST || docker('context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}');
  if (!endpoint.startsWith('unix:///') || !statSync(endpoint.slice('unix://'.length), { throwIfNoEntry: false })?.isSocket()) {
    throw new Error('Cleanup requires a local Unix Docker socket. Select a local Docker context.');
  }
  return endpoint;
}

const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false });
function checkDirectory(path: string) {
  const stat = entry(path);
  if (stat && !stat.isDirectory()) throw new Error(`Unsafe catalog directory: ${path}`);
}

function inspect<T>(docker: Docker, command: string[], ids: string[], valid = fullId) {
  if (!ids.every(id => valid.test(id))) throw new Error('Docker returned an unexpected resource ID.');
  if (!ids.length) return [];
  return lines(docker(...command, ...ids)).map(line => JSON.parse(line) as T);
}

export async function cleanDocker(root: string, docker: Docker, apply: boolean, log = console.log, stopDev?: () => Promise<void>) {
  const oma = join(root, '.oma');
  const home = catalogHome(root);
  for (const path of [oma, home, join(home, 'state'), join(home, 'state/lock')]) checkDirectory(path);
  if (entry(join(oma, 'native-install.json')) && !isCheckout(root) ||
      ['oma-native-stack.json', 'oma-native-stack.uninstalled.json', 'oma-stack.json'].some(file => entry(join(oma, file)))) {
    throw new Error('This checkout has an installed OMA stack. Use its own management commands.');
  }
  const containerCommand = ['inspect', '--type=container', '--format', containerFormat];
  const networkCommand = ['network', 'inspect', '--format', networkFormat];
  const volumeCommand = ['volume', 'inspect', '--format', volumeFormat];
  const volumeName = /^[a-z0-9][a-z0-9_-]*$/;
  const all = inspect<Container>(docker, containerCommand, lines(docker('ps', '-aq', '--no-trunc')));
  const allVolumes = inspect<Volume>(docker, volumeCommand, lines(docker('volume', 'ls', '-q')).filter(name => name.startsWith('oma')), volumeName);
  const roots = new Set<string>([root]);
  const compose = new Map(all.map(row => [row[0], composeRoot(row)]));
  for (const path of compose.values()) if (path) roots.add(path);
  // Bind labels can still prove a once-owned checkout after its containers are gone.
  for (const [name, , labels, options] of allVolumes) {
    const device = options?.device ?? '';
    const match = /^(.*)\/\.oma\/catalog-apps\/volumes\/([a-z0-9_-]+)$/.exec(device);
    if (managed(labels) && match && canonicalAbsolute(match[1]) && name === `oma_${hash(catalogHome(match[1]))}_${match[2]}`) roots.add(match[1]);
  }
  const active = new Set(all.filter(row => !stopped(row[3])).map(row => compose.get(row[0])));
  const devActiveAt = (path: string) => stackOperationRunning(join(path, '.oma')) ||
    ['agent.sock', 'supervisor.sock', '.dev-session'].some(file => entry(join(path, '.oma', file)));
  const targets = new Map([...roots].filter(path => path === root || !active.has(path) && !devActiveAt(path))
    .map(path => [hash(catalogHome(path)), path]));
  const devProjects = new Set([...targets.values()].map(devName));
  const catalogProject = (project: string) => {
    const match = /^oma-([a-f0-9]{16})-(.+)$/.exec(project);
    return !!match && targets.has(match[1]) && appId.test(match[2]);
  };
  const owned = (row: Container) => {
    const [, name, labels, state] = row;
    const path = composeRoot(row);
    if (path) return path === root || targets.has(hash(catalogHome(path))) && stopped(state) && !devActiveAt(path);
    const match = /^\/oma-([a-f0-9]{16})-(.+)$/.exec(name);
    if (!match || !managed(labels)) return false;
    const target = targets.get(match[1]);
    if (!target || target !== root && (!stopped(state) || devActiveAt(target))) return false;
    if (['cloudflared', 'cloudflared-net'].includes(match[2])) return tunnelManaged(labels);
    const app = labels?.['oma.tunnel.app'];
    return !!app && appId.test(app) && !!labels?.['oma.instance'] && match[2] === `${app}-tunnel`;
  };
  const selected = all.filter(owned).sort((a, b) => Number(a[1].endsWith('-cloudflared-net')) - Number(b[1].endsWith('-cloudflared-net')));
  const ids = new Set(selected.map(row => row[0]));
  const foreign = all.filter(([id]) => !ids.has(id));
  const standalone = selected.some(row => projectOf(row[2]) === 'oma-console') && !foreign.some(row => projectOf(row[2]) === 'oma-console');
  const composeOwned = (name: string, labels: Labels, key: 'network' | 'volume') => {
    const project = projectOf(labels), item = labels?.[`com.docker.compose.${key}`];
    return (devProjects.has(project) || catalogProject(project) || (standalone && project === 'oma-console')) && !!item &&
      /^[a-zA-Z0-9_-]+$/.test(item) && name === `${project}_${item}`;
  };
  const ownedNetwork = ([, name, labels]: Network) => {
    if (composeOwned(name, labels, 'network')) return true;
    const internal = /^oma_([a-f0-9]{16})_(edge|core_console)$/.exec(name);
    if (internal && managed(labels) && targets.has(internal[1])) return internal[2] === 'edge' || labels?.['oma.core.console'] === internal[1];
    const tunnel = /^oma-([a-f0-9]{16})-tunnel-(origin|egress)$/.exec(name);
    // Reset may remove an older generation with the same proven namespace;
    // normal runtime ownership checks must still reject the mismatched journal.
    return !!tunnel && targets.has(tunnel[1]) && tunnelManaged(labels);
  };
  const networkIds = () => lines(docker('network', 'ls', '-q', '--no-trunc', '--filter', 'type=custom'));
  const networks = inspect<Network>(docker, networkCommand, networkIds()).filter(row =>
    ownedNetwork(row) && Object.keys(row[3] ?? {}).every(id => ids.has(id)));
  const ownedVolume = ([name, driver, labels, options]: Volume) => {
    if (driver !== 'local') return false;
    const plain = !Object.keys(options ?? {}).length;
    if (composeOwned(name, labels, 'volume')) return plain;
    const catalog = /^oma_([a-f0-9]{16})_(.+)$/.exec(name);
    const target = catalog && targets.get(catalog[1]);
    if (!managed(labels) || !catalog || !target) return false;
    const suffix = catalog[2];
    return /^[a-z0-9][a-z0-9_-]*_[a-z0-9][a-z0-9_-]*$/.test(suffix) && (plain ||
      (Object.keys(options!).length === 3 && options!.type === 'none' && options!.o === 'bind' && options!.device === join(catalogHome(target), 'volumes', suffix)));
  };
  const volumes = allVolumes
    .filter(volume => ownedVolume(volume) && !foreign.some(row => row[5]?.some(mount => mount.Type === 'volume' && mount.Name === volume[0])));
  const imageTags = () => lines(docker('image', 'ls', '--all', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}'))
    .map(line => line.split(' '));
  const omaImage = /^(?:(?:ghcr\.io\/openmarketing-agency\/)?oma-console(?:-console)?|oma-stack-console):/;
  const consoleImages = new Set(selected.filter(row => !!composeRoot(row) &&
    /^(?:oma-dev-[a-f0-9]{16}|oma-console)$/.test(projectOf(row[2])) && /-console(?:-\d+)?$/.test(row[1])).map(row => row[4]));
  const tags = imageTags();
  const images = tags.filter(([tag, id]) => !foreign.some(row => row[4] === id) && (omaImage.test(tag) || tag === '<none>:<none>' && consoleImages.has(id)))
    .filter(([tag, id]) => !tag.endsWith(':<none>') || /^sha256:[a-f0-9]{64}$/.test(id) && !tags.some(row => row[1] === id && !row[0].endsWith(':<none>')));

  log(`${apply ? 'Cleanup' : 'Preview'}: OMA Docker resources for ${root}`);
  for (const path of targets.values()) if (path !== root) log(`  old OMA project ${path}`);
  for (const [, name, , state] of selected) log(`  container ${name.slice(1)} (${state})`);
  for (const [, name] of networks) log(`  network   ${name}`);
  for (const [name, , , options] of volumes) log(`  volume    ${name} (${options?.device ? 'bind registration only; host files kept' : 'Docker-stored data will be deleted'})`);
  for (const [tag, id] of images) log(`  image     ${tag.endsWith(':<none>') ? id : tag}`);
  log('Keeps files in .oma, shared upstream images, other active OMA projects and unrelated Docker resources. Docker-stored data in listed volumes is not kept.');
  const devActive = devActiveAt(root);
  if (!selected.length && !networks.length && !volumes.length && !images.length && !devActive) { log('Nothing to clean.'); return; }
  if (devActive) log('  stop      local OMA dev supervisor');
  if (!apply) { log('Run make clean-docker to reset the listed resources.'); return; }

  if (devActive) {
    if (!stopDev) throw new Error('Stop OMA dev before cleanup.');
    await stopDev();
  }
  mkdirSync(oma, { recursive: true, mode: 0o700 });
  await withStackOperation(oma, async () => {
    const release = await acquireLock(home, { pid: process.pid, opId: randomUUID(), command: 'clean-docker', started_at: new Date().toISOString() }, 0);
    const remove = () => {
      const remainingContainers = devActive ? new Set(lines(docker('ps', '-aq', '--no-trunc'))) : ids;
      const remainingNetworks = devActive ? new Set(networkIds()) : new Set(networks.map(row => row[0]));
      for (const [id, name] of selected) {
        if (!remainingContainers.has(id)) continue;
        const [current] = inspect<Container>(docker, containerCommand, [id]);
        if (!current || current[0] !== id || !owned(current)) throw new Error(`${name} changed; run the preview again.`);
        if (!stopped(current[3])) docker('stop', id);
        docker('rm', id);
      }
      for (const [id, name] of networks) {
        if (!remainingNetworks.has(id)) continue;
        const [current] = inspect<Network>(docker, networkCommand, [id]);
        if (!current || current[0] !== id || current[1] !== name || !ownedNetwork(current) || Object.keys(current[3] ?? {}).length) throw new Error(`${name} changed or is in use; run the preview again.`);
        docker('network', 'rm', id);
      }
      for (const volume of volumes) {
        const [name] = volume;
        const [current] = inspect<Volume>(docker, volumeCommand, [name], volumeName);
        if (!current || !ownedVolume(current) || JSON.stringify(current) !== JSON.stringify(volume)) throw new Error(`${name} changed; run the preview again.`);
        docker('volume', 'rm', name); // Never force removal; Docker refuses volumes used by any container.
      }
      const currentImages = imageTags();
      const imageTargets = new Set<string>();
      for (const [tag, id] of images) {
        if (!currentImages.some(row => row[0] === tag && row[1] === id)) throw new Error(`${tag} changed; run the preview again.`);
        imageTargets.add(tag.endsWith(':<none>') ? id : tag);
      }
      for (const target of imageTargets) docker('image', 'rm', '--no-prune', target);
      if (lines(docker('ps', '-aq', '--no-trunc')).some(id => ids.has(id)) ||
        (networks.length && networkIds().some(id => networks.some(row => row[0] === id))) ||
        (volumes.length && lines(docker('volume', 'ls', '-q')).some(name => volumes.some(row => row[0] === name)))) {
        throw new Error('A planned Docker resource still exists.');
      }
      log('OMA Docker cleanup complete.');
    };
    try { release.run(remove); }
    finally { await release(); }
  });
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const [mode] = args;
    if (args.length > 1 || (mode !== undefined && mode !== '--dry-run' && mode !== '--apply')) {
      throw new Error('Usage: bun oma/clean-docker.ts [--dry-run | --apply]');
    }
    const endpoint = localDockerHost((...cmd) => dockerCommand(process.env, ...cmd), process.env);
    const { DOCKER_CONTEXT: _context, DOCKER_HOST: _host, ...env } = process.env;
    console.log(`Docker endpoint: ${endpoint}`);
    const root = realpathSync(join(import.meta.dir, '..'));
    process.chdir(root);
    await cleanDocker(root, (...cmd) => dockerCommand(env, '--host', endpoint, ...cmd), mode === '--apply', console.log, async () => {
      if (!isCheckout(root)) throw new Error('Another OMA operation owns this checkout; stop it before cleanup.');
      if (installedCatalogDocker(root)?.dockerEnv.DOCKER_HOST !== endpoint) {
        throw new Error('The cleanup endpoint does not match the checkout Docker pin. Select the pinned local engine before retrying.');
      }
      await lifecycle('stop', undefined, root);
    });
  } catch (error) {
    console.error(`clean-docker: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
