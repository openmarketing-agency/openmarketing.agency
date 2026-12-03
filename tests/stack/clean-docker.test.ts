import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanDocker, localDockerHost } from '../../oma/clean-docker';

const checkout = join(import.meta.dir, '../..');

async function fixture(run: (root: string) => void | Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'oma-clean-docker-'));
  try { await run(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test.each([
  { args: ['clean-docker-dry-run'], mode: '--dry-run' },
  { args: ['clean-docker'], mode: '--apply' },
  { args: ['clean-docker', '--dry-run'], mode: '', noRecipe: true },
  { args: ['-n', 'clean-docker'], mode: '', noRecipe: true },
  { args: ['clean-docker', '--apply'], mode: '' },
  { args: ['--', '--apply'], mode: '' },
  { args: ['--', '--dry-run'], mode: '' },
  { args: ['--', '--apply', 'clean-docker'], mode: '' },
  { args: ['clean-docker', '--', '--dry-run', '--apply'], mode: '' },
  { args: ['clean-docker', '--', '--apply', '--dry-run'], mode: '' },
  { args: ['clean-docker', '--', '--apply', '--apply'], mode: '' },
  { args: ['clean-docker', 'build-agent', '--', '--apply'], mode: '' },
  { args: ['clean-docker-dry-run', 'clean-docker'], mode: '' },
  { args: ['clean-docker-apply'], mode: '' },
])('make $args forwards only a valid cleanup mode', ({ args, mode, noRecipe }) => fixture(root => {
  copyFileSync(join(checkout, 'Makefile'), join(root, 'Makefile'));
  const calls = join(root, 'calls');
  writeFileSync(calls, '');
  writeFileSync(join(root, 'bun'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n', { mode: 0o755 });

  const result = Bun.spawnSync([Bun.which('make')!, ...args], { cwd: root, env: { PATH: root, CALLS: calls } });
  expect(readFileSync(calls, 'utf8')).toBe(mode ? `oma/clean-docker.ts ${mode}\n` : '');
  expect(result.exitCode === 0).toBe(Boolean(mode || noRecipe));
}));

test.each([
  { args: [], mode: 'Preview' },
  { args: ['--dry-run'], mode: 'Preview' },
  { args: ['--apply'], mode: 'Cleanup' },
  { args: ['--apply', '--dry-run'], mode: '' },
  { args: ['--dry-run', '--apply'], mode: '' },
  { args: ['--apply', '--apply'], mode: '' },
  { args: ['--apply', 'unexpected'], mode: '' },
  { args: ['--unknown'], mode: '' },
])('bun args=$args selects the cleanup mode before Docker access', ({ args, mode }) => fixture(root => {
  mkdirSync(join(root, 'oma'));
  copyFileSync(join(checkout, 'oma/clean-docker.ts'), join(root, 'oma/clean-docker.ts'));
  symlinkSync(join(checkout, 'oma-cli'), join(root, 'oma-cli'));

  const home = join(realpathSync(root), '.oma/catalog-apps');
  const project = `oma-${createHash('sha256').update(home).digest('hex').slice(0, 16)}-wordpress`;
  const id = 'a'.repeat(64);
  const container = [id, `/${project}-1`, catalogLabels(project, join(home, 'apps/wordpress'), 'wordpress'), 'exited', '', []];
  writeFileSync(join(root, 'calls'), '');
  writeFileSync(join(root, 'docker'), `#!/bin/sh
printf '%s\n' "$*" >> calls
[ "$1" = --host ] && [ "$2" = "$FAKE_HOST" ] || exit 125
shift 2
case "$1 $2" in
  'ps -aq') if [ ! -f removed ]; then printf '%s\n' "$FAKE_ID"; fi ;;
  'inspect --type=container') printf '%s\n' "$FAKE_CONTAINER" ;;
  'network ls'|'volume ls'|'image ls') ;;
  "rm $FAKE_ID") : > removed ;;
  *) exit 125 ;;
esac
`, { mode: 0o755 });

  // Supply a local socket for validation, but put only the Docker stub on PATH.
  const socket = join(root, 's');
  const listener = Bun.listen({ unix: socket, socket: { data() {} } });
  try {
    const endpoint = `unix://${socket}`;
    const result = Bun.spawnSync([process.execPath, 'oma/clean-docker.ts', ...args], { cwd: root, env: {
      PATH: root, DOCKER_HOST: endpoint, FAKE_HOST: endpoint, FAKE_ID: id, FAKE_CONTAINER: JSON.stringify(container),
    } });
    expect(result.exitCode).toBe(mode ? 0 : 1);
    expect(existsSync(join(root, 'removed'))).toBe(mode === 'Cleanup');
    if (mode) {
      expect(result.stdout.toString()).toContain(`${mode}: OMA Docker resources`);
      if (mode === 'Preview') expect(result.stdout.toString()).toContain('Run make clean-docker to reset');
    } else {
      expect(result.stderr.toString()).toContain('Usage: bun oma/clean-docker.ts [--dry-run | --apply]');
      expect(readFileSync(join(root, 'calls'), 'utf8')).toBe('');
    }
  } finally { listener.stop(true); }
}));

const projectLabel = 'com.docker.compose.project';
const workdirLabel = 'com.docker.compose.project.working_dir';
const configLabel = 'com.docker.compose.project.config_files';
const catalogLabels = (project: string, workdir: string, app: string) => ({
  [projectLabel]: project, [workdirLabel]: workdir, 'oma.managed': 'true', 'oma.app': app,
});

function daemon(root: string) {
  const home = join(root, '.oma/catalog-apps');
  const prefix = 'oma-' + createHash('sha256').update(home).digest('hex').slice(0, 16);
  const project = `${prefix}-wordpress`;
  const dev = `oma-dev-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`;
  const catalog = 'a'.repeat(64), console = 'b'.repeat(64), probe = 'c'.repeat(64);
  const network = 'd'.repeat(64), shared = 'e'.repeat(64), unrelated = 'f'.repeat(64);
  const image = `oma-console:dev-${process.getuid?.()}-${process.getgid?.()}`;
  const volumePrefix = `${prefix.replaceAll('-', '_')}_`;
  const volume = `${volumePrefix}wordpress_dbdata`, sharedVolume = `${volumePrefix}wordpress_html`;
  const mount = (Name: string) => ({ Type: 'volume', Name });
  const containers = new Map<string, [string, string, Record<string, string>, string, string, { Type: string; Name: string }[]]>([
    [catalog, [catalog, `/${project}-wordpress`, catalogLabels(project, join(home, 'apps/wordpress'), 'wordpress'), 'running', 'app-image', [mount(volume)]]],
    [console, [console, `/${dev}-console`, { [projectLabel]: dev, [workdirLabel]: root, [configLabel]: join(root, '.oma/compose.local-dev.yaml') }, 'exited', 'dev-image', []]],
    [probe, [probe, '/oma-umami-probe', { [projectLabel]: 'oma-probe', [workdirLabel]: '/another/checkout' }, 'running', 'other-image', [mount(sharedVolume)]]],
  ]);
  const networks = new Map([
    [network, [network, `${project}_default`, { [projectLabel]: project, 'com.docker.compose.network': 'default' }, [catalog]] as const],
    [shared, [shared, `${volumePrefix}edge`, { 'oma.managed': 'true' }, [catalog, probe]] as const],
    [unrelated, [unrelated, 'oma-probe_default', { [projectLabel]: 'oma-probe' }, [probe]] as const],
  ]);
  const volumes = new Map([volume, sharedVolume].map(name => [name, [name, 'local', { 'oma.managed': 'true' }, null, 'created']]));
  const images = new Map([[image, 'dev-image'], ['uma:latest', 'other-image']]);
  const mutations: string[][] = [];
  const docker = (...args: string[]) => {
    if (args[0] === 'ps') return [...containers.keys()].join('\n');
    if (args[0] === 'inspect') return args.slice(4).map(id => JSON.stringify(containers.get(id))).join('\n');
    if (args[0] === 'network' && args[1] === 'ls') return [...networks.keys()].join('\n');
    if (args[0] === 'network' && args[1] === 'inspect') return args.slice(4).map(id => {
      const [key, name, labels, attached] = networks.get(id)!;
      return JSON.stringify([key, name, labels, Object.fromEntries(attached.filter(id => containers.has(id)).map(id => [id, {}]))]);
    }).join('\n');
    if (args[0] === 'volume' && args[1] === 'ls') return [...volumes.keys()].join('\n');
    if (args[0] === 'volume' && args[1] === 'inspect') return args.slice(4).map(name => JSON.stringify(volumes.get(name))).join('\n');
    if (args[0] === 'image' && args[1] === 'ls') return [...images].map(row => row.join(' ')).join('\n');
    mutations.push(args);
    if (args[0] === 'stop') containers.get(args[1]!)![3] = 'exited';
    if (args[0] === 'rm') containers.delete(args[1]!);
    if (args[0] === 'network' && args[1] === 'rm') networks.delete(args[2]!);
    if (args[0] === 'volume' && args[1] === 'rm') volumes.delete(args[2]!);
    if (args[0] === 'image' && args[1] === 'rm') images.delete(args[3]!);
    return '';
  };
  return { docker, mutations, catalog, console, network, volume, sharedVolume, home, image };
}

test('resets the checkout tunnel despite a stale journal, but keeps foreign and unlabelled Docker resources', () => fixture(async root => {
  const home = join(root, '.oma/catalog-apps');
  const prefix = `oma-${createHash('sha256').update(home).digest('hex').slice(0, 16)}`;
  const ownerLabel = 'oma.managed-tunnel.owner';
  const oldOwner = '21111111-1111-4111-8111-111111111111';
  const journalOwner = '32222222-2222-4222-8222-222222222222';
  const labels = { 'oma.managed': 'true', [ownerLabel]: oldOwner };
  const [connector, holder, foreign, unlabelled, origin, egress, foreignNet, unsafe] = '01234567'.split('').map(c => c.repeat(64));
  const containers = new Map([
    [holder, [holder, `/${prefix}-cloudflared-net`, labels, 'running', 'busybox', []]],
    [connector, [connector, `/${prefix}-cloudflared`, labels, 'running', 'cloudflared', []]],
    [foreign, [foreign, '/oma-other-cloudflared', labels, 'running', 'cloudflared', []]],
    [unlabelled, [unlabelled, `/${prefix}-cloudflared-unlabelled`, {}, 'running', 'busybox', []]],
  ]);
  const networks = new Map([
    [origin, [origin, `${prefix}-tunnel-origin`, labels, [holder]] as const],
    [egress, [egress, `${prefix}-tunnel-egress`, labels, [holder]] as const],
    [foreignNet, [foreignNet, 'oma-other-tunnel-origin', labels, [foreign]] as const],
    [unsafe, [unsafe, `oma_${prefix.slice(4)}_edge`, { 'oma.managed': 'true' }, [foreign]] as const],
  ]);
  const calls: string[][] = [];
  const docker = (...args: string[]) => {
    if (args[0] === 'ps') return [...containers.keys()].join('\n');
    if (args[0] === 'inspect') return args.slice(4).map(id => JSON.stringify(containers.get(id))).join('\n');
    if (args[0] === 'network' && args[1] === 'ls') return [...networks.keys()].join('\n');
    if (args[0] === 'network' && args[1] === 'inspect') return args.slice(4).map(id => {
      const [key, name, labels, attached] = networks.get(id)!;
      return JSON.stringify([key, name, labels, Object.fromEntries(attached.filter(id => containers.has(id)).map(id => [id, {}]))]);
    }).join('\n');
    if (args[1] === 'ls') return '';
    calls.push(args);
    if (args[0] === 'rm') containers.delete(args[1]!);
    if (args[0] === 'network' && args[1] === 'rm') networks.delete(args[2]!);
    return '';
  };
  const journal = join(root, '.oma/managed-tunnel/connector.json');
  mkdirSync(join(root, '.oma/managed-tunnel'), { recursive: true });
  writeFileSync(journal, JSON.stringify({ owner: journalOwner }));
  const messages: string[] = [];
  await cleanDocker(root, docker, false, line => messages.push(line));
  for (const suffix of ['cloudflared', 'cloudflared-net', 'tunnel-origin', 'tunnel-egress']) expect(messages.join('\n')).toContain(`${prefix}-${suffix}`);
  expect(messages.join('\n')).not.toMatch(/oma-other|unlabelled|_edge/);
  expect(calls).toEqual([]);

  // The regular shutdown can already remove the connector; the stale holder remains.
  const lock = join(root, '.oma/.operation');
  mkdirSync(lock);
  await cleanDocker(root, docker, true, () => {}, async () => { containers.delete(connector); rmSync(lock, { recursive: true }); });
  expect(calls).toEqual([['stop', holder], ['rm', holder], ['network', 'rm', origin], ['network', 'rm', egress]]);
  expect([...containers.keys()]).toEqual([foreign, unlabelled]);
  expect([...networks.keys()]).toEqual([foreignNet, unsafe]);
  expect(readFileSync(journal, 'utf8')).toBe(JSON.stringify({ owner: journalOwner }));
}));

test('resets this checkout while preserving host files and resources used by unrelated projects', () => fixture(async root => {
  const d = daemon(root);
  mkdirSync(join(d.home, 'apps/wordpress'), { recursive: true });
  const record = join(d.home, 'apps/wordpress/app.lock.json');
  writeFileSync(record, '{}');
  const messages: string[] = [];
  await cleanDocker(root, d.docker, false, line => messages.push(line));
  expect(d.mutations).toEqual([]);
  expect(messages.join('\n')).toContain('Preview');
  expect(messages.join('\n')).toContain('Docker-stored data will be deleted');
  expect(messages.join('\n')).not.toMatch(/oma-umami-probe|oma-probe_default|_edge|wordpress_html/);
  await cleanDocker(root, d.docker, true, () => {});
  expect(d.mutations).toEqual([['stop', d.catalog], ['rm', d.catalog], ['rm', d.console], ['network', 'rm', d.network],
    ['volume', 'rm', d.volume], ['image', 'rm', '--no-prune', d.image]]);
  expect(readFileSync(record, 'utf8')).toBe('{}');
}));

test('resets stopped OMA Compose projects from old checkout paths but not other active installations', () => fixture(async root => {
  const old = join(root, 'removed-checkout'), active = join(root, 'other-running');
  const project = (path: string) => `oma-dev-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`;
  const [oldId, activeId, spoofId, netId] = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
  const image = `sha256:${'e'.repeat(64)}`;
  const labels = (path: string, name = project(path)) => ({ [projectLabel]: name, [workdirLabel]: path,
    [configLabel]: join(path, '.oma/compose.local-dev.yaml') });
  const containers = new Map([
    [oldId, [oldId, `/${project(old)}-console-1`, labels(old), 'exited', image, []]],
    [activeId, [activeId, `/${project(active)}-console-1`, labels(active), 'running', '', []]],
    [spoofId, [spoofId, '/oma-lookalike', labels(old, 'oma-lookalike'), 'exited', '', []]],
  ]);
  let networkExists = true;
  let imageExists = true;
  const docker = (...args: string[]) => {
    if (args[0] === 'ps') return [...containers.keys()].join('\n');
    if (args[0] === 'inspect') return args.slice(4).map(id => JSON.stringify(containers.get(id))).join('\n');
    if (args[0] === 'rm') { expect(args[1]).toBe(oldId); containers.delete(oldId); return ''; }
    if (args[0] === 'network' && args[1] === 'ls') return networkExists ? netId : '';
    if (args[0] === 'network' && args[1] === 'inspect') return JSON.stringify([netId, `${project(old)}_default`,
      { [projectLabel]: project(old), 'com.docker.compose.network': 'default' }, {}]);
    if (args[0] === 'network' && args[1] === 'rm') { expect(args[2]).toBe(netId); networkExists = false; return ''; }
    if (args[0] === 'image' && args[1] === 'ls') return imageExists ? `<none>:<none> ${image}` : '';
    if (args[0] === 'image' && args[1] === 'rm') { expect(args).toEqual(['image', 'rm', '--no-prune', image]); imageExists = false; return ''; }
    return '';
  };
  await cleanDocker(root, docker, true, () => {});
  expect([...containers.keys()]).toEqual([activeId, spoofId]);
  expect(networkExists).toBeFalse();
  expect(imageExists).toBeFalse();
}));

test('refuses a symlinked state directory before performing any mutations', () => fixture(async root => {
  const d = daemon(root);
  mkdirSync(d.home, { recursive: true });
  symlinkSync(root, join(d.home, 'state'));
  await expect(cleanDocker(root, d.docker, true, () => {})).rejects.toThrow(/Unsafe catalog directory/);
  expect(d.mutations).toEqual([]);
}));

test('refuses non-local Docker hosts before daemon inspection', () => {
  expect(() => localDockerHost(() => { throw new Error('unexpected context lookup'); }, { DOCKER_HOST: 'ssh://remote' })).toThrow(/local Unix Docker socket/);
  expect(() => localDockerHost(() => '/tmp/no-docker.sock', { DOCKER_CONTEXT: 'remote' })).toThrow(/local Unix Docker socket/);
});

test('clears a stale Traefik volume registration even when no containers remain', () => fixture(async root => {
  const home = join(root, '.oma/catalog-apps');
  const name = `oma_${createHash('sha256').update(home).digest('hex').slice(0, 16)}_traefik_config`;
  let exists = true;
  const messages: string[] = [];
  const docker = (...args: string[]) => {
    if (args[0] === 'volume' && args[1] === 'ls') return exists ? name : '';
    if (args[0] === 'volume' && args[1] === 'inspect') return JSON.stringify([name, 'local', { 'oma.managed': 'true' },
      { type: 'none', o: 'bind', device: join(home, 'volumes/traefik_config') }, 'created']);
    if (args[0] === 'volume' && args[1] === 'rm') { expect(args).toEqual(['volume', 'rm', name]); exists = false; return ''; }
    return '';
  };
  await cleanDocker(root, docker, false, line => messages.push(line));
  expect(messages.join('\n')).toContain(name);
  expect(exists).toBeTrue();
  await cleanDocker(root, docker, true, () => {});
  expect(exists).toBeFalse();
}));
