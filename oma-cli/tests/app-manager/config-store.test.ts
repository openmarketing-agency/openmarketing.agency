import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

// The configure hook signs in to the real app; here it records what it was given, or refuses.
const calls: Record<string, string>[] = [];
let refuse = false;
const fakeHook = async (_ctx: unknown, _id: string, name: string, _op: unknown, extra: Record<string, string> = {}) => {
  expect(name).toBe('configure');
  calls.push(extra);
  if (refuse) {
    const { OmaError } = await import('../../src/app-manager/core/errors');
    throw new OmaError('HOOK_FAILED', 'listmonk configure failed: noise\nOMA_CONFIG_REASON: Port 465 needs Encryption set to TLS.\nmore noise', 1);
  }
  return [];
};
const { changeConfig: change, readConfig } = await import('../../src/app-manager/apps/config');
const changeConfig = (ctx: any, id: string, input: any) => change(ctx, id, input, fakeHook as any);
const { Context } = await import('../../src/app-manager/core/context');
const { Manifest } = await import('../../src/app-manager/schemas');

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); calls.length = 0; refuse = false; });
const DEPLOYMENT = '0f9b7c33-9f2d-4c43-9a51-0e7a7c1e2b11';

async function managerHome() {
  const home = await mkdtemp(join(tmpdir(), 'oma-config-'));
  homes.push(home);
  const manifest = Manifest.parse(parse(await readFile(join(import.meta.dir, '../../catalog/apps/listmonk/manifest.yml'), 'utf8')));
  await mkdir(join(home, 'apps/listmonk'), { recursive: true });
  await mkdir(join(home, 'state'), { recursive: true });
  await writeFile(join(home, 'apps/listmonk/app.lock.json'), JSON.stringify({
    id: 'listmonk', deployment_id: DEPLOYMENT, version: '6.2.0', catalog: 'test', fingerprint: 'x', manifest,
    desired_state: 'running', state: 'running', links: {}, domains: {}, outputs: [], installed_at: 'now', updated_at: 'now',
    last_verify: null, last_backup: null,
  }));
  await writeFile(join(home, 'apps/listmonk/.env'), 'POSTGRES_PASSWORD="db-secret"\n', { mode: 0o600 });
  return new Context({ home, quiet: true, lockTimeout: '5' });
}
const SMTP = { FROM_EMAIL: 'News <news@example.com>', SMTP_HOST: 'smtp.example.com', SMTP_USERNAME: 'mailer', SMTP_PASSWORD: 'p4ss' };

test('saves settings host-side, applies defaults, and never returns a password', async () => {
  const ctx = await managerHome();
  const before = await readConfig(ctx, 'listmonk');
  expect(before.fields.every(field => !field.set)).toBe(true);
  const after = await changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: SMTP });
  expect(calls[0]).toEqual({ OMA_CONFIG_FROM_EMAIL: SMTP.FROM_EMAIL, OMA_CONFIG_SMTP_HOST: SMTP.SMTP_HOST, OMA_CONFIG_SMTP_PORT: '587',
    OMA_CONFIG_SMTP_TLS: 'STARTTLS', OMA_CONFIG_SMTP_USERNAME: 'mailer', OMA_CONFIG_SMTP_AUTH: 'LOGIN', OMA_CONFIG_SMTP_PASSWORD: 'p4ss' });
  expect(JSON.stringify(after)).not.toContain('p4ss');
  expect(JSON.stringify(await readConfig(ctx, 'listmonk'))).not.toContain('p4ss');
  const password = (await readConfig(ctx, 'listmonk')).fields.find(field => field.name === 'SMTP_PASSWORD')!;
  expect(password.set).toBe(true);
  expect(password.value).toBeUndefined();
  expect((await readConfig(ctx, 'listmonk')).last_config?.ok).toBe(true);
  const env = await readFile(join(ctx.home, 'apps/listmonk/.env'), 'utf8');
  expect(env).toContain('POSTGRES_PASSWORD="db-secret"');
  expect(env).toContain('OMA_CONFIG_SMTP_PASSWORD="p4ss"');
});

test('leaving the password out keeps it; null clears a field', async () => {
  const ctx = await managerHome();
  await changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: SMTP });
  await changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: { SMTP_HOST: 'smtp2.example.com', SMTP_USERNAME: null } });
  expect(calls[1].OMA_CONFIG_SMTP_PASSWORD).toBe('p4ss');
  expect(calls[1].OMA_CONFIG_SMTP_HOST).toBe('smtp2.example.com');
  expect(calls[1].OMA_CONFIG_SMTP_USERNAME).toBe('');
});

test('a rejected change keeps the previous saved values', async () => {
  const ctx = await managerHome();
  await changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: SMTP });
  refuse = true;
  await expect(changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: { SMTP_PASSWORD: 'wrong' } }))
    .rejects.toMatchObject({ code: 'CONFIG_REJECTED', details: { reason: 'Port 465 needs Encryption set to TLS.' } });
  expect(await readFile(join(ctx.home, 'apps/listmonk/.env'), 'utf8')).toContain('OMA_CONFIG_SMTP_PASSWORD="p4ss"');
  expect((await readConfig(ctx, 'listmonk')).last_config?.ok).toBe(false);
});

test('refuses unknown fields, bad types, missing required values and a replaced deployment', async () => {
  const ctx = await managerHome();
  for (const values of [{ NOPE: 'x' }, { SMTP_PORT: 'abc' }, { SMTP_TLS: 'SSL' }, { SMTP_HOST: 'a\nb' }])
    await expect(changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values })).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  await expect(changeConfig(ctx, 'listmonk', { deployment_id: DEPLOYMENT, values: { SMTP_HOST: 'smtp.example.com' } }))
    .rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  await expect(changeConfig(ctx, 'listmonk', { deployment_id: '1f9b7c33-9f2d-4c43-9a51-0e7a7c1e2b11', values: SMTP }))
    .rejects.toMatchObject({ code: 'DEPLOYMENT_MISMATCH' });
  expect(calls).toEqual([]);
});
