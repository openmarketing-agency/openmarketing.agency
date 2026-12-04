import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../src/app-manager/core/lock';
import { saveConsoleOrigin } from '../src/console-domain';
import { runCliHostingChange } from '../src/hosting-command';
import { hostingRequest, readHostingEnrollment } from '../src/hosting-enrollment';
import { applyManagedSetup, confirmManagedSetupReservation, enrollManagedInstallation, readManagedSetupState, resumeManagedSetup, runManagedSetupWorker, type ManagedSetupWorkerDependencies } from '../src/hosting-managed-setup';
import { createHostingSettingsControl, type HostingChangeResult } from '../src/hosting-settings';
import { enrolledTunnelPort, managedConnectorStatePath } from '../src/managed-tunnel-peer';
import { resolveNativeSettings } from '../src/native-compose';
import { readOperatorConfig, serializeOperatorConfig } from '../src/operator-config';
import { withProgressOutput } from '../src/progress';

const input = { provisioningUrl: 'https://controller.example.test', installationId: 'install_42', enrollmentToken: 'fixture-single-use' };
const identity = { provisioningUrl: input.provisioningUrl, installationId: input.installationId };
const privateConfig = 'console: {url: http://localhost:3400}\nports: {console: 3400}\n';

async function fixture(run: (dir: string, oma: string) => Promise<void>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-managed-setup-')));
  const oma = join(dir, '.oma');
  mkdirSync(oma, { mode: 0o700 });
  writeFileSync(join(oma, 'config.yaml'), privateConfig, { mode: 0o600 });
  try { await run(dir, oma); } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function locked<T>(oma: string, run: () => Promise<T>) {
  const release = await acquireLock(join(oma, 'managed-tunnel-operation'), {
    pid: process.pid, opId: crypto.randomUUID(), command: 'fixture', started_at: new Date().toISOString(),
  }, 0);
  const operation = join(oma, '.operation');
  mkdirSync(operation, { mode: 0o700 });
  try { return await run(); } finally { rmSync(operation, { recursive: true }); await release(); }
}

const credentials = { installationId: input.installationId, installationToken: 'fixture-installation', connectorToken: 'Zml4dHVyZQ==' };
const enrolled = (async (_url: string | URL | Request, _init?: RequestInit) => Response.json(credentials)) as typeof fetch;

const files = (dir: string): Array<[string, string]> => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const file = join(dir, entry.name);
  return entry.isDirectory() ? files(file) : [[file, readFileSync(file, 'utf8')]];
});

test('commits enrollment and queues only a fixed worker in the same installation', () => fixture(async (dir, oma) => {
  const calls: string[] = [];
  const result = await locked(oma, () => applyManagedSetup(dir, input, {
    applied: () => resolveNativeSettings(readOperatorConfig(oma)),
    transport: (async (url, init) => {
      calls.push('enroll');
      expect(readHostingEnrollment(oma)).toBeUndefined();
      expect(String(url)).toBe(`${identity.provisioningUrl}/v1/installations/install_42/enroll`);
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${input.enrollmentToken}`);
      return Response.json(credentials);
    }) as typeof fetch,
    async launch(directory) {
      calls.push('launch');
      expect(directory).toBe(dir);
      expect(readHostingEnrollment(oma)).toEqual(identity);
      expect(await readManagedSetupState(dir)).toMatchObject({ enrolled: true, operation: 'queued', connector: 'missing', publication: 'unpublished' });
    },
  }));
  expect(result).toEqual({ state: 'applying' });
  expect(calls).toEqual(['enroll', 'launch']);
  expect(readFileSync(join(oma, 'config.yaml'), 'utf8')).toBe(privateConfig);
  const journal = files(oma).find(([path]) => path.endsWith('managed-setup.json'))!;
  expect(statSync(journal[0]).mode & 0o777).toBe(0o600);
  expect(files(oma).every(([, contents]) => !contents.includes(input.enrollmentToken))).toBe(true);
}));

test('keeps committed enrollment after launch failure and resumes without a token', () => fixture(async (dir, oma) => {
  const applied = () => resolveNativeSettings(readOperatorConfig(oma));
  await expect(locked(oma, () => applyManagedSetup(dir, input, { transport: enrolled, applied,
    launch: async () => { throw new Error(input.enrollmentToken); },
  }))).rejects.toThrow('Enrollment is saved');
  expect(readHostingEnrollment(oma)).toEqual(identity);
  expect(await readManagedSetupState(dir)).toMatchObject({ enrolled: true, operation: 'failed', canResume: true });
  const forbidden = (async (_url: string | URL | Request, _init?: RequestInit): Promise<Response> => { throw new Error('unexpected enrollment request'); }) as typeof fetch;
  await expect(locked(oma, () => applyManagedSetup(dir, { ...input, installationId: 'other' }, {
    transport: forbidden, applied, launch: async () => { throw new Error('unexpected launch'); },
  }))).rejects.toThrow(/already enrolled/i);
  const launches: string[] = [];
  expect(await locked(oma, () => resumeManagedSetup(dir, { applied, launch: async directory => { launches.push(directory); } })))
    .toEqual({ state: 'applying' });
  expect(launches).toEqual([dir]);
  expect(files(oma).every(([, contents]) => !contents.includes(input.enrollmentToken))).toBe(true);
}));

test('refuses enrollment on a self-hosted or publicly configured installation before network or launch', () => fixture(async (dir, oma) => {
  const options = { transport: enrolled, applied: () => resolveNativeSettings(readOperatorConfig(oma)),
    launch: async () => { throw new Error('unexpected launch'); } };
  const run = () => locked(oma, () => applyManagedSetup(dir, input, options));
  writeFileSync(join(oma, 'managed-tunnel.json'), '{}');
  await expect(run()).rejects.toThrow(/host-managed tunnel/i);
  rmSync(join(oma, 'managed-tunnel.json'));
  writeFileSync(join(oma, 'config.yaml'), 'console: {url: https://public.example.test}\n');
  await expect(run()).rejects.toThrow(/private/i);
  expect(readHostingEnrollment(oma)).toBeUndefined();
}));

test('resume cannot begin a fresh enrollment and apply requires the shared locks', () => fixture(async (dir, oma) => {
  await expect(applyManagedSetup(dir, input, { transport: enrolled })).rejects.toThrow(/operation locks/);
  await expect(locked(oma, () => resumeManagedSetup(dir))).rejects.toThrow(/enroll/i);
  expect(readHostingEnrollment(oma)).toBeUndefined();
}));

test('SSH enrollment requires a private applied Console and holds the domain lock through commit', () => fixture(async (dir, oma) => {
  const makePrivate = () => resolveNativeSettings(readOperatorConfig(oma));
  const exposed = () => resolveNativeSettings({ console: { url: 'https://old.example.test' } });
  let posts = 0;
  const transport = (async (_url: string | URL | Request, _init?: RequestInit) => {
    posts++;
    await expect(saveConsoleOrigin(dir, 'https://changed.example.test')).rejects.toThrow(/operation/i);
    return Response.json(credentials);
  }) as typeof fetch;
  await expect(locked(oma, () => enrollManagedInstallation(dir, input, { transport, applied: exposed }))).rejects.toThrow(/private/);
  expect(posts).toBe(0);
  expect(await locked(oma, () => enrollManagedInstallation(dir, input, { transport, applied: makePrivate }))).toEqual(identity);
  expect(await locked(oma, () => enrollManagedInstallation(dir, input, { transport, applied: makePrivate }))).toEqual(identity);
  expect(posts).toBe(1);
  expect(await readManagedSetupState(dir)).toMatchObject({ enrolled: true, operation: 'idle', canResume: true });
  await expect(saveConsoleOrigin(dir, 'https://changed.example.test')).rejects.toThrow();
}));

const consoleUrl = 'https://console.example.test';
const peer = '10.42.43.10';
const origin = `http://oma-tunnel-origin:${enrolledTunnelPort}`;

function workerFixture(dir: string, oma: string) {
  const calls: string[] = [];
  let applied = resolveNativeSettings(readOperatorConfig(oma));
  const deps: ManagedSetupWorkerDependencies = {
    responseGraceMs: 0,
    async startConnector() {
      const status = await readManagedSetupState(dir);
      expect(status.operation).toBe('running');
      expect(status.publication).toBe('unpublished');
      calls.push('connector');
    },
    async hasOwner() { return true; },
    async request(action, body) {
      return hostingRequest(oma, action, body, (async (url, init) => {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-installation');
        expect(new URL(String(url)).origin).toBe(identity.provisioningUrl);
        calls.push(action);
        if (action === 'prepare-console') return Response.json({ consoleUrl });
        expect(JSON.parse(String(init?.body))).toEqual({ consoleUrl, origin });
        expect(applied.platformManaged).toBe(true);
        expect((await readManagedSetupState(dir)).publication).toBe('unverified');
        return Response.json({ consoleUrl, status: 'pending' });
      }) as typeof fetch);
    },
    async connector() { return { state: 'ready', origin, peer }; },
    applied: () => applied,
    async validate(_settings, persist) { calls.push('validate'); await persist(); },
    async stop() { calls.push('stop'); },
    async setup() { calls.push('setup'); applied = resolveNativeSettings(readOperatorConfig(oma), false, peer); },
    async start() { calls.push('start'); },
  };
  return { deps, calls };
}

test('the locked worker starts the connector, restarts separately, and persists only confirmed publication', () => fixture(async (dir, oma) => {
  const { deps, calls } = workerFixture(dir, oma);
  await locked(oma, () => applyManagedSetup(dir, input, { transport: enrolled, applied: deps.applied, launch: async () => {} }));
  expect(calls).toEqual([]);
  await runManagedSetupWorker(dir, deps);
  expect(calls).toEqual(['connector', 'prepare-console', 'validate', 'stop', 'setup', 'start', 'activate-console']);
  expect(readHostingEnrollment(oma)).toEqual(identity);
  expect(await readManagedSetupState(dir, async () => 'starting')).toMatchObject({
    enrolled: true, operation: 'complete', connector: 'starting', publication: 'pending', consoleUrl, canResume: true,
  });
  await runManagedSetupWorker(dir, deps);
  expect(calls.filter(action => action === 'activate-console')).toHaveLength(1);
}));

test('CLI managed apply returns the reserved URL when local setup completes with publication pending', () => fixture(async (dir, oma) => {
  const { deps } = workerFixture(dir, oma);
  const starting = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  const start = deps.startConnector;
  deps.startConnector = async () => {
    await start();
    writeFileSync(managedConnectorStatePath(oma), JSON.stringify({ version: 1, owner: crypto.randomUUID(), enabled: true,
      mode: 'cloud', ...identity, peer }), { mode: 0o600 });
    starting.resolve();
    await ready.promise;
  };
  let worker: Promise<void> | undefined;
  const change = async (): Promise<HostingChangeResult> => {
    const transition = await locked(oma, () => applyManagedSetup(dir, input, { transport: enrolled, applied: deps.applied,
      launch: async () => { worker = runManagedSetupWorker(dir, deps); } }));
    return { mode: 'managed-tunnel', consoleUrl: 'http://localhost:3400', applied: false, managed: true, appDomains: [], dnsRequired: false, transition };
  };
  const readStatus = () => createHostingSettingsControl(dir, { running: deps.applied() }).status();
  const applied = withProgressOutput(true, () => runCliHostingChange(dir, { ...input, action: 'apply', mode: 'managed-tunnel' }, { change },
    { readStatus, pollMs: 5 }));
  try {
    expect(await Promise.race([starting.promise.then(() => 'starting'), applied])).toBe('starting');
    ready.resolve();
    expect(await applied).toMatchObject({ mode: 'managed-tunnel', consoleUrl, applied: true, transition: { state: 'pending' }, canResume: true });
  } finally { ready.resolve(); await Promise.allSettled([worker, applied]); }
}));

test('pins a reserved hostname even when failed local setup restores the private config', () => fixture(async (dir, oma) => {
  const { deps, calls } = workerFixture(dir, oma);
  const options = { applied: deps.applied, launch: async () => {} };
  const setup = deps.setup;
  let failOnce = true;
  deps.setup = async () => { if (failOnce) { failOnce = false; throw new Error(input.enrollmentToken); } await setup(); };
  await locked(oma, () => applyManagedSetup(dir, input, { ...options, transport: enrolled }));
  await runManagedSetupWorker(dir, deps);
  expect(readFileSync(join(oma, 'config.yaml'), 'utf8')).toBe(privateConfig);
  expect(await readManagedSetupState(dir)).toMatchObject({ operation: 'failed', publication: 'unpublished', consoleUrl });
  expect(readHostingEnrollment(oma)).toEqual(identity);
  expect(files(oma).every(([, contents]) => !contents.includes(input.enrollmentToken))).toBe(true);
  expect(() => confirmManagedSetupReservation(oma, { consoleUrl: 'https://different.example.test' })).toThrow(/reserved Console hostname/);
  expect(confirmManagedSetupReservation(oma, { consoleUrl: `${consoleUrl}/` })).toBe(consoleUrl);
  calls.splice(0);
  deps.request = async action => { calls.push(action); return { consoleUrl: 'https://different.example.test' }; };
  await locked(oma, () => resumeManagedSetup(dir, options));
  await runManagedSetupWorker(dir, deps);
  expect(calls).toEqual(['connector', 'prepare-console']);
  expect(await readManagedSetupState(dir)).toMatchObject({ operation: 'failed', publication: 'unpublished', consoleUrl, canResume: true,
    message: expect.stringContaining('reserved Console hostname') });
  expect(readFileSync(join(oma, 'config.yaml'), 'utf8')).toBe(privateConfig);
}));

test('an uncertain activation is unverified and a token-free resume can confirm the same URL', () => fixture(async (dir, oma) => {
  const { deps } = workerFixture(dir, oma);
  const options = { applied: deps.applied, launch: async () => {} };
  deps.startConnector = async () => {};
  let status: 'timeout' | 'live' = 'timeout';
  deps.request = async (action, body) => {
    if (action === 'prepare-console') return { consoleUrl };
    expect(body).toEqual({ consoleUrl, origin });
    if (status === 'timeout') throw new Error('activation response lost');
    return { consoleUrl, status };
  };
  await locked(oma, () => applyManagedSetup(dir, input, { ...options, transport: enrolled }));
  await runManagedSetupWorker(dir, deps);
  expect(await readManagedSetupState(dir, async () => 'ready')).toMatchObject({
    operation: 'failed', connector: 'ready', publication: 'unverified', consoleUrl, canResume: true,
  });
  expect(readOperatorConfig(oma).console).toMatchObject({ url: consoleUrl, platformManaged: true, registrationEnabled: false });
  status = 'live';
  await locked(oma, () => resumeManagedSetup(dir, options));
  await runManagedSetupWorker(dir, deps);
  expect(await readManagedSetupState(dir, async () => 'ready')).toMatchObject({ operation: 'complete', publication: 'live', canResume: false });
  expect(await readManagedSetupState(dir, async () => 'degraded')).toMatchObject({ operation: 'complete', publication: 'live', canResume: true });
}));

test('a worker that lost its lock is interrupted and resumable even after a prior live report', () => fixture(async (dir, oma) => {
  const options = { applied: () => resolveNativeSettings(readOperatorConfig(oma)), launch: async () => {} };
  await locked(oma, () => applyManagedSetup(dir, input, { ...options, transport: enrolled }));
  const journal = join(oma, 'cloud', 'managed-setup.json');
  const queued = JSON.parse(readFileSync(journal, 'utf8'));
  writeFileSync(journal, JSON.stringify({ ...queued, operation: 'running', workerId: crypto.randomUUID(), publication: 'live', consoleUrl }));
  expect(await readManagedSetupState(dir, async () => 'ready')).toMatchObject({ operation: 'interrupted', canResume: true,
    message: expect.stringMatching(/resume/i), connector: 'ready', publication: 'live' });
  await locked(oma, () => resumeManagedSetup(dir, options));
  expect(await readManagedSetupState(dir, async () => 'ready')).toMatchObject({ operation: 'queued', publication: 'live', consoleUrl });
}));

test('a Console configured by legacy CLI has no fabricated publication proof', () => fixture(async (dir, oma) => {
  await locked(oma, () => enrollManagedInstallation(dir, input, { transport: enrolled, applied: () => resolveNativeSettings(readOperatorConfig(oma)) }));
  writeFileSync(join(oma, 'config.yaml'), serializeOperatorConfig({ console: { url: consoleUrl, platformManaged: true, registrationEnabled: false },
    ingress: { mode: 'tunnel' } }));
  expect(await readManagedSetupState(dir, async () => 'ready')).toMatchObject({
    operation: 'idle', connector: 'ready', publication: 'unverified', canResume: true, consoleUrl,
  });
}));

test('the real detached launcher passes only fixed argv and survives the launcher exiting', () => fixture(async (dir, oma) => {
  const script = fileURLToPath(new URL('./fixtures/hosting-managed-setup-driver.ts', import.meta.url));
  const launcher = Bun.spawn([process.execPath, script, 'launch'], { cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, FIXTURE_ENROLLMENT_TOKEN: input.enrollmentToken } });
  const [exit, stdout, stderr] = await Promise.all([launcher.exited,
    new Response(launcher.stdout).text(), new Response(launcher.stderr).text()]);
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
  expect(JSON.parse(stdout)).toEqual({ state: 'applying' });
  const deadline = Date.now() + 4_000;
  let status = await readManagedSetupState(dir);
  for (; status.operation !== 'failed' && Date.now() < deadline; status = await readManagedSetupState(dir)) await Bun.sleep(20);
  expect(status).toMatchObject({ operation: 'failed', message: expect.stringContaining('connector could not start') });
  expect(JSON.parse(readFileSync(join(oma, 'worker-report.json'), 'utf8'))).toEqual({
    cwd: dir, argv: ['_hosting-managed-apply'], parentAlive: false, environmentAllowed: true,
  });
  expect(files(oma).every(([, contents]) => !contents.includes(input.enrollmentToken))).toBe(true);
}));
