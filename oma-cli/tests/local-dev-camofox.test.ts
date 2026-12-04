import { expect, test } from 'bun:test';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalCamofox } from './fixtures/legacy-dev/local-dev-camofox';
import { nativeDeploymentSettings } from '../src/native-compose';
import { serveHostAppManager } from '../src/host-app-manager';

function fixture() {
  const oma = mkdtempSync(join(tmpdir(), 'oma-dev-camofox-'));
  const calls: string[] = [];
  let running = false, configured = false;
  let failConfig = false;
  let failVerify = false;
  let failResume = false;
  const args = {
    oma, uid: process.getuid!(), ports: nativeDeploymentSettings(oma).ports,
    signal: new AbortController().signal,
    async compose(argv: string[], key?: string) {
      calls.push(argv[0]);
      if (argv[0] === 'up') {
        expect(key).toMatch(/^[a-f0-9]{64}$/);
        running = true;
      } else if (argv[0] === 'stop') running = false;
      else if (argv[0] === 'ps') return running ? '{"State":"running","Health":"healthy"}' : '';
      return '';
    },
    async preparePort() { calls.push('preflight'); },
    async verifyHost() { calls.push('host'); if (failVerify) throw new Error('host probe failed'); },
    async configure(enabled: boolean) {
      calls.push(`configure:${enabled}`);
      configured = enabled;
      if (failConfig) { failConfig = false; throw new Error('profile write failed'); }
    },
    async pause() { calls.push('pause'); },
    async resume() { calls.push('resume'); if (failResume) { failResume = false; throw new Error('agent restart failed'); } },
  };
  return { oma, calls, args, failConfig() { failConfig = true; }, failVerify() { failVerify = true; },
    failResume() { failResume = true; }, configured: () => configured, close: () => rmSync(oma, { recursive: true }) };
}

const off = { enabled: false, running: false, healthy: false };
const ready = { enabled: true, running: true, healthy: true };
const noop = () => {};

test('Apps operator enables the checkout browser, then stop and restart preserve opt-in until disable', async () => {
  const f = fixture();
  const ctl = createLocalCamofox(f.args);
  const operator = 'a'.repeat(64), inventory = 'b'.repeat(64);
  const unused = async () => { throw new Error('Browser toggle does not use the app catalog'); };
  const bridge = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: inventory,
    adapter: { inventory: unused, preview: unused, execute: unused }, camofox: ctl });
  const request = async (path: string, key = operator, body?: object) => {
    // A neighboring test deliberately configures an unusable HTTP proxy. Use an explicit direct client.
    const proc = Bun.spawn(['curl', '--noproxy', '*', '--silent', '--show-error', '--max-time', '3',
      '--write-out', '\n%{http_code}', '--header', `Authorization: Bearer ${key}`, '--header', 'Content-Type: application/json',
      ...(body ? ['--data', JSON.stringify(body)] : []), `http://127.0.0.1:${bridge.port}/apps${path}`]);
    const reply = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    return new Response(reply.slice(0, -4), { status: Number(reply.slice(-3)) });
  };
  try {
    await ctl.restore();
    expect(f.calls).toEqual([]);
    expect(await (await request('/camofox')).json()).toEqual(off);
    expect((await request('/camofox', inventory)).status).toBe(403);
    const body = { action: 'camofox', enabled: true };
    expect((await request('/plan', inventory, body)).status).toBe(403);
    const plan = await (await request('/plan', operator, body)).json();
    const receipt = await (await request('/operations', operator, { plan_id: plan.plan_id })).json();
    let op;
    const deadline = performance.now() + 3000;
    do {
      op = await (await request(`/operations/${receipt.operation_id}`)).json();
      if (['succeeded', 'failed'].includes(op.status)) break;
      await Bun.sleep(10);
    } while (performance.now() < deadline);
    expect(op.status).toBe('succeeded');
    expect(f.calls).toEqual(['preflight', 'up', 'host', 'pause', 'configure:true', 'resume']);
    expect(f.configured()).toBe(true);
    expect(lstatSync(join(f.oma, 'camofox.key')).mode & 0o777).toBe(0o600);
    expect(await ctl.status()).toEqual(ready);
    await ctl.stop();
    expect(await ctl.status()).toEqual({ enabled: true, running: false, healthy: false });
    const restarted = createLocalCamofox(f.args);
    await restarted.restore();
    expect(await restarted.status()).toEqual(ready);
    await restarted.set(false, true, noop);
    expect(f.configured()).toBe(false);
    expect(await restarted.status()).toEqual(off);
    expect(lstatSync(join(f.oma, 'camofox.key'), { throwIfNoEntry: false })).toBeUndefined();
    await expect(restarted.set(true, true, noop)).rejects.toThrow('stale');
  } finally { await bridge.close(); f.close(); }
});

test('a sidecar that is not reachable from the native host never changes running agents', async () => {
  const f = fixture();
  try {
    f.failVerify();
    const ctl = createLocalCamofox(f.args);
    await expect(ctl.set(true, false, noop)).rejects.toThrow('host probe failed');
    expect(f.calls).toEqual(['preflight', 'up', 'host', 'stop']);
    expect(await ctl.status()).toEqual(off);
  } finally { f.close(); }
});

test('enable rolls back the profile/key and resumes agents after a partial profile write failure', async () => {
  const f = fixture();
  try {
    f.failConfig();
    const ctl = createLocalCamofox(f.args);
    await expect(ctl.set(true, false, noop)).rejects.toThrow('profile write failed');
    expect(f.calls).toEqual(['preflight', 'up', 'host', 'pause', 'configure:true', 'configure:false', 'stop', 'resume']);
    expect(f.configured()).toBe(false);
    expect(await ctl.status()).toEqual(off);
  } finally { f.close(); }
});

test('a failed agent restart during disable restores enabled profiles and the sidecar', async () => {
  const f = fixture();
  try {
    const ctl = createLocalCamofox(f.args);
    await ctl.set(true, false, noop);
    f.calls.length = 0;
    f.failResume();
    await expect(ctl.set(false, true, noop)).rejects.toThrow('agent restart failed');
    expect(f.calls).toEqual(['pause', 'configure:false', 'stop', 'resume', 'preflight', 'up', 'host', 'configure:true', 'resume']);
    expect(f.configured()).toBe(true);
    expect(await ctl.status()).toEqual(ready);
  } finally { f.close(); }
});
