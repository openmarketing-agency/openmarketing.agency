import { afterEach, expect, spyOn, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { readEnv, writeJson } from '../../src/app-manager/core/fs';
import { loadManifest } from '../../src/app-manager/catalog';
import { renderApp } from '../../src/app-manager/apps/render';
import { provisionShlink } from '../../src/app-manager/shlink-provision';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true }); });

async function manager() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shlink-provision-'));
  dirs.push(dir);
  const ctx = new Context({ home: dir });
  await fs.cp('catalog', ctx.p('catalog'), { recursive: true });
  await ctx.saveConfig({
    instance_id: 'inst_test', base_domain: 'example.test',
    ingress: { http_port: 18080, https_port: 18443, private_port: 18090, tls: 'acme', acme_email: 'ops@example.test' },
    channel: 'pinned', release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' },
    heartbeat: { url: null },
  });
  await writeJson(ctx.p('state', 'catalog.lock.json'), { version: '1.0', channel: 'pinned', sha256: '', signature: false });
  return ctx;
}

// Docker that lists the given Compose services; every other call succeeds with no output.
async function docker(rows: { Service: string; State: string; Health: string }[]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shlink-docker-'));
  dirs.push(dir);
  const listing = rows.map((row) => JSON.stringify({ ...row, Labels: '' })).join('\\n');
  await fs.writeFile(path.join(dir, 'docker'), `#!/bin/sh\ncase " $* " in *' ps --all --format json '*) printf '%b\\n' '${listing}' ;; esac\nexit 0\n`, { mode: 0o700 });
  const spawn = Bun.spawn.bind(Bun);
  return spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: any) => {
    if (Array.isArray(argv) && argv[0] === 'docker') argv = [path.join(dir, 'docker'), ...argv.slice(1)];
    return spawn(argv, options);
  }) as typeof Bun.spawn);
}

const healthy = [{ Service: 'shlink', State: 'running', Health: 'healthy' }, { Service: 'db', State: 'running', Health: 'healthy' }];

test('Shlink provisioning hands Workspace only the exact, healthy deployment its generated API key', async () => {
  const ctx = await manager();
  let mock = await docker([]);
  let app;
  try { app = await renderApp(ctx, await loadManifest(ctx.p('catalog'), 'shlink')); } finally { mock.mockRestore(); }
  const target = { instance_id: 'inst_test', app_id: 'shlink' as const, deployment_id: app.deployment_id! };
  const key = (await readEnv(ctx.p('apps', 'shlink', '.env'))).SHLINK_API_KEY;
  expect(key).toMatch(/^[A-Za-z0-9_-]{64}$/);

  mock = await docker(healthy);
  try {
    expect(await provisionShlink(ctx, target)).toEqual({ api_key: key });
    await expect(provisionShlink(ctx, { ...target, deployment_id: '70ac0e92-590e-49a9-a815-d24a52a7b1fc' }))
      .rejects.toMatchObject({ code: 'SHLINK_TARGET_CHANGED' });
    await expect(provisionShlink(ctx, { ...target, instance_id: 'inst_other' })).rejects.toMatchObject({ code: 'SHLINK_TARGET_CHANGED' });
    await expect(provisionShlink(ctx, { ...target, app_id: 'listmonk' } as never)).rejects.toMatchObject({ code: 'SHLINK_TARGET_CHANGED' });
  } finally { mock.mockRestore(); }

  // A key is handed over only while both Shlink and its database are up and healthy.
  for (const rows of [[healthy[0], { ...healthy[1], Health: 'starting' }], [healthy[0]], [{ ...healthy[0], State: 'exited' }, healthy[1]]]) {
    mock = await docker(rows);
    try {
      await expect(provisionShlink(ctx, target)).rejects.toMatchObject({ code: 'SHLINK_PROVISION_UNAVAILABLE' });
    } finally { mock.mockRestore(); }
  }
});
