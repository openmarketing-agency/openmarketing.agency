import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { appPath, loadManifest } from '../../src/app-manager/catalog';
import type { InstalledApp } from '../../src/app-manager/schemas';

const catalog = new URL('../../catalog', import.meta.url).pathname;
export const containerId = (n: number) => n.toString(16).padStart(64, '0');

type Container = {
  project: string; app: string; service: string; container_id: string; state: string;
  health?: string; exit_code?: number; oom_killed?: boolean; restarts?: number;
  oneOff?: boolean; managed?: boolean;
};
type Scenario = {
  containers?: Container[]; services?: Record<string, string[]>;
  startupErrors?: Record<string, string>; startError?: boolean; unavailable?: boolean; versionError?: string; hang?: string; pluginHang?: string;
};

export async function catalogFixture(run: (fixture: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'oma-catalog-docker-'));
  try { await run(await setup(await realpath(root))); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function setup(root: string) {
  const oma = join(root, '.oma');
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  const path = join(root, 'docker'), log = join(root, 'docker.log'), state = join(root, 'docker.json');
  const script = join(root, 'docker.js');
  const docker = { dockerBinary: path, dockerEnv: {
    DOCKER_HOST: 'unix:///pinned-fixture.sock', FIXTURE_BUN: process.execPath, FIXTURE_SCRIPT: script,
    FIXTURE_LOG: log, FIXTURE_STATE: state,
  } };
  await writeFile(path, '#!/bin/sh\nexec "$FIXTURE_BUN" "$FIXTURE_SCRIPT" "$@"\n', { mode: 0o700 });
  await writeFile(log, '');
  await writeFile(state, '{}');
  await writeFile(script, `
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    const args = process.argv.slice(2), env = process.env;
    if (env.DOCKER_HOST !== 'unix:///pinned-fixture.sock' || env.DOCKER_CONTEXT) process.exit(99);
    const scenario = JSON.parse(readFileSync(env.FIXTURE_STATE, 'utf8'));
    const command = args[0] === 'compose' ? ['config', 'up', 'stop', 'version'].find(s => args.includes(s)) : args[0];
    const project = args[args.indexOf('-p') + 1];
    const plugin = scenario.pluginHang === command && Bun.spawn(['/bin/sleep', '5'], { stdout: 'inherit', stderr: 'inherit' });
    appendFileSync(env.FIXTURE_LOG, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
    if (plugin) await plugin.exited;
    if (scenario.hang === command) await Bun.sleep(60_000);
    const fail = (message) => { console.error(message); process.exit(1); };
    if (command === 'config') {
      if (!args.includes('--services') && !args.includes('--quiet')) fail('expected targeted service list or validation');
      for (const service of scenario.services?.[project] ?? []) console.log(service);
    } else if (command === 'up') {
      if (scenario.unavailable) fail('private connection diagnostics');
      if (scenario.startupErrors?.[project]) fail(scenario.startupErrors[project]);
    } else if (command === 'start') {
      if (scenario.startError) fail('private start failure');
      for (const id of args.slice(1)) {
        const target = scenario.containers?.find(c => c.container_id === id && c.state === 'exited');
        if (!target) fail('expected an exited container');
        target.state = 'running';
        target.health = 'healthy';
      }
      writeFileSync(env.FIXTURE_STATE, JSON.stringify(scenario));
    } else if (command === 'ps') {
      if (scenario.unavailable) fail('fixture private daemon error');
      for (const c of scenario.containers ?? []) {
        const labels = ['com.docker.compose.project=' + c.project, 'oma.app=' + c.app,
          'oma.managed=' + (c.managed !== false), 'com.docker.compose.oneoff=' + (c.oneOff ? 'True' : 'False')];
        if (args.some((arg, i) => arg === '--filter' && !labels.some(l => args[i+1] === 'label=' + l))) continue;
        console.log(JSON.stringify({ container_id: c.container_id, service: c.service }));
      }
    } else if (command === 'inspect') {
      if (scenario.unavailable) fail('fixture private daemon error');
      for (const c of scenario.containers ?? []) if (args.includes(c.container_id)) {
        console.log(JSON.stringify({ ...c, exit_code: c.exit_code ?? 0, oom_killed: c.oom_killed ?? false,
          restarts: c.restarts ?? 0, extra: 'fixture-private-log-output' }));
      }
    } else if (command === 'version') {
      if (args[0] === 'version' && scenario.versionError) fail(scenario.versionError);
      if (args[0] === 'version' && scenario.unavailable) fail('Cannot connect to the Docker daemon at unix:///pinned-fixture.sock. Private diagnostics.');
      console.log('28.0.0');
    } else if (command !== 'stop') fail('unexpected docker command');
  `);
  return { oma, ctx, docker, async calls(): Promise<{ args: string[]; cwd: string }[]> {
    return (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  }, setScenario: (scenario: Scenario) => writeFile(state, JSON.stringify(scenario)),
  configure: () => ctx.saveConfig({ instance_id: 'inst_fixture', base_domain: 'localhost',
    ingress: { http_port: 18080, https_port: 18443, private_port: 8090, tls: 'off', acme_email: null }, channel: 'pinned',
    release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } }),
  async install(id: string, overrides: Partial<InstalledApp> = {}) {
    const manifest = await loadManifest(catalog, id), dir = ctx.appDir(id);
    const deployment_id = randomUUID();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'compose.yml'), await readFile(join(await appPath(catalog, id), 'compose.yml')));
    await writeFile(join(dir, 'compose.generated.yml'), 'services: {}\n');
    await writeFile(join(dir, '.env'), '');
    await ctx.saveApp({ id, manifest, version: manifest.version, catalog: 'fixture', fingerprint: '', deployment_id,
      desired_state: 'running', state: 'running', links: {}, domains: {}, outputs: [], installed_at: 'before',
      updated_at: 'before', last_verify: null, last_backup: null, ...overrides });
    return deployment_id;
  } };
}
