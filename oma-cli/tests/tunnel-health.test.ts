import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { incidentJournal } from '../src/incidents';
import { incidentMonitor } from '../src/incident-monitor';
import { managedConnectorStatePath } from '../src/managed-tunnel-peer';
import { consolePublicProbe, readTunnelHealth, type PublicProbe } from '../src/tunnel-health';

const identity = 'e'.repeat(64);
const consoleTarget: PublicProbe = { origin: 'https://console.example.test', identity };
const appTarget: PublicProbe = { origin: 'https://blog.example.test', identity: 'f'.repeat(64) };
const owner = '6f1d4c1e-0e1f-4a51-9d55-6cf1a2c3b4d5';

async function withOma(use: (oma: string) => Promise<void>, enabled?: boolean) {
  const oma = await mkdtemp(join(tmpdir(), 'oma-tunnel-'));
  try {
    await import('node:fs/promises').then(fs => fs.chmod(oma, 0o700));
    if (enabled !== undefined) {
      const path = managedConnectorStatePath(oma);
      await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
      await writeFile(path, JSON.stringify({ version: 1, owner, enabled, ...(enabled ? { peer: '10.0.0.10' } : {}) }), { mode: 0o600 });
    }
    await use(oma);
  } finally { await rm(oma, { recursive: true, force: true }); }
}
const respond = (headers: Record<string, string> = {}, status = 200) => async () => new Response('ok', { status, headers });
const never = async () => { throw new Error('unreachable'); };

test('a tunnel that is not supposed to run is never probed', () => withOma(async oma => {
  let calls = 0;
  expect(await readTunnelHealth({ oma, signal: AbortSignal.timeout(1_000), async probes() { calls++; return [consoleTarget]; },
    async connectorReady() { calls++; return false; } })).toEqual({ expected: false });
  expect(calls).toBe(0);
}, false));

test('one public address answering with its identity proves the tunnel without a connector check', () => withOma(async oma => {
  let connectorChecks = 0;
  const fetchProbe = async (url: string) => url.startsWith(appTarget.origin)
    ? new Response('', { headers: { 'X-OMA-Public-Identity': appTarget.identity } }) : await never();
  expect(await readTunnelHealth({ oma, signal: AbortSignal.timeout(1_000), probes: async () => [consoleTarget, appTarget],
    async connectorReady() { connectorChecks++; return false; }, fetchProbe })).toEqual({ expected: true, connector: 'ready', reachable: true });
  expect(connectorChecks).toBe(0);
}, true));

test('a Cloudflare error page or wrong identity is not reachability; then the connector decides', () => withOma(async oma => {
  const cloudflare = respond({ server: 'cloudflare' }, 530);
  expect(await readTunnelHealth({ oma, signal: AbortSignal.timeout(1_000), probes: async () => [consoleTarget],
    connectorReady: async () => false, fetchProbe: cloudflare })).toEqual({ expected: true, connector: 'not-ready', reachable: false });
  expect(await readTunnelHealth({ oma, signal: AbortSignal.timeout(1_000), probes: async () => [consoleTarget],
    connectorReady: async () => false, fetchProbe: respond({ 'X-OMA-Public-Identity': 'a'.repeat(64) }) }))
    .toEqual({ expected: true, connector: 'not-ready', reachable: false });
  expect(await readTunnelHealth({ oma, signal: AbortSignal.timeout(1_000), probes: async () => [],
    connectorReady: async () => false })).toEqual({ expected: true, connector: 'not-ready' });
}, true));

test('the Console probe uses only the published identity for the configured HTTPS host', () => withOma(async oma => {
  expect(await consolePublicProbe(oma, consoleTarget.origin)).toBeUndefined();
  await mkdir(join(oma, 'catalog-apps', 'system', 'traefik'), { recursive: true });
  await writeFile(join(oma, 'catalog-apps', 'system', 'traefik', 'console-host.json'), JSON.stringify({ host: 'console.example.test', public_identity: identity }));
  expect(await consolePublicProbe(oma, consoleTarget.origin)).toEqual(consoleTarget);
  expect(await consolePublicProbe(oma, 'https://other.example.test')).toBeUndefined();
  expect(await consolePublicProbe(oma, 'http://localhost:3000')).toBeUndefined();
}));

test('tunnel incidents open after two down samples, never on the connector alone, and recover after two good ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oma-tunnel-journal-'));
  const journal = incidentJournal(dir);
  try {
    const monitor = incidentMonitor(journal);
    const down = { expected: true, connector: 'not-ready', reachable: false } as const;
    monitor.observeTunnel({ expected: true, connector: 'not-ready' }, 1);
    monitor.observeTunnel({ expected: true, connector: 'not-ready' }, 2);
    monitor.observeTunnel(down, 3);
    expect(journal.list().incidents).toEqual([]);
    monitor.observeTunnel(down, 4);
    expect(journal.list().incidents).toEqual([expect.objectContaining({ source: 'infrastructure', target: 'tunnel', state: 'open',
      evidence: { reason: 'tunnel_unreachable' } })]);
    monitor.observeTunnel({ expected: true, connector: 'ready', reachable: true }, 5);
    expect(journal.list().incidents[0]?.state).toBe('open');
    monitor.observeTunnel({ expected: true, connector: 'ready', reachable: true }, 6);
    expect(journal.list().incidents[0]?.state).toBe('recovered');
    monitor.observeTunnel(down, 7);
    monitor.observeTunnel(down, 8);
    monitor.observeTunnel({ expected: false }, 9);
    expect(journal.list({ state: 'open' }).incidents).toEqual([]);
  } finally { journal.close(); await rm(dir, { recursive: true, force: true }); }
});
