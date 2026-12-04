import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNativeAppBackend, workspaceRemovalGuard } from '../src/native-app-manager';
import { serveHostAppManager } from '../src/host-app-manager';
import { Context } from '../src/app-manager/core/context';
import { appReleaseUrl } from '../src/app-manager/core/release-base';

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

test('runtime setup reports orphaned Traefik data without adopting it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oma-native-apps-'));
  const home = join(root, '.oma', 'catalog-apps');
  const ctx = new Context({ home });
  const docker = join(root, 'docker');
  writeFileSync(docker, `#!/bin/sh
case "$1 $2" in
  'version --format') printf '%s\\n' '{"Server":{"Version":"28.0.0"},"Client":{"Context":"test"}}' ;;
  'compose version') printf '%s\\n' '{"version":"2.32.0"}' ;;
  'info --format') printf '%s\\n' '{"MemTotal":17179869184}' ;;
  'ps --filter') printf '%s\\n' '{"Names":"existing-traefik"}' ;;
  'run --pull') exit 1 ;;
  'image inspect') printf '%s\\n' '[]' ;;
  'run --rm'|'compose -f') cat >/dev/null ;;
  'network inspect') printf '%s\\n' '[]' ;;
  'volume ls') printf '%s\\n' '{"Name":"${ctx.volume('traefik', 'config')}"}' ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  const calls: string[][] = [];
  const spawn = Bun.spawn.bind(Bun);
  const mock = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], options: Parameters<typeof spawn>[1]) => {
    if (Array.isArray(argv) && argv[0] === 'docker') {
      calls.push(argv.slice(1));
      return spawn([docker, ...argv.slice(1)], options);
    }
    return spawn(argv, options);
  }) as typeof Bun.spawn);
  const fetch = globalThis.fetch;
  const releaseUrl = appReleaseUrl();
  const clockProbe = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      input === releaseUrl && init?.method === 'HEAD'
        ? Promise.resolve(new Response(null, { headers: { date: new Date().toUTCString() } })) : fetch(input, init),
    { preconnect: fetch.preconnect },
  ));
  const operatorKey = 'a'.repeat(64);
  const server = serveHostAppManager({ port: 0, operatorKey, inventoryKey: 'b'.repeat(64),
    adapter: createNativeAppBackend(home, async () => { throw new Error('unexpected lookup'); }) });
  const call = (path: string, data?: object) => fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: data ? 'POST' : 'GET', headers: { authorization: `Bearer ${operatorKey}`, 'content-type': 'application/json' },
    body: data && JSON.stringify(data),
  });
  try {
    const { plan_id } = await (await call('/apps/plan', { action: 'init' })).json() as { plan_id: string };
    const accepted = await call('/apps/operations', { plan_id });
    expect(accepted.status).toBe(202);
    const { operation_id } = await accepted.json() as { operation_id: string };
    let receipt: { status: string };
    for (let attempt = 0; ; attempt++) {
      receipt = await (await call(`/apps/operations/${operation_id}`)).json() as { status: string };
      if (!['queued', 'running'].includes(receipt.status) || attempt === 199) break;
      await Bun.sleep(10);
    }
    expect(receipt.status).toBe('failed');
    const [journalFile] = readdirSync(ctx.p('state', 'ops'));
    const journal = await Bun.file(ctx.p('state', 'ops', journalFile)).json();
    expect(journal.result).toMatchObject({ code: 'ORPHANED_DATA', message: 'Existing traefik volumes require their saved credentials' });
    expect(calls.filter(([command, arg]) => ['volume', 'network'].includes(command) || (command === 'compose' && arg !== '-f'))).toEqual([
      ['compose', 'version', '--format', 'json'], ['network', 'inspect', ctx.edgeNetwork, '--format', 'json'], ['volume', 'ls', '--format', 'json'],
    ]);
    expect(existsSync(ctx.p('omactl.yml'))).toBe(false);
    expect(existsSync(ctx.p('apps', 'traefik', '.env'))).toBe(false);
    expect(receipt).toMatchObject({
      operation_id, status: 'failed', error_code: 'ORPHANED_DATA',
      progress: [
        { stage: 'checking_host', status: 'succeeded' }, { stage: 'preparing_runtime', status: 'succeeded' },
        { stage: 'creating_network', status: 'succeeded' }, { stage: 'loading_catalog', status: 'succeeded' },
      ],
    });
  } finally {
    await server.close();
    clockProbe.mockRestore();
    mock.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
