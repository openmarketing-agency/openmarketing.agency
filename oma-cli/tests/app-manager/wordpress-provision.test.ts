import { expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { provisionWordPress, type WordPressProvisionRuntime } from '../../src/app-manager/wordpress-provision';
import type { InstalledApp, InstanceConfig } from '../../src/app-manager/schemas';

const deployment = '0320f4fb-312a-4103-a736-1117e3c338e9';
const nextDeployment = '104db258-95a5-4fef-abc0-3c16cb83a380';
const passwordId = 'cd697359-4249-4790-a07c-93de711ef66e';
const nextPassword = '61b6a825-1dfb-4ad6-b175-78a9c601cbcc';
const target = { instance_id: 'inst_fixture', app_id: 'wordpress', deployment_id: deployment } as const;

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'oma-wordpress-issuance-'));
  const ctx = new Context({ home, lockTimeout: '2' });
  let current = String(deployment), running = true, lost = false, revoked = false, collision = false;
  let wp: { issuance: string; password: string; id: string } | undefined;
  let creates = 0;
  const calls: string[] = [];
  const runtime: WordPressProvisionRuntime = {
    observe: async () => [{ Service: 'wordpress', State: 'running', Health: 'healthy' }, { Service: 'db', State: 'running', Health: 'healthy' }],
    async reconcile(_ctx, operation, issue) {
      expect((await stat(ctx.p('state', 'lock'))).isDirectory()).toBe(true);
      calls.push(operation);
      if (collision) return { status: 'conflict' };
      if (operation === 'retire') {
        if (wp?.issuance === issue.issuance && wp.password === issue.password) wp = undefined;
        return { status: 'retired' };
      }
      if (revoked) { wp = undefined; revoked = false; }
      if (wp?.issuance === issue.issuance) return { status: 'issued', uuid: wp.id };
      if (issue.uuid) return { status: 'revoked' };
      wp = { issuance: issue.issuance, password: issue.password, id: ++creates === 1 ? passwordId : nextPassword };
      if (lost) { lost = false; throw new Error('disconnected after mutation'); }
      return { status: 'issued', uuid: wp.id };
    },
  };
  ctx.config = async () => ({ instance_id: target.instance_id }) as InstanceConfig;
  ctx.appOrNull = async id => id === 'wordpress' ? {
    id, manifest: { id, main_service: 'wordpress' }, deployment_id: current,
    desired_state: running ? 'running' : 'stopped', state: running ? 'running' : 'stopped',
  } as InstalledApp : null;
  return { home, ctx, calls, run: (input = target as { instance_id: string; app_id: 'wordpress'; deployment_id: string }) => provisionWordPress(ctx, input, runtime),
    creates: () => creates, failAfterCreate: () => { lost = true; }, revoke: () => { revoked = true; },
    replace: () => { current = nextDeployment; }, stop: () => { running = false; }, collide: () => { collision = true; } };
}

test('persists one protected intent before WP mutation and recovers a lost WP response', async () => {
  const f = await fixture();
  try {
    f.failAfterCreate();
    await expect(f.run()).rejects.toThrow();
    const path = f.ctx.p('state', 'wordpress-provision', 'issuance.json');
    const pending = JSON.parse(await readFile(path, 'utf8'));
    expect(pending.uuid).toBeNull();
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const [first, second] = await Promise.all([f.run(), f.run()]);
    expect(first).toEqual(second);
    expect(first.application_password).toBe(pending.password);
    expect(first.application_password).toMatch(/^[a-zA-Z0-9]{24}$/);
    expect(f.creates()).toBe(1);
    expect(JSON.parse(await readFile(path, 'utf8')).uuid).toBe(passwordId);
    expect(await Bun.file(f.ctx.p('state', 'ops')).exists()).toBe(false);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

test('rotates a revoked UUID, then retires only the recorded issuance when the slot is replaced', async () => {
  const f = await fixture();
  try {
    const first = await f.run();
    f.revoke();
    const second = await f.run();
    expect(second.username).toBe(first.username);
    expect(second.application_password).not.toBe(first.application_password);
    f.replace();
    await expect(f.run()).rejects.toMatchObject({ code: 'WORDPRESS_TARGET_CHANGED' });
    const third = await f.run({ ...target, deployment_id: nextDeployment });
    expect(third.username).not.toBe(first.username);
    expect(third.application_password).not.toBe(second.application_password);
    expect(f.calls).toEqual(['ensure', 'ensure', 'ensure', 'retire', 'ensure']);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

test('denies wrong instance, stopped slot, and unprotected state before reaching WP', async () => {
  const f = await fixture();
  try {
    await expect(f.run({ ...target, instance_id: 'different' })).rejects.toMatchObject({ code: 'WORDPRESS_TARGET_CHANGED' });
    const dir = f.ctx.p('state', 'wordpress-provision');
    await mkdir(dir, { mode: 0o700 });
    const file = join(dir, 'issuance.json');
    await writeFile(file, '{}', { mode: 0o600 });
    await chmod(file, 0o644);
    await expect(f.run()).rejects.toThrow();
    await rm(file);
    f.stop();
    await expect(f.run()).rejects.toThrow();
    expect(f.calls).toEqual([]);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

test('never retries an account ownership collision with a new username or password', async () => {
  const f = await fixture();
  try {
    f.collide();
    await expect(f.run()).rejects.toThrow();
    const path = f.ctx.p('state', 'wordpress-provision', 'issuance.json');
    const intent = await readFile(path, 'utf8');
    await expect(f.run()).rejects.toThrow();
    expect(await readFile(path, 'utf8')).toBe(intent);
    expect(f.creates()).toBe(0);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});
