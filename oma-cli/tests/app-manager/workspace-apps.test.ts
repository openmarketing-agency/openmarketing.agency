import { afterEach, expect, spyOn, test } from 'bun:test';
import { parse } from 'yaml';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { acquireLock } from '../../src/app-manager/core/lock';
import { writeJson } from '../../src/app-manager/core/fs';
import { loadManifest } from '../../src/app-manager/catalog';
import { renderApp } from '../../src/app-manager/apps/render';
import { inventory, migrateDeployments, perform, planInstall, rename } from '../../src/app-manager/workspace-apps';
import { restoreData } from '../../src/app-manager/backup';
import { mutate, planFor } from '../../src/app-manager/core/operation';
import { tar } from '../../src/app-manager/core/tar';
import { initGit, commit } from '../../src/app-manager/core/history';
import { updateOne } from '../../src/app-manager/update';
import { type InstalledApp } from '../../src/app-manager/schemas';

const dirs: string[] = [];
const invalidId = '70ac0e92-590e-49a9-a815-d24a52a7b1fc';
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
async function home() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-apps-'));
  dirs.push(dir);
  return new Context({ home: dir });
}
async function manager() {
  const ctx = await home();
  await fs.cp('catalog', ctx.p('catalog'), { recursive: true });
  await ctx.saveConfig({
    instance_id: 'inst_test', base_domain: 'localhost',
    ingress: { http_port: 18080, https_port: 18443, tls: 'off', acme_email: null },
    channel: 'pinned', release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' },
    heartbeat: { url: null },
  });
  await writeJson(ctx.p('state', 'catalog.lock.json'), { version: '1.0', channel: 'pinned', sha256: '', signature: false });
  return ctx;
}
async function slot(ctx: Context, id: string, fields: Partial<InstalledApp> = {}) {
  const manifest = await loadManifest(ctx.p('catalog'), id);
  await writeJson(ctx.p('apps', id, 'app.lock.json'), {
    id, manifest, version: manifest.version, catalog: '1.0', fingerprint: '',
    desired_state: 'running', state: 'running', links: {}, domains: {}, outputs: [],
    installed_at: 'before', updated_at: 'before', last_verify: null, last_backup: null, ...fields,
  });
}

test('legacy inventory does not mutate or misreport a slot as not installed; migration waits for the lock and runs once', async () => {
  const ctx = await manager();
  await slot(ctx, 'wordpress');
  const file = ctx.p('apps', 'wordpress', 'app.lock.json');
  const before = await fs.readFile(file, 'utf8');
  await expect(inventory(ctx)).rejects.toMatchObject({ code: 'DEPLOYMENT_MIGRATION_REQUIRED' });
  expect(await fs.readFile(file, 'utf8')).toBe(before);
  const release = await acquireLock(ctx.home, { pid: process.pid, command: 'test', opId: 'test', started_at: 'now' }, 100);
  try {
    await expect(migrateDeployments(new Context({ home: ctx.home, lockTimeout: '0.01' }))).rejects.toMatchObject({ code: 'LOCK_HELD' });
    expect(await fs.readFile(file, 'utf8')).toBe(before);
  } finally {
    await release();
  }
  const other = new Context({ home: ctx.home });
  await Promise.all([migrateDeployments(ctx), migrateDeployments(other)]);
  const migrated = await fs.readFile(file, 'utf8');
  const { deployment_id, deployment_name, ...unchanged } = JSON.parse(migrated);
  expect(deployment_id).toMatch(/^[a-f0-9-]{36}$/);
  expect(deployment_name).toMatch(/^[a-z]+-[a-z]+$/);
  expect(unchanged).toEqual(JSON.parse(before));
  await migrateDeployments(ctx);
  expect(await fs.readFile(file, 'utf8')).toBe(migrated);
});

test('rename changes only the label, validates the deployment tuple and excludes case-insensitive collisions', async () => {
  const ctx = await manager();
  const target = { instance_id: 'inst_test', app_id: 'wordpress', deployment_id: randomUUID() };
  await slot(ctx, 'wordpress', { deployment_id: target.deployment_id, deployment_name: 'calm-cedar' });
  await slot(ctx, 'ghost', { deployment_id: randomUUID(), deployment_name: 'North Blog' });
  const before = await ctx.app('wordpress');
  for (const input of [
    { deployment_name: 'north blog' }, { deployment_name: 'bad\nlabel' }, { deployment_name: 'ok\n' }, { deployment_name: 'x'.repeat(81) },
    { deployment_name: 'company', deployment_id: invalidId }, { deployment_name: 'company', instance_id: 'other' },
    { deployment_name: 'company', app_id: 'ghost' },
  ]) await expect(rename(ctx, { ...target, ...input })).rejects.toBeDefined();
  expect(await ctx.app('wordpress')).toEqual(before);
  await rename(ctx, { ...target, deployment_name: '  Company Blog  ' });
  expect(await ctx.app('wordpress')).toEqual({ ...before, deployment_name: 'Company Blog' });
});

test('render preserves the current deployment; recreation of a slot gets a fresh ID', async () => {
  const ctx = await manager();
  const manifest = await loadManifest(ctx.p('catalog'), 'wordpress');
  const original = await renderApp(ctx, manifest);
  expect(original.deployment_id).toMatch(/^[a-f0-9-]{36}$/);
  await rename(ctx, { instance_id: 'inst_test', app_id: manifest.id, deployment_id: original.deployment_id!, deployment_name: 'Company Blog' });
  expect(await renderApp(ctx, { ...manifest, version: 'new' })).toMatchObject({
    deployment_id: original.deployment_id, deployment_name: 'Company Blog', version: 'new',
  });
  await fs.rm(ctx.appDir(manifest.id), { recursive: true });
  expect((await renderApp(ctx, manifest)).deployment_id).not.toBe(original.deployment_id!);
});

async function fakeDocker(ctx: Context, body: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-docker-'));
  dirs.push(dir);
  const log = ctx.p('calls');
  await fs.writeFile(path.join(dir, 'docker'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n${body}\n`, { mode: 0o700 });
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: any) => {
    if (Array.isArray(argv) && argv[0] === 'docker') argv = [path.join(dir, 'docker'), ...argv.slice(1)];
    return spawn(argv, options);
  }) as typeof Bun.spawn);
  return {
    calls: () => fs.readFile(log, 'utf8').catch(() => ''),
    restore: () => mock.mockRestore(),
  };
}

test('workspace install preview is non-mutating and rejects stale catalog or unapproved settings', async () => {
  const ctx = await manager();
  const base = { instance_id: 'inst_test', app_id: 'wordpress' };
  await expect(planInstall(ctx, { ...base, settings: { COMPOSE_FILE: '/path/compose.yml' } })).rejects.toMatchObject({ code: 'INVALID_INSTALL_SETTINGS' });
  await expect(planInstall(ctx, { ...base, settings: { PUBLIC_URL: 'https://other.example' } })).rejects.toMatchObject({ code: 'INVALID_INSTALL_SETTINGS' });
  const settings = { WORDPRESS_SITE_TITLE: 'Marketing Blog' };
  const plan = await planInstall(ctx, { ...base, settings });
  expect(plan.dependencies).toEqual(['traefik']);
  expect(JSON.stringify(plan)).not.toContain(settings.WORDPRESS_SITE_TITLE);
  expect(await ctx.apps()).toEqual([]);
  expect(await fs.readdir(ctx.p('state'))).toEqual(['catalog.lock.json']);
  const action = { ...base, settings, action: 'install' as const, revision: plan.revision };
  await expect(perform(ctx, { ...action, settings: { WORDPRESS_SITE_TITLE: 'Changed' } })).rejects.toMatchObject({ code: 'INSTALL_PLAN_STALE' });
  await fs.appendFile(ctx.p('catalog', 'apps', 'wordpress', 'compose.yml'), '\n# catalog changed\n');
  await expect(perform(ctx, action)).rejects.toMatchObject({ code: 'INSTALL_PLAN_STALE' });
  const existing = { deployment_id: randomUUID(), deployment_name: 'Another Installer' };
  await slot(ctx, 'wordpress', existing);
  expect(await perform(ctx, action)).toMatchObject({ deployment_id: existing.deployment_id });
});

test('workspace lifecycle targets the current deployment, keeps names, and removes without purging volumes', async () => {
  const ctx = await manager();
  const installed = await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'wordpress'));
  const target = { instance_id: 'inst_test', app_id: installed.id, deployment_id: installed.deployment_id! };
  await slot(ctx, 'traefik', { deployment_id: randomUUID(), deployment_name: 'Quiet Harbor' });
  const fake = await fakeDocker(ctx, `case " $* " in
    ' info --format json '*) printf '%s\\n' '{"MemTotal":17179869184}' ;;
    ' run --pull missing '*) printf '%s\\n' '{"memory_mb":16384,"disk_mb":65536}' ;;
    *' ps --all --format json '*) printf '%s\\n' '[{"Service":"wordpress","State":"running","Health":"healthy"}]' ;;
    esac`);
  try {
    const lock = await acquireLock(ctx.home, { pid: process.pid, command: 'test', opId: 'test', started_at: 'now' }, 100);
    try {
      const stopping = perform(ctx, { ...target, action: 'stop' });
      await ctx.saveApp({ ...installed, deployment_id: randomUUID() });
      await lock();
      await expect(stopping).rejects.toMatchObject({ code: 'DEPLOYMENT_MISMATCH' });
      expect(await fake.calls()).toBe('');
    } finally {
      await lock();
    }
    await ctx.saveApp(installed);
    for (const action of ['stop', 'start', 'restart'] as const) {
      await perform(ctx, { ...target, action });
      expect(await ctx.app(installed.id)).toMatchObject({ deployment_id: installed.deployment_id, deployment_name: installed.deployment_name,
        desired_state: action === 'stop' ? 'stopped' : 'running' });
    }
    const env = await fs.readFile(ctx.p('apps', installed.id, '.env'), 'utf8');
    const bound = new Error('binding guard denied');
    const previous = await fake.calls();
    await expect(perform(ctx, { ...target, action: 'remove' }, { beforeRemove: async (selected) => {
      expect(selected).toEqual(target);
      throw bound;
    } })).rejects.toBe(bound);
    expect(await fake.calls()).toBe(previous);
    await perform(ctx, { ...target, action: 'remove' });
    expect(await ctx.appOrNull(installed.id)).toBeNull();
    expect(await fs.readFile(ctx.p('apps', installed.id, '.env'), 'utf8')).toBe(env);
    expect(await fake.calls()).toMatch(/\bdown\n/);
    expect(await fake.calls()).not.toContain('--volumes');
    const request = { instance_id: target.instance_id, app_id: target.app_id };
    const { revision } = await planInstall(ctx, request);
    const installedAgain = await perform(ctx, { ...request, action: 'install', revision });
    expect(installedAgain.deployment_id).not.toBe(target.deployment_id);
    expect(await fs.readFile(ctx.p('apps', installed.id, '.env'), 'utf8')).toBe(env);
    expect(await perform(ctx, { ...request, action: 'install', revision })).toMatchObject({ ...installedAgain, already_installed: true });
  } finally { fake.restore(); }
});

test('failed upgrade rolls back the version without restoring the historical display name', async () => {
  const ctx = await manager();
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, backup: { ...config.backup, repository: ctx.p('backup') } });
  await fs.mkdir(ctx.p('secrets'), { recursive: true });
  await fs.writeFile(ctx.p('secrets', 'backup.env'), 'RESTIC_PASSWORD=fixture-only\n');
  const manifest = await loadManifest(ctx.p('catalog'), 'testclient');
  const original = await renderApp(ctx, manifest);
  await initGit(ctx);
  await commit(ctx, 'fixture version');
  await rename(ctx, { instance_id: config.instance_id, app_id: original.id, deployment_id: original.deployment_id!, deployment_name: 'Current Name' });
  await fs.writeFile(ctx.p('snapshot.json'), JSON.stringify(original));
  const file = ctx.p('catalog', 'apps', original.id, 'manifest.yml');
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace(/^version:.*$/m, 'version: 99.0.0'));
  const fake = await fakeDocker(ctx, `case " $* " in
    *' backup --json '*) printf '%s\\n' '{"message_type":"summary","snapshot_id":"before-update","data_added":0}' ;;
    *' dump '*) cat '${ctx.p('snapshot.json')}' ;;
    *' ps --all --format json '*) printf '%s\\n' '[{"Service":"testclient","State":"running"}]' ;;
    *' config --format json '*) exit 1 ;;
    esac`);
  try {
    const result = await mutate(ctx, planFor('update', [original.id], []), {}, (op) => updateOne(ctx, original.id, op));
    expect(result).toMatchObject({ ok: false, error: 'Update failed; previous version and data restored' });
    expect(await ctx.app(original.id)).toMatchObject({ version: original.version, deployment_id: original.deployment_id, deployment_name: 'Current Name' });
  } finally { fake.restore(); }
});

test('restore with config publishes only the target identity even when the snapshot has another identity or none', async () => {
  const ctx = await manager();
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, backup: { ...config.backup, repository: ctx.p('backup') } });
  await fs.mkdir(ctx.p('secrets'), { recursive: true });
  await fs.writeFile(ctx.p('secrets', 'backup.env'), 'RESTIC_PASSWORD=fixture-only\n');
  const target = await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'testclient'));
  const fake = await fakeDocker(ctx, `case " $* " in
    *' dump '*) cat '${ctx.p('snapshot.json')}' ;;
    ' cp '*) cat '${ctx.p('snapshot.tar')}' ;;
    *' ps --all --format json '*) printf '%s\\n' '[{"Service":"testclient","State":"running"}]' ;;
    esac`);
  try {
    for (const old of [{ deployment_id: randomUUID(), deployment_name: 'Snapshot Name' }, { deployment_id: undefined, deployment_name: undefined }]) {
      const snapshot = JSON.stringify({ ...target, version: 'old', ...old });
      await fs.writeFile(ctx.p('snapshot.json'), snapshot);
      await fs.writeFile(ctx.p('snapshot.tar'), tar({
        'app.lock.json': snapshot, '.env': 'DEMO=fixture\n',
        'compose.yml': await fs.readFile('catalog/apps/testclient/compose.yml'),
        'compose.generated.yml': await fs.readFile(ctx.p('apps', target.id, 'compose.generated.yml')),
        'hooks/verify.sh': await fs.readFile('catalog/apps/testclient/hooks/verify.sh'),
      }));
      await mutate(ctx, planFor('restore', [target.id], []), {}, (op) => restoreData(ctx, target.id, 'test', true, op));
      expect(await ctx.app(target.id)).toMatchObject({ version: 'old', deployment_id: target.deployment_id, deployment_name: target.deployment_name });
    }
  } finally { fake.restore(); }
});

test('inventory reports observed health without exposing private manifest, settings, or an unsafe URL', async () => {
  const ctx = await manager();
  const manifest = await loadManifest(ctx.p('catalog'), 'wordpress');
  await slot(ctx, 'wordpress', {
    deployment_id: randomUUID(), deployment_name: 'Calm Cedar', state: 'stopped',
    manifest: { ...manifest, routes: [{ ...manifest.routes[0], host: 'user:secret@website.example/path' }] },
  });
  const read = async (rows: unknown[]) => inventory(ctx, async () => rows);
  const result = await read([{ State: 'running', Health: 'starting', Service: 'wordpress' }]);
  const row = result.apps.find((app) => app.app_id === 'wordpress')!;
  expect(row.deployment).toMatchObject({ state: 'starting', url: null });
  expect(row.settings).toContainEqual({ name: 'WORDPRESS_SITE_TITLE', required: false, default: 'OMA WordPress' });
  expect(JSON.stringify(result)).not.toMatch(/hooks|WORDPRESS_AUTH_KEY|user:secret|main_service/);
  expect((await read([{ State: 'running', Health: 'healthy', Service: 'wordpress' }])).apps.find((app) => app.app_id === 'wordpress')?.deployment?.state).toBe('running');
  expect((await read([{ State: 'running', Health: 'unhealthy', Service: 'wordpress' }])).apps.find((app) => app.app_id === 'wordpress')?.deployment?.state).toBe('unhealthy');
  expect((await inventory(ctx, async () => { throw Error('private Docker details'); })).apps.find((app) => app.app_id === 'wordpress')?.deployment?.state).toBe('unknown');
});

test('localhost ingress publishes on loopback and WordPress local mode requires an observed private binding', async () => {
  const ctx = await manager();
  const traefik = await loadManifest(ctx.p('catalog'), 'traefik');
  const wordpress = await loadManifest(ctx.p('catalog'), 'wordpress');
  const config = await ctx.config();
  const fake = await fakeDocker(ctx, `case " $* " in
    *' ps --all --format json '*) cat '${ctx.p('publishers.json')}' ;;
    esac`);
  const generated = async (id: string) => parse(await fs.readFile(ctx.p('apps', id, 'compose.generated.yml'), 'utf8')).services;
  const publish = (host: string) => fs.writeFile(ctx.p('publishers.json'), JSON.stringify([{
    Service: 'traefik', State: 'running', Publishers: [{ URL: host, PublishedPort: 18080, TargetPort: 80, Protocol: 'tcp' }],
  }]));
  try {
    await renderApp(ctx, traefik);
    expect((await generated('traefik')).traefik.ports).toEqual(['127.0.0.1:18080:80']);
    await publish('0.0.0.0');
    await renderApp(ctx, wordpress);
    expect((await generated('wordpress')).wordpress.environment?.OMA_WORDPRESS_LOCAL_ONLY).toBeUndefined();
    await publish('127.0.0.1');
    await renderApp(ctx, wordpress);
    const services = await generated('wordpress');
    expect(services.wordpress.environment.OMA_WORDPRESS_LOCAL_ONLY).toBe('1');
    expect(services.wpcli.environment.OMA_WORDPRESS_LOCAL_ONLY).toBe('1');
    expect(services.db.environment?.OMA_WORDPRESS_LOCAL_ONLY).toBeUndefined();
    await ctx.saveConfig({ ...config, base_domain: 'example.test', ingress: { ...config.ingress, tls: 'acme' } });
    await renderApp(ctx, traefik);
    expect((await generated('traefik')).traefik.ports).toEqual(['18080:80', '18443:443']);
    await renderApp(ctx, wordpress);
    expect((await generated('wordpress')).wordpress.environment?.OMA_WORDPRESS_LOCAL_ONLY).toBeUndefined();
  } finally { fake.restore(); }
});
