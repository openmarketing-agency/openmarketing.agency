import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeAgentAsset, hostNativePlatform } from '../src/release';
import { serveAgentSupervisor, queryAgentSupervisor, type AgentSupervisorStatus } from '../src/native-supervisor';
import { queueHostingApply, readHostingApplyState, runQueuedHostingApply } from '../src/hosting-settings-apply';

const cli = new URL('../src/cli.ts', import.meta.url).pathname;
const digest = 'a'.repeat(64), version = '1.2.3';

test('a queued Hosting job cannot publish readiness or remove the replacement lock', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oma-lock-parity-'))), oma = join(root, '.oma');
  const lock = join(oma, '.operation'), evidence = join(lock, 'replacement');
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  const previous = '# previous\n{}\n', next = 'console:\n  url: http://127.0.0.1:3000\n';
  const input = { previous, next, mode: 'local' as const, consoleUrl: 'http://127.0.0.1:3000' };
  try {
    writeFileSync(join(oma, 'config.yaml'), next, { mode: 0o600 });
    await queueHostingApply(root, input, { launch: async () => {} });
    rmSync(lock, { recursive: true });
    await expect(runQueuedHostingApply(root, { responseGraceMs: 0, async lifecycle(verb) {
      if (verb !== 'start') return;
      renameSync(lock, join(oma, 'superseded'));
      mkdirSync(lock, { mode: 0o700 });
      writeFileSync(evidence, 'do not remove', { mode: 0o600 });
    } })).rejects.toThrow('lost its .operation lock');
    expect(readHostingApplyState(root)).toMatchObject({ state: 'applying' });
    expect(readFileSync(evidence, 'utf8')).toBe('do not remove');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('queued Hosting refuses replacement checkout artifacts before stopping services', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oma-artifact-parity-'))), oma = join(root, '.oma');
  const lock = join(oma, '.operation'), artifact = join(oma, 'checkout-runtime.json');
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  const next = 'console:\n  url: http://127.0.0.1:3000\n';
  try {
    writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
    writeFileSync(artifact, '{"generation":"previous"}', { mode: 0o600 });
    writeFileSync(join(oma, 'config.yaml'), next, { mode: 0o600 });
    await queueHostingApply(root, { previous: '{}\n', next, mode: 'local', consoleUrl: 'http://127.0.0.1:3000' }, { launch: async () => {} });
    rmSync(lock, { recursive: true });
    writeFileSync(artifact, '{"generation":"replacement"}');
    const calls: string[] = [];
    await runQueuedHostingApply(root, { responseGraceMs: 0, async lifecycle(verb) { calls.push(verb); } });
    expect(calls).toEqual([]);
    expect(readHostingApplyState(root)).toMatchObject({ state: 'failed', message: expect.stringContaining('No service changes were made') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the native private supervisor accepts Watch control only when the checkout supplies it', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'op-')));
  const status = (version: string): AgentSupervisorStatus => ({ version, phase: 'ready', credentialsChanged: false,
    services: { gateway: 'active', kanban: 'active', workspace: 'active' } });
  try {
    const releasePath = join(root, 'r.sock'), checkoutPath = join(root, 'c.sock'), seen: boolean[] = [];
    const release = await serveAgentSupervisor(releasePath, () => status(version), () => {});
    try { await expect(queryAgentSupervisor(releasePath, 'watch-on')).rejects.toThrow('Console Watch'); }
    finally { await release(); }
    const checkout = await serveAgentSupervisor(checkoutPath, () => status('dev'), () => {}, async enabled => { seen.push(enabled); });
    try {
      await expect(queryAgentSupervisor(checkoutPath, 'watch-on')).resolves.toEqual(status('dev'));
      await expect(queryAgentSupervisor(checkoutPath, 'watch-off')).resolves.toEqual(status('dev'));
      expect(seen).toEqual([true, false]);
    } finally { await checkout(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.geteuid?.() === 0)('checkout doctor uses the same detailed stopped-stack diagnostics as an installed release', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oma-parity-')));
  try {
    const account = { uid: process.geteuid!(), gid: process.getegid!() };
    const platform = hostNativePlatform();
    const release = { version, platform, schema: 2, agent: { [platform]: { asset: nativeAgentAsset(version, platform), sha256: digest } },
      images: { console: { ref: `ghcr.io/openmarketing-agency/oma-console:v${version}`, id: `sha256:${digest}` },
        camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${digest}` } };
    const options = { env: { ...process.env, OMA_DOCKER_BIN: '/bin/false', DOCKER_HOST: 'unix:///fixture-absent.sock' } };
    const report = (kind: 'checkout' | 'release') => {
      const cwd = join(root, kind), oma = join(cwd, '.oma');
      mkdirSync(oma, { recursive: true, mode: 0o700 });
      const agent = join(oma, 'agent-runtime/releases', kind === 'checkout' ? 'dev' : version);
      for (const dir of [join(oma, 'agent'), join(agent, 'tools'), join(agent, 'repo')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(agent, 'tools/fixture'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      writeFileSync(join(agent, 'manifest.json'), JSON.stringify({ runtime: { storePython: 'tools/fixture', sitePackages: 'repo',
        repoDir: 'repo', commands: { hermes: 'tools/fixture' } } }), { mode: 0o600 });
      if (kind === 'checkout') {
        writeFileSync(join(oma, 'local-dev'), '1\n', { mode: 0o600 });
        writeFileSync(join(oma, 'checkout-runtime.json'), JSON.stringify({ generation: '12345678-1234-4123-8123-123456789abc', camofox: release.images.camofox }), { mode: 0o600 });
      } else {
        writeFileSync(join(oma, 'oma-native-stack.json'), JSON.stringify(release), { mode: 0o600 });
        writeFileSync(join(oma, 'native-install.json'), JSON.stringify({ schema: 1, agentUser: String(account.uid), identity: account,
          consoleIdentity: account, settings: { ports: { gateway: 18642, workspace: 18643, dashboard: 19119, console: 3000, camofox: 9377, appManager: 8644 },
            console: {}, ingress: { listeners: {}, backendPort: 13000, trustedPeers: [] } },
          docker: { binary: '/bin/false', host: 'unix:///fixture-absent.sock' } }), { mode: 0o600 });
      }
      const result = Bun.spawnSync([process.execPath, cli, 'doctor', '--output', 'json'], { cwd, ...options });
      expect(result.exitCode, result.stderr.toString()).toBe(1);
      expect(result.stderr.toString()).toBe('');
      const { version: _version, ...status } = JSON.parse(result.stdout.toString());
      return status;
    };
    const checkout = report('checkout');
    expect(checkout).toEqual(report('release'));
    expect(checkout).toMatchObject({ ready: false, credentials: expect.any(Object), incidents: { open: 0, pending: 0, enabled: true },
      services: ['agent', 'gateway', 'kanban', 'workspace', 'console', 'ingress'].map(name => expect.objectContaining({ name })) });
  } finally { rmSync(root, { recursive: true, force: true }); }
});