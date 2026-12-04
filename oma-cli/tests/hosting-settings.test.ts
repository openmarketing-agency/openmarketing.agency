import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertNoHostingAliasExposure, createHostingSettingsControl, parseHostingChange } from '../src/hosting-settings';
import { randomUUID } from 'node:crypto';
import { Context } from '../src/app-manager/core/context';
import { acquireLock } from '../src/app-manager/core/lock';
import { consoleRoutes } from '../src/app-manager/routing';
import { Manifest } from '../src/app-manager/schemas';
import { queueHostingApply, runQueuedHostingApply } from '../src/hosting-settings-apply';
import { saveConsoleOrigin } from '../src/console-domain';
import { nativeDeploymentSettings, planConsoleIngress, resolveNativeSettings } from '../src/native-compose';
import { readOperatorConfig } from '../src/operator-config';

const localUrl = 'http://localhost:3000';
const directUrl = 'https://console.example.test';
const publicHttpUrl = 'http://203.0.113.10:8080';

async function fixture(run: (data: { dir: string; oma: string; file: string }) => Promise<void>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'oma-hosting-settings-')));
  const oma = join(dir, '.oma'), file = join(oma, 'config.yaml');
  try {
    await mkdir(oma, { mode: 0o700 });
    await run({ dir, oma, file });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('hosting status distinguishes configured listeners from the running installation', async () => fixture(async ({ dir, file }) => {
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await control.status()).toEqual({ mode: 'local', consoleUrl: localUrl, managed: false, applied: true,
    bindAddress: '127.0.0.1', httpPort: 3000 });
  await writeFile(file, `console: {url: ${directUrl}}\ningress: {mode: direct, acmeEmail: ops@example.test}\n`, { mode: 0o600 });
  expect(await control.status()).toEqual({ mode: 'direct', consoleUrl: directUrl, managed: false, applied: false,
    bindAddress: '0.0.0.0', httpPort: 80, acmeEmail: 'ops@example.test' });
  expect((await lstat(file)).isFile()).toBe(true);
  expect(await readFile(file, 'utf8')).toContain('ops@example.test');
}));

test.each([
  ['direct', directUrl, 'acmeEmail: ops@example.test'],
  ['external', directUrl, 'trustedProxyIps: [127.0.0.1]'],
  ['public-http', publicHttpUrl, ''],
] as const)('%s records external confirmation for only the active Console origin', async (mode, consoleUrl, extra) => fixture(async ({ dir, file }) => {
  const config = `console: {url: ${consoleUrl}, registrationEnabled: false}\ningress:\n  mode: ${mode}\n${extra ? `  ${extra}\n` : ''}`;
  await writeFile(file, config, { mode: 0o600 });
  const running = nativeDeploymentSettings(dir);
  const control = () => createHostingSettingsControl(dir, { running });
  const confirm = { mode, action: 'confirm-public-access', consoleUrl };
  expect(await control().status()).toMatchObject({ applied: true, publicAccess: 'unconfirmed' });
  await expect(control().change({ ...confirm, consoleUrl: 'https://different.example.test' })).rejects.toThrow();
  await expect(control().change({ ...confirm, mode: 'local' })).rejects.toThrow();
  expect(await control().status()).toMatchObject({ publicAccess: 'unconfirmed' });
  expect(await control().change(confirm)).toMatchObject({ publicAccess: 'confirmed' });
  expect(await control().status()).toMatchObject({ publicAccess: 'confirmed' });
  expect(await readFile(file, 'utf8')).toBe(config);
  const newHost = mode === 'public-http' ? 'http://203.0.113.11:3000' : 'https://next.example.test';
  await writeFile(file, config.replace(consoleUrl, newHost));
  expect((await control().status()).publicAccess).toBeUndefined();
  await expect(control().change({ ...confirm, consoleUrl: newHost })).rejects.toThrow();
  const reloaded = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await reloaded.status()).toMatchObject({ publicAccess: 'unconfirmed' });
}));

test('hosting settings stay bound to the canonical supervisor project', async () => fixture(async ({ dir }) => {
  const alias = join(dir, 'alias');
  const other = join(dir, 'other');
  await mkdir(join(other, '.oma'), { recursive: true, mode: 0o700 });
  await writeFile(join(other, '.oma', 'config.yaml'), 'console: {url: http://localhost:3400}\nports: {console: 3400}\n', { mode: 0o600 });
  await symlink(dir, alias);
  const control = createHostingSettingsControl(alias, { running: nativeDeploymentSettings(dir) });
  await rm(alias);
  await symlink(other, alias);
  expect(await control.status()).toMatchObject({ consoleUrl: localUrl, applied: true });
}));

test('hosting plans are read-only and use safe mode-specific listener defaults', async () => fixture(async ({ dir, oma, file }) => {
  const original = '# host policy\nconsole: {docsEnabled: false}\n';
  await writeFile(file, original, { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await control.change({ action: 'plan', mode: 'direct', consoleUrl: 'HTTPS://Console.Example.Test/', acmeEmail: 'ops@example.test' }))
    .toMatchObject({ mode: 'direct', consoleUrl: directUrl, managed: false, applied: false, appDomains: [], dnsRequired: true });
  expect(await control.change({ action: 'plan', mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'] }))
    .toMatchObject({ mode: 'external', bindAddress: '127.0.0.1', httpPort: 8080, appDomains: [], dnsRequired: true });
  expect(await control.change({ action: 'plan', mode: 'local' })).toMatchObject({ mode: 'local', consoleUrl: localUrl, dnsRequired: false });
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await lstat(join(oma, 'catalog-apps')).catch(error => error.code)).toBe('ENOENT');
  expect(await lstat(join(oma, '.operation')).catch(error => error.code)).toBe('ENOENT');
}));

test('public HTTP previews and queues public Traefik ingress while keeping recovery local', async () => fixture(async ({ dir, file }) => {
  const original = '# preserve operator preferences\nconsole: {docsEnabled: false}\n';
  await writeFile(file, original, { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), allowPublicHttp: true, hasOwner: () => true,
    activate: transition => queueHostingApply(dir, transition, { launch: async () => {} }) });
  const input = { mode: 'public-http', consoleUrl: publicHttpUrl };
  expect(await control.change({ ...input, action: 'plan' })).toMatchObject({ ...input, bindAddress: '0.0.0.0', httpPort: 8080, dnsRequired: false });
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await control.change({ ...input, action: 'apply' })).toMatchObject({ ...input, applied: false, transition: { state: 'applying' } });
  const settings = nativeDeploymentSettings(dir);
  expect(settings.console).toMatchObject({ OMA_APP_URL: publicHttpUrl, OMA_COOKIE_SECURE: 'false', OMA_REGISTRATION_ENABLED: 'false', OMA_DOCS_ENABLED: 'false' });
  const plan = planConsoleIngress(settings);
  expect(plan.config).toMatchObject({ bind_address: '127.0.0.1', public_console_port: 8080, http_port: 3000, console_port: 3000, tls: 'off' });
  expect(consoleRoutes(plan, 'http://oma-console-backend:13000').http.routers).toMatchObject({
    'oma-core-console': { rule: 'Host(`203.0.113.10`)', entryPoints: ['public-console'] },
    'oma-core-console-recovery': { rule: 'Host(`localhost`)', entryPoints: ['web'] },
  });
  expect(await control.status()).toMatchObject({ ...input, transition: { state: 'applying' } });
  const lifecycle: string[] = [];
  await runQueuedHostingApply(dir, { responseGraceMs: 0, lifecycle: async verb => { lifecycle.push(verb); } });
  expect(lifecycle).toEqual(['stop', 'setup', 'start']);
  const updated = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await updated.status()).toMatchObject({ ...input, applied: true, transition: { state: 'pending',
    message: expect.stringContaining('Verify the HTTP URL') } });
}));

test('public HTTP needs the first URL and owner, reuses the saved URL, and restores the normal private port', async () => fixture(async ({ dir }) => {
  const request = { mode: 'public-http', action: 'apply' };
  let owner = false;
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), allowPublicHttp: true, hasOwner: () => owner });
  await expect(control.change(request)).rejects.toThrow(/--console.*first setup/);
  await expect(control.change({ ...request, consoleUrl: publicHttpUrl })).rejects.toThrow(/first Console owner privately/);
  owner = true;
  await control.change({ ...request, consoleUrl: publicHttpUrl });
  await expect(saveConsoleOrigin(dir, 'http://203.0.113.11:3000')).rejects.toThrow(/oma hosting setup --mode public-http/);
  const repeat = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), allowPublicHttp: true, hasOwner: () => true,
    activate: async () => { throw new Error('unexpected restart'); } });
  expect(await repeat.change(request)).toMatchObject({ consoleUrl: publicHttpUrl, applied: true, recoveryPort: 3000 });
  expect(await control.change({ action: 'apply', mode: 'local' })).toMatchObject({ consoleUrl: localUrl, httpPort: 3000 });
  expect(planConsoleIngress(nativeDeploymentSettings(dir)).config.public_console_port).toBeUndefined();
}));

test('public HTTP rejects bypassing the CLI and invalid or conflicting origins', async () => fixture(async ({ dir }) => {
  const input = { mode: 'public-http', action: 'plan' };
  const running = nativeDeploymentSettings(dir);
  const bridge = createHostingSettingsControl(dir, { running });
  await expect(bridge.change({ ...input, consoleUrl: publicHttpUrl })).rejects.toThrow(/host CLI/);
  const control = createHostingSettingsControl(dir, { running, allowPublicHttp: true });
  for (const consoleUrl of ['http://127.0.0.2:3000', 'http://0.0.0.0:3000', directUrl, 'http://console.example.test:3000',
    'http://[::1]:3000', 'http://203.0.113.10:18642', `${publicHttpUrl}/admin`]) {
    await expect(control.change({ ...input, consoleUrl })).rejects.toThrow();
  }
  await expect(control.change({ ...input, consoleUrl: publicHttpUrl, bindAddress: '127.0.0.1' })).rejects.toThrow(/fields supported/);
}));

test('new public HTTP cannot take over the private port', async () => fixture(async ({ dir, file }) => {
  const original = 'ports: {console: 3100}\n';
  await writeFile(file, original, { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), allowPublicHttp: true, hasOwner: () => true });
  const input = { mode: 'public-http', consoleUrl: 'http://203.0.113.10:3100' };
  await expect(control.change({ ...input, action: 'plan' })).rejects.toThrow(/private Console and app port/);
  await expect(control.change({ ...input, action: 'apply' })).rejects.toThrow(/private Console and app port/);
  expect(await readFile(file, 'utf8')).toBe(original);
}));

test('legacy overlapping Public HTTP keeps its current recovery port when changing modes', async () => fixture(async ({ dir, file }) => {
  const legacyUrl = 'http://203.0.113.10:3000';
  await writeFile(file, `console: {url: ${legacyUrl}, registrationEnabled: false}\ningress: {mode: public-http}\n`, { mode: 0o600 });
  const running = nativeDeploymentSettings(dir);
  const control = createHostingSettingsControl(dir, { running, allowPublicHttp: true, hasOwner: () => true });
  expect(await control.change({ mode: 'public-http', action: 'plan' })).toMatchObject({ consoleUrl: legacyUrl, recoveryPort: 3001, applied: true });
  expect(await control.change({ mode: 'local', action: 'apply' })).toMatchObject({ consoleUrl: 'http://localhost:3001', httpPort: 3001 });
  expect(readOperatorConfig(join(dir, '.oma')).ports?.console).toBe(3001);
}));

test('tunnel previews are read-only and only the pinned controller can be selected from the Console', async () => fixture(async ({ dir, oma, file }) => {
  const provisioningUrl = 'https://control.example.test';
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  const request = { action: 'plan', mode: 'managed-tunnel', installationId: 'reserved', provisioningUrl };
  await expect(control.change(request)).rejects.toThrow(/trusted by the host/);
  const yaml = `hosting: {trustedProvisioningUrl: ${provisioningUrl}}\n`;
  await writeFile(file, yaml, { mode: 0o600 });
  expect(await control.status()).toMatchObject({ provisioningUrl });
  expect(await control.change(request)).toMatchObject({ mode: 'managed-tunnel', provisioningUrl, applied: false });
  expect(await control.change({ action: 'plan', mode: 'tunnel', consoleUrl: directUrl })).toMatchObject({
    mode: 'tunnel', consoleUrl: directUrl, origin: 'http://oma-tunnel-origin:8093', dnsRequired: false,
  });
  await expect(control.change({ ...request, provisioningUrl: `${provisioningUrl}.invalid` })).rejects.toThrow(/trusted by the host/);
  await expect(control.change({ ...request, action: 'apply' })).rejects.toThrow(/one-time enrollment token/);
  await expect(control.change({ ...request, enrollmentToken: 'fictional' })).rejects.toThrow(/only the fields/);
  expect(await readFile(file, 'utf8')).toBe(yaml);
  for (const filename of ['cloud', 'managed-tunnel', 'hosting-apply.json']) {
    expect(await lstat(join(oma, filename)).catch(error => error.code)).toBe('ENOENT');
  }
}));

test('the strict hosting change contract rejects unsafe origins, credentials and mixed mode fields', async () => fixture(async ({ dir }) => {
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(() => parseHostingChange({ action: 'plan', mode: 'tunnel', apiToken: 'secret' })).toThrow();
  expect(() => parseHostingChange({ action: 'apply', mode: 'external', httpPort: '8080' })).toThrow();
  expect(() => parseHostingChange({ action: 'deploy', mode: 'local' })).toThrow();
  expect(() => parseHostingChange({ action: 'plan', mode: 'direct', consoleUrl: `${directUrl}/admin` })).toThrow();
  for (const input of [
    { mode: 'local', consoleUrl: 'https://localhost' },
    { mode: 'local', bindAddress: '0.0.0.0' },
    { mode: 'local', acmeEmail: 'ops@example.test' },
    { mode: 'direct', consoleUrl: `${directUrl}/admin`, acmeEmail: 'ops@example.test' },
    { mode: 'direct', consoleUrl: 'https://127.0.0.1', acmeEmail: 'ops@example.test' },
    { mode: 'direct', consoleUrl: directUrl, acmeEmail: 'bad email' },
    { mode: 'direct', consoleUrl: directUrl, acmeEmail: 'ops@example.test', trustedProxyIps: [] },
    { mode: 'external', consoleUrl: directUrl },
    { mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['0.0.0.0/0'] },
    { mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'], httpPort: 3000 },
    { mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'], httpPort: 18642 },
  ]) await expect(control.change({ action: 'plan', ...input })).rejects.toThrow();
}));

const directApply = { action: 'apply', mode: 'direct', consoleUrl: directUrl, acmeEmail: 'ops@example.test' } as const;

test.skipIf(process.geteuid?.() === 0)('caller-owned Hosting verifies the private owner via the supervisor Docker client', async () => fixture(async ({ dir, oma }) => {
  const dockerBinary = join(dir, 'docker');
  const trace = join(dir, 'docker-status.json');
  const reply = join(dir, 'owner-status');
  const network = join(dir, 'fixture-network.json');
  const connectorToken = 'fixture-connector-token';
  const dockerEnv = { DOCKER_HOST: 'unix:///fixture-pinned.sock' };
  await writeFile(dockerBinary, `#!${process.execPath}
const args = process.argv.slice(2);
if (process.env.DOCKER_HOST !== ${JSON.stringify(dockerEnv.DOCKER_HOST)} || args.includes(${JSON.stringify(connectorToken)})) process.exit(1);
if (args[0] === 'ps') console.log('${'a'.repeat(64)}');
else if (args[0] === 'exec' && args.at(-1) === 'status') {
  await Bun.write(${JSON.stringify(trace)}, JSON.stringify({ args, host: process.env.DOCKER_HOST, input: await Bun.stdin.text() }));
  console.log('oma-owner-bootstrap-v1:' + await Bun.file(${JSON.stringify(reply)}).text());
} else if (args[0] === 'network' && args[1] === 'create') {
  const flag = name => args[args.indexOf(name) + 1];
  const Labels = Object.fromEntries(args.flatMap((arg, i) => arg === '--label' ? [args[i + 1].split('=')] : []));
  await Bun.write(${JSON.stringify(network)}, JSON.stringify([{ Id: '${'b'.repeat(64)}', Name: args.at(-1), Driver: flag('--driver'),
    Internal: args.includes('--internal'), Labels, IPAM: { Driver: 'default', Config: [{ Subnet: flag('--subnet'), IPRange: flag('--ip-range') }] } }]));
} else if (args[0] === 'network' && args[1] === 'inspect') {
  const state = Bun.file(${JSON.stringify(network)});
  if (!await state.exists()) { console.error('No such network'); process.exit(1); }
  console.log(await state.text());
} else process.exit(1);
`, { mode: 0o700 });
  const running = nativeDeploymentSettings(dir);
  const control = createHostingSettingsControl(dir, { running, docker: { dockerBinary, dockerEnv }, activate: async () => {} });
  const tunnelApply = { action: 'apply', mode: 'tunnel', consoleUrl: directUrl, connectorToken };
  await writeFile(reply, 'empty');
  for (const input of [directApply,
    { action: 'apply', mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'] },
    tunnelApply,
  ]) await expect(control.change(input)).rejects.toThrow(/first Console owner privately/);
  expect(readOperatorConfig(oma)).toEqual({});
  expect(await lstat(network).catch(error => error.code)).toBe('ENOENT');
  const call = JSON.parse(await readFile(trace, 'utf8'));
  expect(call).toEqual({ args: ['exec', 'a'.repeat(64), 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'status'],
    host: dockerEnv.DOCKER_HOST, input: '' });
  await writeFile(reply, 'ready');
  await expect(control.change(directApply)).resolves.toMatchObject({ mode: 'direct', transition: { state: 'applying' } });
  await expect(control.change({ action: 'apply', mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'] }))
    .resolves.toMatchObject({ mode: 'external', transition: { state: 'applying' } });
  await control.change({ action: 'apply', mode: 'local' });
  const tunnel = await control.change(tunnelApply);
  expect(tunnel).toMatchObject({ mode: 'tunnel', transition: { state: 'applying' } });
  expect(JSON.stringify(tunnel)).not.toContain(connectorToken);
  expect((await lstat(join(oma, 'managed-tunnel', 'connector-token'))).mode & 0o777).toBe(0o600);
  expect(readOperatorConfig(oma)).toMatchObject({ console: { cookieSecure: true, registrationEnabled: false } });
}));

test('public apply requires a private owner, then atomically stages secure settings without activation', async () => fixture(async ({ dir, oma, file }) => {
  const original = '# operator notes\nconsole: {docsEnabled: false}\nmaintenance: {incidentMonitoring: false}\n';
  await writeFile(file, original, { mode: 0o600 });
  const running = nativeDeploymentSettings(dir);
  let owner = false;
  const control = createHostingSettingsControl(dir, { running, hasOwner: () => owner });
  await expect(control.change(directApply)).rejects.toThrow(/first Console owner privately/);
  expect(await readFile(file, 'utf8')).toBe(original);
  owner = true;
  expect(await control.change(directApply)).toMatchObject({ mode: 'direct', consoleUrl: directUrl, applied: false, dnsRequired: true });
  expect(readOperatorConfig(oma)).toMatchObject({ console: { url: directUrl, docsEnabled: false, cookieSecure: true, registrationEnabled: false },
    maintenance: { incidentMonitoring: false }, ingress: { mode: 'direct', httpPort: 80, acmeEmail: 'ops@example.test' } });
  expect((await lstat(file)).mode & 0o777).toBe(0o600);
  expect(await control.status()).toMatchObject({ mode: 'direct', applied: false });
  expect(await control.change({ action: 'apply', mode: 'local' })).toMatchObject({ mode: 'local', consoleUrl: localUrl, dnsRequired: false });
  expect(readOperatorConfig(oma)).toMatchObject({ console: { url: localUrl, cookieSecure: false, registrationEnabled: false },
    ingress: { mode: 'local', bindAddress: '127.0.0.1', httpPort: 3000 } });
  expect(readOperatorConfig(oma).ingress?.acmeEmail).toBeUndefined();
}));

test('activation queues while holding the installation and managed-tunnel locks', async () => fixture(async ({ dir, oma, file }) => {
  const original = '# original\r\n{}\r\n';
  await writeFile(file, original, { mode: 0o600 });
  let calls = 0;
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), hasOwner: () => true, activate: async transition => {
    calls++;
    expect(transition).toMatchObject({ previous: original, mode: 'direct', consoleUrl: directUrl });
    expect(transition.next).toBe(await readFile(file, 'utf8'));
    expect((await lstat(join(oma, '.operation'))).isDirectory()).toBe(true);
    expect((await lstat(join(oma, 'managed-tunnel-operation', 'state', 'lock'))).isDirectory()).toBe(true);
  } });
  expect(await control.change(directApply)).toMatchObject({ applied: false, transition: { state: 'applying' } });
  expect(calls).toBe(1);
  expect(await lstat(join(oma, '.operation')).catch(error => error.code)).toBe('ENOENT');
}));

test('immediate activation failure restores exact prior config bytes or absence', async () => fixture(async ({ dir, oma, file }) => {
  const original = '# original\r\n{}\r\n';
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), hasOwner: () => true,
    activate: async () => { throw new Error('injected worker launch failure'); } });
  await expect(control.change(directApply)).rejects.toThrow();
  expect(await lstat(file).catch(error => error.code)).toBe('ENOENT');
  await writeFile(file, original, { mode: 0o600 });
  await expect(control.change(directApply)).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await lstat(join(oma, '.operation')).catch(error => error.code)).toBe('ENOENT');
}));

test('apply refuses stale supervisors and competing host or tunnel operations', async () => fixture(async ({ dir, oma, file }) => {
  const running = nativeDeploymentSettings(dir);
  let ready = false, current = true;
  const control = createHostingSettingsControl(dir, { running, ready: () => ready, isCurrent: () => current, hasOwner: () => true });
  await expect(control.change(directApply)).rejects.toThrow(/operation is in progress/);
  ready = true;
  current = false;
  await expect(control.change(directApply)).rejects.toThrow(/operation is in progress/);
  current = true;
  await mkdir(join(oma, '.operation'), { mode: 0o700 });
  await expect(control.change(directApply)).rejects.toThrow(/operation is in progress/);
  await rm(join(oma, '.operation'), { recursive: true });
  const release = await acquireLock(join(oma, 'managed-tunnel-operation'), { pid: process.pid, opId: 'fixture', command: 'fixture', started_at: '' }, 0);
  try { await expect(control.change(directApply)).rejects.toThrow(/operation is in progress/); }
  finally { await release(); }
  expect(await lstat(file).catch(error => error.code)).toBe('ENOENT');
}));

test('a real queued activation journal blocks further writes until activation starts', async () => fixture(async ({ dir, file }) => {
  const running = nativeDeploymentSettings(dir);
  const control = createHostingSettingsControl(dir, { running, hasOwner: () => true,
    activate: transition => queueHostingApply(dir, transition, { launch: async () => {} }) });
  expect(await control.change(directApply)).toMatchObject({ transition: { state: 'applying' }, applied: false });
  const staged = await readFile(file, 'utf8');
  expect(await control.status()).toMatchObject({ transition: { state: 'applying' }, applied: false });
  const offline = createHostingSettingsControl(dir, { running });
  await expect(offline.change({ action: 'apply', mode: 'local' })).rejects.toThrow(/operation is in progress/);
  expect(await readFile(file, 'utf8')).toBe(staged);
}));

test('enrollment locks a still-private Console without disclosing enrollment or connector state', async () => fixture(async ({ dir, oma, file }) => {
  const cloud = join(oma, 'cloud');
  await mkdir(cloud, { mode: 0o700 });
  await writeFile(join(cloud, 'enrollment.json'), JSON.stringify({ installationId: 'inst_secret', provisioningUrl: 'https://control.example.test' }), { mode: 0o600 });
  await writeFile(join(cloud, 'installation-token'), 'never return the token', { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  const status = await control.status();
  expect(status).toMatchObject({ mode: 'managed-tunnel', consoleUrl: localUrl, managed: true, applied: true,
    bindAddress: '127.0.0.1', httpPort: 3000 });
  expect(JSON.stringify(status)).not.toContain('never return the token');
  expect(JSON.stringify(status)).not.toContain('inst_secret');
  for (const input of [directApply, { mode: 'local' }, { mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'] },
    { mode: 'tunnel', consoleUrl: directUrl }, { mode: 'managed-tunnel', provisioningUrl: 'https://new.example.test', installationId: 'new' }]) {
    for (const action of ['plan', 'apply']) await expect(control.change({ ...input, action })).rejects.toThrow(/hosting provider/);
  }
  expect(await lstat(file).catch(error => error.code)).toBe('ENOENT');
}));

test('an enabled self-managed connector locks staged hosting and never returns its peer or token', async () => fixture(async ({ dir, oma, file }) => {
  const tunnel = join(oma, 'managed-tunnel');
  await mkdir(tunnel, { mode: 0o700 });
  await writeFile(join(tunnel, 'connector.json'), JSON.stringify({ version: 1, owner: randomUUID(), enabled: true, peer: '10.20.30.10' }), { mode: 0o600 });
  await writeFile(join(tunnel, 'connector-token'), 'never return the token', { mode: 0o600 });
  const original = `console: {url: ${directUrl}, registrationEnabled: false}\ningress: {mode: tunnel, httpPort: 18080}\n`;
  await writeFile(file, original, { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await control.status()).toEqual({ mode: 'tunnel', consoleUrl: directUrl, managed: true, applied: true,
    bindAddress: '127.0.0.1', httpPort: 18080 });
  await expect(control.change({ action: 'apply', mode: 'local' })).rejects.toThrow(/managed tunnel/);
  expect(await readFile(file, 'utf8')).toBe(original);
}));

async function catalogWithAlias(oma: string) {
  const ctx = new Context({ home: join(oma, 'catalog-apps') });
  await ctx.saveConfig({ instance_id: 'inst_hosting_fixture', base_domain: 'localhost',
    ingress: { http_port: 3000, https_port: 443, private_port: 8090, tls: 'off', acme_email: null }, channel: 'pinned',
    release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, nightly_window: '01:00-05:00', policy: 'self-managed' }, heartbeat: { url: null } });
  const id = 'testapp';
  const hook = { service: id, script: 'hooks/verify.sh' };
  const manifest = Manifest.parse({ id, name: id, version: '1', description: '', main_service: id,
    resources: { memory_mb: 0, disk_mb: 0 }, routes: [{ name: 'web', host: '{appId}.{base_domain}', port: 8080, service: id }],
    hooks: { setup: hook, verify: hook } });
  await ctx.saveApp({ id, deployment_id: randomUUID(), version: '1', catalog: 'fixture', fingerprint: 'fixture', manifest,
    desired_state: 'stopped', state: 'stopped', links: {}, domains: { web: ['saved.example.test'] }, outputs: [], installed_at: '', updated_at: '',
    last_verify: null, last_backup: null });
  return ctx;
}

test('preview lists saved aliases but apply cannot implicitly expose them', async () => fixture(async ({ dir, oma, file }) => {
  const ctx = await catalogWithAlias(oma);
  const lock = ctx.p('apps', 'testapp', 'app.lock.json');
  const before = await readFile(lock, 'utf8');
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir), hasOwner: () => true });
  expect(await control.change({ ...directApply, action: 'plan' })).toMatchObject({ appDomains: ['saved.example.test'] });
  await expect(control.change(directApply)).rejects.toThrow(/saved app aliases/);
  await expect(control.change({ action: 'apply', mode: 'external', consoleUrl: directUrl, trustedProxyIps: ['127.0.0.1'] })).rejects.toThrow(/saved app aliases/);
  expect(await readFile(lock, 'utf8')).toBe(before);
  expect(await lstat(file).catch(error => error.code)).toBe('ENOENT');
}));

test('the activation guard rejects exposure added after staging and permits unchanged alias listeners', async () => fixture(async ({ oma }) => {
  const local = planConsoleIngress(resolveNativeSettings({}));
  const direct = planConsoleIngress(resolveNativeSettings({ console: { url: directUrl }, ingress: { mode: 'direct', acmeEmail: 'ops@example.test' } }));
  const publicHttp = planConsoleIngress(resolveNativeSettings({ console: { url: publicHttpUrl }, ingress: { mode: 'public-http' } }));
  const ctx = await catalogWithAlias(oma);
  const apps = await ctx.apps();
  expect(() => assertNoHostingAliasExposure(apps, local, direct)).toThrow(/saved app aliases/);
  expect(() => assertNoHostingAliasExposure(apps, local, publicHttp)).toThrow(/saved app aliases/);
  expect(() => assertNoHostingAliasExposure(apps, publicHttp, publicHttp)).not.toThrow();
  expect(() => assertNoHostingAliasExposure(apps, publicHttp, local)).not.toThrow();
  expect(() => assertNoHostingAliasExposure(apps, direct, direct)).not.toThrow();
  expect(() => assertNoHostingAliasExposure(apps, direct, local)).not.toThrow();
  const external = planConsoleIngress(resolveNativeSettings({ console: { url: directUrl },
    ingress: { mode: 'external', trustedProxyIps: ['127.0.0.1'] } }));
  const reusedOrigin = { ...local, config: { ...local.config, http_port: external.config.http_port } };
  expect(() => assertNoHostingAliasExposure(apps, external, reusedOrigin)).toThrow(/saved app aliases/);
}));

test('reapplying unchanged private defaults avoids rewriting settings or queuing a restart', async () => fixture(async ({ dir, file }) => {
  const original = '# preserve this comment\n{}\n';
  await writeFile(file, original, { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir),
    activate: async () => { throw new Error('unexpected restart'); } });
  expect(await control.change({ action: 'apply', mode: 'local' })).toMatchObject({ mode: 'local', applied: true });
  expect(await readFile(file, 'utf8')).toBe(original);
}));

test('private mode resets a legacy non-loopback canonical origin before activation', async () => fixture(async ({ dir, oma, file }) => {
  await writeFile(file, 'console: {url: http://host.example.test:3000}\n', { mode: 0o600 });
  const control = createHostingSettingsControl(dir, { running: nativeDeploymentSettings(dir) });
  expect(await control.change({ action: 'apply', mode: 'local' })).toMatchObject({ mode: 'local', consoleUrl: localUrl, applied: false });
  expect(readOperatorConfig(oma).console?.url).toBe(localUrl);
}));
