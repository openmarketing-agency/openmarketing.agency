import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { readConsoleEditPolicy, setConsoleEditPolicy } from '../src/console-edit-policy';
import { defineCredentialAdapter, serveHostAppManager, wordpressCredentialSchema, type AppManagerBackend } from '../src/host-app-manager';
import { createHostingSettingsControl } from '../src/hosting-settings';
import { queueHostingApply, runQueuedHostingApply } from '../src/hosting-settings-apply';
import { nativeDeploymentSettings } from '../src/native-compose';
import { verifyPublicTargets } from '../src/public-access-check';

const operator = 'a'.repeat(64), reader = 'b'.repeat(64), provisioner = 'c'.repeat(64);
const uninitialized = { instance_id: null, initialized: false, apps: [] };
const init = { action: 'init' };
const backend = (patch: Partial<AppManagerBackend> = {}): AppManagerBackend => ({
  inventory: async () => uninitialized,
  preview: async () => ({ steps: ['Initialize'], revision: 'baseline' }),
  execute: async () => {}, ...patch,
});
async function withBridge(use: (request: (path: string, key?: string, body?: unknown) => Promise<Response>) => Promise<void>, adapter = backend(), now?: () => number, provisionKey?: string,
  hosting?: Parameters<typeof serveHostAppManager>[0]['hosting']) {
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, adapter, now, provisionKey, hosting });
  try {
    expect(server.hostname).toBe('127.0.0.1');
    await use((path, key, body) => fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
    }));
  } finally { await server.close(); }
}

test('the private hosting bridge accepts only operator credentials and strict change fields', async () => {
  const baseline = { mode: 'local' as const, consoleUrl: 'http://localhost:3000', managed: false, applied: true };
  const plan = { action: 'plan', mode: 'direct', consoleUrl: 'https://console.example.test' };
  let changes = 0;
  await withBridge(async request => {
    const path = '/console/hosting';
    expect((await request(path)).status).toBe(401);
    expect((await request(path, reader)).status).toBe(403);
    expect((await request(path, provisioner, plan)).status).toBe(403);
    expect((await request(path, operator, { ...plan, appDomains: ['blocked.test'] })).status).toBe(422);
    expect(await (await request(path, operator)).json()).toEqual(baseline);
    expect((await request(path, operator, plan)).status).toBe(200);
    expect(changes).toBe(1);
  }, backend(), undefined, provisioner, {
    async status() { return baseline; },
    async change(input) {
      expect(input).toEqual(plan);
      changes++;
      return { ...baseline, mode: 'direct', consoleUrl: 'https://console.example.test', applied: false, appDomains: [], dnsRequired: true };
    },
  });
});

test('host bridge reads Console editing policies on every request and blocks both hosting write paths', async () => {
  const oma = await mkdtemp(join(tmpdir(), 'oma-console-policy-'));
  const base = { mode: 'local' as const, consoleUrl: 'http://localhost:3000', managed: false, applied: true };
  const calls: string[] = [];
  const response = { routes: [] };
  const adapter = backend({ domains: { list: async () => response, async change() { calls.push('domains'); return response; } } });
  const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, adapter, consolePolicy: () => readConsoleEditPolicy(oma),
    hosting: { status: async () => base, async change() { calls.push('hosting'); return { ...base, appDomains: [], dnsRequired: false }; } },
    consoleDomain: { status: async () => ({ url: base.consoleUrl, applied: true }), async stage(url) { calls.push('legacy'); return { url, applied: false }; } },
  });
  const request = (path: string, body?: object, key = operator) => fetch(`http://127.0.0.1:${server.port}${path}`, {
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const hosting = '/console/hosting', legacy = '/console/domain', domains = '/apps/wordpress/domains';
  const plan = { action: 'plan', mode: 'local' }, add = { action: 'add', route: 'web', host: 'news.example.test' };
  try {
    expect((await request(hosting, plan)).status).toBe(200);
    await setConsoleEditPolicy(oma, 'settings.hosting', false);
    expect(await (await request(hosting)).json()).toEqual({ ...base, editable: false });
    expect((await request(hosting, { ...plan, action: 'apply' })).status).toBe(403);
    expect((await request(legacy, { url: base.consoleUrl })).status).toBe(403);
    expect((await request(domains, add)).status).toBe(200);
    await setConsoleEditPolicy(oma, 'apps.domains', false);
    expect(await (await request(domains)).json()).toEqual({ ...response, editable: false });
    expect((await request(domains, add)).status).toBe(403);
    expect((await request(domains, { ...add, action: 'remove' })).status).toBe(403);
    expect((await request(domains, undefined, reader)).status).toBe(403);
    await setConsoleEditPolicy(oma, 'settings.hosting', true);
    expect((await request(hosting, plan)).status).toBe(200);
    expect((await request(domains, add)).status).toBe(403);
    await setConsoleEditPolicy(oma, 'apps.domains', true);
    expect((await request(domains, add)).status).toBe(200);
    expect(calls).toEqual(['hosting', 'domains', 'hosting', 'domains']);
  } finally { await server.close(); await rm(oma, { recursive: true, force: true }); }
});

test('hosting bridge plans without writes and reports a durable rollback through a fresh bridge', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oma-hosting-bridge-'));
  const state = join(dir, '.oma');
  const file = join(state, 'config.yaml');
  const original = '# private recovery remains available\n{}\n';
  try {
    await mkdir(state, { mode: 0o700 });
    await writeFile(file, original, { mode: 0o600 });
    const control = () => createHostingSettingsControl(dir, {
      running: nativeDeploymentSettings(dir), hasOwner: () => true,
      activate: change => queueHostingApply(dir, change, { launch: async () => {} }),
    });
    const request = { mode: 'direct', consoleUrl: 'https://console.example.test', acmeEmail: 'admin@example.test' };
    await withBridge(async call => {
      const plan = await call('/console/hosting', operator, { ...request, action: 'plan' });
      expect(plan.status).toBe(200);
      expect(await plan.json()).toMatchObject({ mode: 'direct', applied: false, httpPort: 80, appDomains: [] });
      expect(await readFile(file, 'utf8')).toBe(original);
      const apply = await call('/console/hosting', operator, { ...request, action: 'apply' });
      expect(apply.status).toBe(200);
      expect(await apply.json()).toMatchObject({ applied: false, transition: { state: 'applying' } });
      expect(await readFile(file, 'utf8')).toContain('registrationEnabled: false');
    }, backend(), undefined, provisioner, control());
    const steps: string[] = [];
    await runQueuedHostingApply(dir, { responseGraceMs: 0, async lifecycle(verb) {
      steps.push(verb);
      if (steps.length === 3) throw new Error('fixture failed to start public listener');
    } });
    expect(steps).toEqual(['stop', 'setup', 'start', 'stop', 'setup', 'start']);
    expect(await readFile(file, 'utf8')).toBe(original);
    await withBridge(async call => {
      const status = await call('/console/hosting', operator);
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ mode: 'local', consoleUrl: 'http://localhost:3000', applied: true, transition: { state: 'failed' } });
    }, backend(), undefined, provisioner, control());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the real hosting bridge records public access for the operator and reports it through a new bridge', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oma-hosting-bridge-'));
  const state = join(dir, '.oma');
  const path = '/console/hosting';
  const consoleUrl = 'https://console.example.test';
  const config = `console: {url: ${consoleUrl}, registrationEnabled: false}\ningress: {mode: direct, acmeEmail: ops@example.test}\n`;
  const confirmation = { action: 'confirm-public-access', mode: 'direct', consoleUrl };
  try {
    await mkdir(state, { mode: 0o700 });
    await writeFile(join(state, 'config.yaml'), config, { mode: 0o600 });
    const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
    await withBridge(async call => {
      expect((await call(path, reader, confirmation)).status).toBe(403);
      expect((await call(path, provisioner, confirmation)).status).toBe(403);
      expect(await (await call(path, operator)).json()).toMatchObject({ publicAccess: 'unconfirmed' });
      expect((await call(path, operator, { ...confirmation, consoleUrl: 'https://stale.example.test' })).status).toBe(409);
      expect(await (await call(path, operator, confirmation)).json()).toMatchObject({ publicAccess: 'confirmed' });
    }, backend(), undefined, provisioner, control());
    await withBridge(async call => {
      expect(await (await call(path, operator)).json()).toMatchObject({ consoleUrl, publicAccess: 'confirmed' });
    }, backend(), undefined, provisioner, control());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('automatic Console verification persists only for the exact active ingress identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oma-hosting-auto-'));
  const oma = join(dir, '.oma');
  const ingress = join(oma, 'catalog-apps', 'system', 'traefik');
  const consoleUrl = 'https://console.example.test';
  const verifier = { origin: 'https://verifier.example.test', token: 'c'.repeat(64) };
  const identity = 'a'.repeat(64), replacement = 'b'.repeat(64);
  const setIdentity = (public_identity: string) => writeFile(join(ingress, 'console-host.json'), JSON.stringify({
    host: 'console.example.test', public_identity,
  }));
  try {
    await mkdir(ingress, { recursive: true, mode: 0o700 });
    await writeFile(join(oma, 'config.yaml'), `console: {url: ${consoleUrl}, registrationEnabled: false}\ningress: {mode: direct, acmeEmail: ops@example.test}\n`);
    await writeFile(join(oma, 'public-access-verifier.json'), JSON.stringify(verifier), { mode: 0o600 });
    await setIdentity(identity);
    const control = () => createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), readTransition: () => ({ state: 'pending' }) });
    expect(await control().status()).toMatchObject({ publicAccess: 'unconfirmed', verificationEnabled: true });
    const check = async (includeReplacement: boolean) => {
      const target = await control().publicAccessTarget();
      expect(target).toMatchObject({ origin: consoleUrl, kind: 'console' });
      await verifyPublicTargets(verifier, [target!], new AbortController().signal, async (_url, init) => {
        if (includeReplacement) await setIdentity(replacement);
        return Response.json({ nonce: JSON.parse(String(init.body)).nonce, identity: includeReplacement ? identity : replacement });
      });
    };
    await check(true);
    expect(await control().status()).toMatchObject({ publicAccess: 'unconfirmed' });
    await check(false);
    await withBridge(async call => {
      const response = await call('/console/hosting', operator);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ consoleUrl, publicAccess: 'verified', transition: { state: 'live' } });
    }, backend(), undefined, provisioner, control());
    await setIdentity(identity);
    expect(await control().status()).toMatchObject({ publicAccess: 'unconfirmed' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('auth takes precedence and the inventory key can only read inventory', async () => {
  let reads = 0;
  await withBridge(async request => {
    expect((await request('/apps')).status).toBe(401);
    expect((await request('/apps', 'wrong')).status).toBe(401);
    expect((await request('/apps/plan', undefined, {})).status).toBe(401);
    expect((await request('/apps/plan', reader, init)).status).toBe(403);
    expect((await request('/apps/operations', reader, { plan_id: 'a'.repeat(32) })).status).toBe(403);
    expect((await request('/apps/operations/' + 'a'.repeat(32), reader)).status).toBe(403);
    expect(reads).toBe(0);
    expect(await (await request('/apps', reader)).json()).toEqual(uninitialized);
    expect(await (await request('/apps', operator)).json()).toEqual(uninitialized);
  }, backend({ inventory: async () => { reads++; return uninitialized; } }));
});

test('only the separate provision key can submit a bounded exact WordPress target', async () => {
  const path = '/apps/wordpress/credentials';
  const target = { instance_id: 'inst_fixture', app_id: 'wordpress', deployment_id: 'cd697359-4249-4790-a07c-93de711ef66e' } as const;
  const credentials = { username: 'oma_publisher_fixture', application_password: 'Z'.repeat(24) };
  let calls = 0;
  const adapter = backend({ credentialAdapters: {
    wordpress: defineCredentialAdapter('wordpress', wordpressCredentialSchema, async (input) => {
      expect(input).toEqual(target);
      if (++calls === 2) throw new Error('private WP diagnostic ' + credentials.application_password);
      return credentials;
    }),
  } });
  await withBridge(async request => {
    for (const key of [operator, reader]) expect((await request(path, key, target)).status).toBe(403);
    expect((await request(path, undefined, target)).status).toBe(401);
    expect((await request('/apps', provisioner)).status).toBe(403);
    expect((await request('/apps/plan', provisioner, init)).status).toBe(403);
    expect((await request(path + '?extra=1', provisioner, target)).status).not.toBe(200);
    expect((await request(path, provisioner)).status).not.toBe(200);
    for (const invalid of [{ ...target, app_id: 'another' }, { ...target, deployment_id: 'old' }, { ...target, url: 'http://other' }]) {
      expect((await request(path, provisioner, invalid)).status).toBe(400);
    }
    expect((await request(path, provisioner, { ...target, instance_id: 'x'.repeat(3000) })).status).toBe(413);
    expect(calls).toBe(0);
    const reply = await request(path, provisioner, target);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(await reply.json()).toEqual(credentials);
    const failure = await request(path, provisioner, target);
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain(credentials.application_password);
  }, adapter, undefined, provisioner);
  await withBridge(async request => {
    expect((await request(path, provisioner, target)).status).toBe(401);
  }, adapter);
  expect(calls).toBe(2);
  for (const key of [operator, reader]) expect(() => serveHostAppManager({
    port: 0, operatorKey: operator, inventoryKey: reader, provisionKey: key, adapter,
  })).toThrow('Invalid app-manager bridge credentials');
});

test('the shared private route dispatches only configured adapters and rejects malformed adapter replies', async () => {
  const path = '/apps/credentials';
  const target = { instance_id: 'inst_fixture', app_id: 'ghost', deployment_id: 'cd697359-4249-4790-a07c-93de711ef66e' } as const;
  let calls = 0;
  const adapter = backend({ credentialAdapters: {
    ghost: defineCredentialAdapter('ghost', z.strictObject({ api_key: z.string().max(128) }), async (input) => {
      expect(input).toEqual(target);
      return { api_key: ++calls === 1 ? 'ghost-fixture' : 'x'.repeat(200) };
    }),
  } });
  await withBridge(async request => {
    for (const key of [operator, reader]) expect((await request(path, key, target)).status).toBe(403);
    expect((await request(path, undefined, target)).status).toBe(401);
    expect((await request(path, provisioner, { ...target, app_id: 'umami' })).status).toBe(404);
    expect((await request(path, provisioner, { ...target, app_id: 'testclient' })).status).toBe(404);
    expect((await request(path, provisioner, { ...target, command: 'untrusted' })).status).toBe(400);
    expect((await request('/apps/wordpress/credentials', provisioner, target)).status).toBe(400);
    expect(calls).toBe(0);
    const reply = await request(path, provisioner, target);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(await reply.json()).toEqual({ api_key: 'ghost-fixture' });
    const failure = await request(path, provisioner, target);
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain('x'.repeat(200));
  }, adapter, undefined, provisioner);
});

test('bounded typed plan inputs do not reach the adapter and unavailable inventory is distinct', async () => {
  let plans = 0;
  await withBridge(async request => {
    for (const input of [{ ...init, home: '/other' }, { action: 'remove', app_id: 'app', deployment_id: 'opaque', force: true },
      { action: 'install', app_id: '../../other' }, { action: 'start', app_id: 'wordpress' },
      { action: 'rename', app_id: 'wordpress', deployment_id: 'opaque', deployment_name: 'Legacy name' }]) {
      expect((await request('/apps/plan', operator, input)).status).toBe(400);
    }
    expect((await request('/apps/plan', operator, { payload: 'a'.repeat(20_000) })).status).toBe(413);
    const unavailable = await request('/apps', reader);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain('bootstrap-secret');
    expect(plans).toBe(0);
  }, backend({ inventory: async () => { throw new Error('bootstrap-secret'); }, preview: async () => { plans++; throw new Error(); } }));
});

async function until(check: () => Promise<any>, state: string) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result.status === state) return result;
    await Bun.sleep(5);
  }
  throw new Error(`Operation did not reach ${state}`);
}

test('confirmation is idempotent with observable queued, running and terminal states', async () => {
  const hold = Promise.withResolvers<void>();
  let runs = 0;
  try {
    await withBridge(async request => {
      const { plan_id, steps } = await (await request('/apps/plan', operator, init)).json();
      expect(steps).toEqual(['Initialize']);
      const confirm = () => request('/apps/operations', operator, { plan_id });
      const accepted = await confirm();
      expect(accepted.status).toBe(202);
      const queued = await accepted.json();
      expect(queued.status).toBe('queued');
      const poll = async () => (await request(`/apps/operations/${queued.operation_id}`, operator)).json();
      await until(poll, 'running');
      expect((await (await confirm()).json()).operation_id).toBe(queued.operation_id);
      hold.resolve();
      expect(await until(poll, 'succeeded')).toEqual({ operation_id: queued.operation_id, status: 'succeeded' });
      expect((await (await confirm()).json()).operation_id).toBe(queued.operation_id);
      expect(runs).toBe(1);
    }, backend({ execute: async () => { runs++; await hold.promise; } }));
  } finally { hold.resolve(); }
});

test('expired and foreign plans are refused; changed revisions and mutation errors stay private', async () => {
  let now = 0, rev = 'old', runs = 0;
  await withBridge(async request => {
    const plan = async () => (await (await request('/apps/plan', operator, init)).json()).plan_id;
    const confirm = (plan_id: string) => request('/apps/operations', operator, { plan_id });
    expect((await confirm('a'.repeat(32))).status).toBe(404);
    const expired = await plan();
    now += 300_001;
    expect((await confirm(expired)).status).toBe(404);
    const stale = await plan();
    rev = 'new';
    const failure = async (id: string) => {
      const { operation_id } = await (await confirm(id)).json();
      return until(async () => (await request(`/apps/operations/${operation_id}`, operator)).json(), 'failed');
    };
    expect((await failure(stale)).error).toMatch(/stale/i);
    expect(runs).toBe(0);
    expect((await failure(await plan())).error).not.toContain('private-message');
    expect(runs).toBe(1);
  }, backend({ preview: async () => ({ steps: ['Initialize'], revision: rev }),
    execute: async () => { runs++; throw new Error('private-message'); } }), () => now);
});

test('polling reports the current stage and keeps the failed stage in the receipt', async () => {
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  await withBridge(async request => {
    try {
      const { plan_id } = await (await request('/apps/plan', operator, { action: 'install', app_id: 'wordpress' })).json();
      const { operation_id } = await (await request('/apps/operations', operator, { plan_id })).json();
      const poll = async () => (await request(`/apps/operations/${operation_id}`, operator)).json();
      await Promise.race([entered.promise, until(poll, 'failed')]);
      const progress = [
        { stage: 'checking_capacity', status: 'succeeded' },
        { stage: 'pulling_images', app_id: 'wordpress', status: 'running' },
      ];
      expect(await poll()).toMatchObject({ status: 'running', progress });
      release.resolve();
      const result = await until(poll, 'failed');
      expect(result.progress).toEqual([progress[0], { ...progress[1], status: 'failed' }]);
      expect(JSON.stringify(result)).not.toContain('private docker output');
    } finally { release.resolve(); }
  }, backend({ execute: async (_request, _plan, report) => {
    report!({ stage: 'checking_capacity', status: 'running' });
    report!({ stage: 'checking_capacity', status: 'succeeded' });
    report!({ stage: 'pulling_images', app_id: 'wordpress', status: 'running' });
    entered.resolve();
    await release.promise;
    report!({ stage: 'pulling_images', app_id: 'wordpress', status: 'failed' });
    throw new Error('private docker output');
  } }));
});

test('app settings: the Console changes them as the operator, Workspace only on behalf of a named agent', async () => {
  const changes: unknown[] = [];
  const snapshot = { deployment_id: 'd', fields: [], last_config: null };
  const adapter = backend({ config: {
    read: async () => snapshot,
    change: async (_id, input) => { changes.push(input); return snapshot; },
  } });
  await withBridge(async request => {
    const change = { deployment_id: 'd', values: { SMTP_HOST: 'smtp.example.com' } };
    expect((await request('/apps/listmonk/config', reader)).status).toBe(403);
    expect((await request('/apps/listmonk/config', reader, change)).status).toBe(403);
    expect((await request('/apps/listmonk/config', operator)).status).toBe(200);
    expect((await request('/apps/listmonk/config', provisioner)).status).toBe(200);
    expect((await request('/apps/listmonk/config', operator, change)).status).toBe(200);
    expect((await request('/apps/listmonk/config', operator, { ...change, by: 'agent:demo__publisher' })).status).toBe(400);
    expect((await request('/apps/listmonk/config', provisioner, change)).status).toBe(400);
    expect((await request('/apps/listmonk/config', provisioner, { ...change, by: 'agent:demo__publisher' })).status).toBe(200);
    expect((await request('/apps/listmonk/config', provisioner, { ...change, by: 'operator' })).status).toBe(400);
    // The provision key still reaches nothing else.
    expect((await request('/apps', provisioner)).status).toBe(403);
    expect((await request('/apps/listmonk/domains', provisioner)).status).toBe(403);
  }, adapter, undefined, provisioner);
  expect(changes).toEqual([
    { deployment_id: 'd', values: { SMTP_HOST: 'smtp.example.com' } },
    { deployment_id: 'd', values: { SMTP_HOST: 'smtp.example.com' }, by: 'agent:demo__publisher' },
  ]);
});

test('only the Workspace provisioning key applies a WordPress brand, one bundle at a time', async () => {
  const path = '/apps/wordpress/brand';
  const body = { instance_id: 'inst', app_id: 'wordpress', deployment_id: '0320f4fb-312a-4103-a736-1117e3c338e9', brand: { version: 1, name: 'Acme' }, files: {} };
  const received: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await withBridge(async request => {
    expect((await request(path, undefined, body)).status).toBe(401);
    expect((await request(path, reader, body)).status).toBe(403);
    expect((await request(path, operator, body)).status).toBe(403);
    expect((await request(path, provisioner)).status).toBe(404);
    const first = request(path, provisioner, body);
    while (!received.length) await Bun.sleep(5);
    expect((await request(path, provisioner, body)).status).toBe(429);
    release();
    const reply = await first;
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ status: 'applied' });
    expect(received).toEqual([body]);
    // A bundle carries fonts and a logo, well past the 16 KiB default, but stays bounded.
    const large = { ...body, files: { 'logo.png': 'A'.repeat(3 * 1024 * 1024) } };
    expect((await request(path, provisioner, large)).status).toBe(200);
    const tooLarge = { ...body, files: { 'logo.png': 'A'.repeat(5 * 1024 * 1024) } };
    expect((await request(path, provisioner, tooLarge)).status).toBe(413);
  }, backend({
    wordpressBrand: {
      async apply(input) {
        received.push(input);
        if (received.length === 1) await held;
        return { status: 'applied' };
      },
    },
  }), undefined, provisioner);
});

test('the WordPress brand route is missing on a backend without brand support', async () => {
  await withBridge(async request => {
    expect((await request('/apps/wordpress/brand', provisioner, { brand: {} })).status).toBe(404);
  }, backend(), undefined, provisioner);
});
