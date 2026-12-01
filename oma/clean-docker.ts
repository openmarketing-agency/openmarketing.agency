import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock } from '../oma-cli/src/app-manager/core/lock';
import { stopLocalDev } from '../oma-cli/src/local-dev';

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

function dockerCommand(env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = Bun.spawnSync(['docker', ...args], { env, stdin: 'ignore' });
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
  const home = join(oma, 'catalog-apps');
  for (const path of [oma, home, join(home, 'state'), join(home, 'state/lock')]) checkDirectory(path);
  if (['native-install.json', 'oma-native-stack.json', 'oma-stack.json'].some(file => entry(join(oma, file)))) {
    throw new Error('This checkout has an installed OMA stack. Use its own management commands.');
  }
  const namespace = hash(home);
  const catalogPrefix = `oma-${namespace}-`, volumePrefix = `oma_${namespace}_`;
  const devProject = `oma-dev-${hash(root)}`;
  const edge = `${volumePrefix}edge`;
  const catalogProject = (project: string) => project.startsWith(catalogPrefix) && appId.test(project.slice(catalogPrefix.length));
  const knownCompose = (project: string) => project === devProject || catalogProject(project);
  const owned = ([, name, labels]: Container) => {
    const project = projectOf(labels), workdir = labels?.['com.docker.compose.project.working_dir'];
    const config = labels?.['com.docker.compose.project.config_files'];
    if (project === devProject) return workdir === root && config === join(oma, 'compose.local-dev.yaml');
    if (project === 'oma-console') return workdir === root && config === join(root, 'oma-console/compose.dev.yaml');
    if (labels?.['oma.managed'] !== 'true') return false;
    const tunnel = labels['oma.tunnel.app'];
    if (tunnel && appId.test(tunnel)) return !!labels['oma.instance'] && name === `/${catalogPrefix}${tunnel}-tunnel`;
    const app = labels['oma.app'];
    return !!app && appId.test(app) && project === catalogPrefix + app && workdir === join(home, 'apps', app);
  };
  const containerCommand = ['inspect', '--type=container', '--format', containerFormat];
  const networkCommand = ['network', 'inspect', '--format', networkFormat];
  const volumeCommand = ['volume', 'inspect', '--format', volumeFormat];
  const volumeName = /^[a-z0-9][a-z0-9_-]*$/;
  const all = inspect<Container>(docker, containerCommand, lines(docker('ps', '-aq', '--no-trunc')));
  const selected = all.filter(owned);
  const ids = new Set(selected.map(row => row[0]));
  const foreign = all.filter(([id]) => !ids.has(id));
  const standalone = selected.some(row => projectOf(row[2]) === 'oma-console') && !foreign.some(row => projectOf(row[2]) === 'oma-console');
  const composeOwned = (name: string, labels: Labels, key: 'network' | 'volume') => {
    const project = projectOf(labels), item = labels?.[`com.docker.compose.${key}`];
    return (knownCompose(project) || (standalone && project === 'oma-console')) && !!item &&
      /^[a-zA-Z0-9_-]+$/.test(item) && name === `${project}_${item}`;
  };
  const networks = inspect<Network>(docker, networkCommand, lines(docker('network', 'ls', '-q', '--no-trunc', '--filter', 'type=custom')))
    .filter(([, name, labels, attached]) => ((name === edge && labels?.['oma.managed'] === 'true') || composeOwned(name, labels, 'network')) &&
      Object.keys(attached ?? {}).every(id => ids.has(id)));
  const ownedVolume = ([name, driver, labels, options]: Volume) => {
    if (driver !== 'local') return false;
    const plain = !Object.keys(options ?? {}).length;
    if (composeOwned(name, labels, 'volume')) return plain;
    if (labels?.['oma.managed'] !== 'true' || !name.startsWith(volumePrefix)) return false;
    const suffix = name.slice(volumePrefix.length);
    return /^[a-z0-9][a-z0-9_-]*_[a-z0-9][a-z0-9_-]*$/.test(suffix) && (plain ||
      (Object.keys(options!).length === 3 && options!.type === 'none' && options!.o === 'bind' && options!.device === join(home, 'volumes', suffix)));
  };
  const volumes = inspect<Volume>(docker, volumeCommand, lines(docker('volume', 'ls', '-q')).filter(name =>
    name.startsWith(volumePrefix) || name.startsWith(`${devProject}_`) || name.startsWith(catalogPrefix) || (standalone && name.startsWith('oma-console_'))), volumeName)
    .filter(volume => ownedVolume(volume) && !foreign.some(row => row[5]?.some(mount => mount.Type === 'volume' && mount.Name === volume[0])));
  const userImage = `oma-console:dev-${process.getuid?.()}-${process.getgid?.()}`;
  const imageTags = () => lines(docker('image', 'ls', '--no-trunc', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}'))
    .map(line => line.split(' '));
  const images = imageTags().filter(([tag, id]) => (tag === userImage || (standalone && tag === 'oma-console-console:latest' && selected.some(row => row[4] === id))) &&
    !foreign.some(row => row[4] === id));

  log(`${apply ? 'Cleanup' : 'Preview'}: OMA Docker resources for ${root}`);
  for (const [, name, , state] of selected) log(`  container ${name.slice(1)} (${state})`);
  for (const [, name] of networks) log(`  network   ${name}`);
  for (const [name, , , options] of volumes) log(`  volume    ${name} (${options?.device ? 'bind registration only; host files kept' : 'Docker-stored data will be deleted'})`);
  for (const [tag] of images) log(`  image     ${tag}`);
  log('Keeps files in .oma, shared images, and resources of other projects. Docker-stored data in listed volumes is not kept.');
  const devLock = join(oma, '.operation');
  const devActive = !!entry(devLock) || !!entry(join(oma, 'supervisor.sock'));
  if (!selected.length && !networks.length && !volumes.length && !images.length && !devActive) { log('Nothing to clean.'); return; }
  if (devActive) log('  stop      local OMA dev supervisor');
  if (!apply) { log('Run make clean-docker to reset the listed resources.'); return; }

  if (devActive) {
    if (!stopDev) throw new Error('Stop OMA dev before cleanup.');
    await stopDev();
  }
  mkdirSync(oma, { recursive: true, mode: 0o700 });
  mkdirSync(devLock, { mode: 0o700 });
  try {
    const release = await acquireLock(home, { pid: process.pid, opId: randomUUID(), command: 'clean-docker', started_at: new Date().toISOString() }, 0);
    try {
      for (const [id, name] of selected) {
        const [current] = inspect<Container>(docker, containerCommand, [id]);
        if (!current || current[0] !== id || !owned(current)) throw new Error(`${name} changed; run the preview again.`);
        if (!['created', 'exited', 'dead'].includes(current[3])) docker('stop', id);
        docker('rm', id);
      }
      for (const [id, name] of networks) {
        const [current] = inspect<Network>(docker, networkCommand, [id]);
        if (!current || current[1] !== name || Object.keys(current[3] ?? {}).length) throw new Error(`${name} changed or is in use; run the preview again.`);
        docker('network', 'rm', id);
      }
      for (const volume of volumes) {
        const [name] = volume;
        const [current] = inspect<Volume>(docker, volumeCommand, [name], volumeName);
        if (!current || !ownedVolume(current) || JSON.stringify(current) !== JSON.stringify(volume)) throw new Error(`${name} changed; run the preview again.`);
        docker('volume', 'rm', name); // Never force removal; Docker refuses volumes used by any container.
      }
      const currentImages = imageTags();
      for (const [tag, id] of images) {
        if (!currentImages.some(row => row[0] === tag && row[1] === id)) throw new Error(`${tag} changed; run the preview again.`);
        docker('image', 'rm', '--no-prune', tag);
      }
      if (lines(docker('ps', '-aq', '--no-trunc')).some(id => ids.has(id)) ||
        (volumes.length && lines(docker('volume', 'ls', '-q')).some(name => volumes.some(row => row[0] === name)))) {
        throw new Error('A planned Docker resource still exists.');
      }
      log('OMA Docker cleanup complete.');
    } finally { await release(); }
  } finally { rmdirSync(devLock); }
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
    await cleanDocker(root, (...cmd) => dockerCommand(env, '--host', endpoint, ...cmd), mode === '--apply', console.log, stopLocalDev);
  } catch (error) {
    console.error(`clean-docker: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
