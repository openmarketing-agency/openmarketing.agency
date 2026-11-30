import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeAppBackend, workspaceRemovalGuard } from '../src/native-app-manager';

const target = { instance_id: 'inst_fixture', app_id: 'wordpress', deployment_id: 'cd697359-4249-4790-a07c-93de711ef66e' };

test('authenticated loopback binding lookup proceeds only for an explicit negative', async () => {
  const workspaceKey = 'a'.repeat(64);
  let body: unknown = { campaigns: [] }, status = 200;
  const workspace = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    const url = new URL(req.url);
    expect(req.headers.get('authorization')).toBe(`Bearer ${workspaceKey}`);
    expect(url.pathname).toBe(`/workspace/app-deployments/${target.deployment_id}/usage`);
    expect(url.search).toBe('');
    return Response.json(body, { status });
  } });
  try {
    const guard = workspaceRemovalGuard(workspace.port!, workspaceKey);
    await guard(target);
    body = { campaigns: [{ id: 'launch', name: 'Launch' }] };
    await expect(guard(target)).rejects.toThrow(/Disconnect/);
    body = { campaigns: 'unknown' };
    await expect(guard(target)).rejects.toThrow(/Could not verify/);
    status = 404;
    body = { campaigns: [] };
    await expect(guard(target)).rejects.toThrow(/Could not verify/);
    await workspace.stop(true);
    await expect(guard(target)).rejects.toThrow(/Could not verify/);
  } finally { await workspace.stop(true); }
});

test('native adapter uses the selected uninitialized home and its init preview does not write state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oma-native-apps-'));
  try {
    const home = join(root, 'catalog-apps');
    const adapter = createNativeAppBackend(home, async () => { throw new Error('unexpected lookup'); });
    expect(await adapter.inventory()).toEqual({ instance_id: null, initialized: false, apps: [] });
    const { steps } = await adapter.preview({ action: 'init' });
    expect(steps.join('\n')).toMatch(/bundled catalog/);
    expect(steps.join('\n')).toMatch(/Docker Engine.*Compose.*port 80/);
    expect(steps.join('\n')).toMatch(/start Traefik/);
    expect(await Bun.file(join(home, 'omactl.yml')).exists()).toBe(false);
    await expect(adapter.preview({ action: 'install', app_id: 'wordpress' })).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
