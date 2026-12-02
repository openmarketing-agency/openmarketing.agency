import { expect, test } from 'bun:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { provisionListmonk } from '../../src/app-manager/listmonk-provision';
import type { InstalledApp, InstanceConfig } from '../../src/app-manager/schemas';

async function fixture(docker = false) {
  // A Docker Desktop/Colima host can share the home directory but not the OS temp directory.
  const home = await realpath(await mkdtemp(join(docker ? process.env.HOME! : tmpdir(), '.oma-listmonk-test-')));
  const target = { instance_id: 'inst_fixture', app_id: 'listmonk', deployment_id: randomUUID() } as const;
  const ctx = new Context({ home });
  const project = `oma-lm-test-${randomUUID()}`;
  let deployment = target.deployment_id;
  ctx.config = async () => ({ instance_id: target.instance_id }) as InstanceConfig;
  ctx.appOrNull = async () => ({
    id: 'listmonk', manifest: { id: 'listmonk', main_service: 'listmonk' },
    version: '6.2.0', deployment_id: deployment, desired_state: 'running', state: 'running',
  }) as InstalledApp;
  ctx.appProject = () => project;
  return { ctx, target, replace() { deployment = randomUUID(); return { ...target, deployment_id: deployment }; } };
}

test('rejects a stale Listmonk target before invoking Docker', async () => {
  const { ctx, target } = await fixture();
  try {
    await expect(provisionListmonk(ctx, { ...target, deployment_id: randomUUID() })).rejects.toMatchObject({ code: 'LISTMONK_TARGET_CHANGED' });
    expect(await Bun.file(ctx.p('state', 'listmonk-provision', 'issuance.json')).exists()).toBe(false);
  } finally { await rm(ctx.home, { force: true, recursive: true }); }
});

const dockerTest = process.env.OMA_TEST_LISTMONK_DOCKER === '1' ? test : test.skip;
dockerTest('proves scoped Listmonk issuance, recovery, replacement, and refusal of rotated or 2FA owner login', async () => {
  const { ctx, target, replace } = await fixture(true);
  const dir = ctx.appDir('listmonk');
  const env = join(dir, '.env');
  const password = randomBytes(24).toString('hex');
  const record = ctx.p('state', 'listmonk-provision', 'issuance.json');
  const project = ctx.appProject('listmonk');
  const docker = async (args: string[], input = '') => {
    const proc = Bun.spawn(['docker', ...args], { cwd: dir, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      (async () => { proc.stdin.write(input); await proc.stdin.end(); })(),
    ]);
    if (code !== 0) throw new Error(`Fixture Docker operation failed (${code})`);
    return out + err;
  };
  const compose = (args: string[], input?: string) => docker(['compose', '-p', project, '--env-file', '.env', '-f', 'compose.yml', '-f', 'compose.generated.yml', ...args], input);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const catalog = await readFile(new URL('../../catalog/apps/listmonk/compose.yml', import.meta.url), 'utf8');
    // Use unique, disposable volumes and deliberately publish no ports.
    await writeFile(join(dir, 'compose.yml'), catalog.replace(/name: oma_listmonk_/g, `name: ${project}_`));
    await writeFile(join(dir, 'compose.generated.yml'), '{}\n');
    const createEnv = (bootstrap: string) => writeFile(env, `POSTGRES_PASSWORD=${password}\nLISTMONK_ADMIN_USER=oma-fixture-owner\nLISTMONK_ADMIN_PASSWORD=${bootstrap}\nPUBLIC_URL=http://listmonk:9000\n`, { mode: 0o600 });
    await createEnv(password);
    await compose(['up', '-d', '--wait', '--wait-timeout', '70']);
    const run = (script: string, input: string, ...args: string[]) =>
      compose(['run', '--rm', '--no-deps', '-T', '--pull', 'never', '--entrypoint', 'bun', 'verify', '-e', script, '--', ...args], input);
    const [first, duplicate] = await Promise.all([provisionListmonk(ctx, target), provisionListmonk(ctx, target)]);
    expect(duplicate.username === first.username && duplicate.api_token === first.api_token).toBe(true);
    expect(/^[a-zA-Z0-9]{48}$/.test(first.api_token)).toBe(true);
    expect(first.api_token === password).toBe(false);
    expect((await stat(record)).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(await readFile(record, 'utf8'));
    // Exercise native denied capabilities separately from unauthenticated requests.
    const probe = String.raw`
      const token = (await new Response(Bun.stdin.stream()).text()).trim();
      const headers = {Authorization:'Basic ' + btoa(process.argv.at(-1) + ':' + token)};
      // The issued role holds every native permission, including users, settings and subscribers.
      for (const route of ['/api/users', '/api/settings', '/api/subscribers?per_page=1', '/api/bounces', '/api/media']) {
        if ((await fetch('http://listmonk:9000' + route, {headers})).status !== 200) process.exit(1);
      }
      const r = await fetch('http://listmonk:9000/api/campaigns?per_page=1&no_body=true', {headers});
      const result = (await r.json()).data?.results;
      if (r.status !== 200 || result?.length !== 1 || result[0].body) process.exit(1);
      for (const route of ['/api/lists?per_page=1&minimal=true', '/api/templates?no_body=true']) {
        if ((await fetch('http://listmonk:9000' + route, {headers})).status !== 200) process.exit(1);
      }`;
    const owner = String.raw`
      import { createHmac } from 'node:crypto';
      const mode = process.argv.at(-1);
      const { password, rotated } = JSON.parse(await new Response(Bun.stdin.stream()).text());
      const base = 'http://listmonk:9000', cookies = new Map();
      async function request(path, init = {}) {
        const headers = new Headers(init.headers);
        headers.set('Cookie', [...cookies].map(([k,v]) => k + '=' + v).join('; '));
        if (cookies.has('_csrf')) headers.set('X-CSRF-Token', cookies.get('_csrf'));
        const res = await fetch(base + path, { ...init, headers, redirect:'manual' });
        for (const cookie of res.headers.getSetCookie()) {
          const pair = cookie.split(';', 1)[0], eq = pair.indexOf('=');
          if (eq > 0) cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
        }
        return res;
      }
      await (await request('/admin/login')).body?.cancel();
      const res = await request('/admin/login', {method:'POST', body:new URLSearchParams({username:'oma-fixture-owner', password, next:'/admin'})});
      if (mode === 'challenge') {
        if (res.status !== 302 || !res.headers.get('location')?.startsWith('/admin/login/twofa?') || cookies.has('session')) process.exit(1);
        process.exit(0);
      }
      if (res.status !== 302 || res.headers.get('location') !== '/admin' || !cookies.has('session')) process.exit(1);
      const user = (await (await request('/api/profile')).json()).data;
      if (mode === 'downgrade') {
        // Recreate the read-only role an earlier OMA release issued, keeping the same API user and token.
        const role = (await (await request('/api/roles/users')).json()).data.find(role => role.name.startsWith('OMA Connect '));
        const update = await request('/api/roles/users/' + role.id, {method:'PUT', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({name:role.name, permissions:['campaigns:get_all']})});
        if (update.status !== 200) process.exit(1);
      } else if (mode === 'rotate') {
        const update = await request('/api/profile', {method:'PUT', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({name:user.name, email:'owner@example.invalid', password:rotated})});
        if (update.status !== 200) process.exit(1);
      } else {
        const counter = Buffer.alloc(8);
        counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
        const mac = createHmac('sha1', '12345678901234567890').update(counter).digest();
        const code = ((mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff) % 1000000).toString().padStart(6, '0');
        const twofa = await request('/api/users/' + user.id + '/twofa', {method:'PUT', body:new URLSearchParams({
          secret:'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', code,
        })});
        if (twofa.status !== 200 || (await twofa.json()).data !== true) process.exit(1);
      }
      if ((await request('/api/logout', {method:'POST'})).status !== 200) process.exit(1);`;
    await run(probe, first.api_token, first.username);
    await run(owner, JSON.stringify({ password }), 'downgrade');
    await expect(run(probe, first.api_token, first.username)).rejects.toThrow('Fixture Docker operation failed');
    expect((await provisionListmonk(ctx, target)).api_token === first.api_token).toBe(true);
    await run(probe, first.api_token, first.username);
    await compose(['restart', 'listmonk']);
    await compose(['up', '-d', '--wait', '--wait-timeout', '40']);
    expect((await provisionListmonk(ctx, target)).api_token === first.api_token).toBe(true);
    // Simulate a native POST that committed, but whose one-time token never reached the journal.
    await writeFile(record, JSON.stringify({ ...stored, user_id: null, api_token: null }));
    const recovered = await provisionListmonk(ctx, target);
    expect(recovered.username === first.username && recovered.api_token !== first.api_token).toBe(true);
    await expect(run(probe, first.api_token, first.username)).rejects.toThrow('Fixture Docker operation failed');
    const replacement = replace();
    const next = await provisionListmonk(ctx, replacement);
    expect(next.username !== recovered.username && next.api_token !== recovered.api_token).toBe(true);
    await expect(run(probe, recovered.api_token, recovered.username)).rejects.toThrow('Fixture Docker operation failed');

    const rotated = randomBytes(24).toString('hex');
    await run(owner, JSON.stringify({ password, rotated }), 'rotate');
    expect((await provisionListmonk(ctx, replacement)).api_token === next.api_token).toBe(true);
    const blocked = replace();
    const before = await readFile(record, 'utf8');
    await expect(provisionListmonk(ctx, blocked)).rejects.toMatchObject({ code: 'LISTMONK_SETUP_REQUIRED' });
    await run(owner, JSON.stringify({ password: rotated }), 'enable-2fa');
    // Supply the current password only in the fixture, to distinguish a 2FA refusal from a bad password.
    await createEnv(rotated);
    await expect(provisionListmonk(ctx, blocked)).rejects.toMatchObject({ code: 'LISTMONK_SETUP_REQUIRED' });
    await run(owner, JSON.stringify({ password: rotated }), 'challenge');
    expect(await readFile(record, 'utf8') === before).toBe(true);
    await run(probe, next.api_token, next.username);
    const logs = await compose(['logs', '--no-color']);
    expect([password, rotated, first.api_token, recovered.api_token, next.api_token].some(secret => logs.includes(secret))).toBe(false);
  } finally {
    try { await compose(['down', '-v', '--remove-orphans']); }
    finally { await rm(ctx.home, { force: true, recursive: true }); }
  }
}, 150_000);
