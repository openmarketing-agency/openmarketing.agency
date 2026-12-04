import { expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../src/app-manager/core/lock';
import { parseIngressSetup } from '../src/ingress-command';
import { parseTunnelCommand } from '../src/managed-tunnel-command';
import { operatorConfigName, parseOperatorConfig } from '../src/operator-config';
import { catalogFixture } from './fixtures/catalog-runtime';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const fixtureCli = fileURLToPath(new URL('./ingress-cli-fixture.ts', import.meta.url));
const projectCli = fileURLToPath(new URL('./project-cli-fixture.ts', import.meta.url));

async function runCli(args: string[], cwd?: string, entry = cli) {
  const child = Bun.spawn([process.execPath, entry, ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, out, err };
}
const runFixtureCli = (args: string[], cwd: string) => runCli(args, cwd, fixtureCli);

test('hosting mode help documents CLI-only public HTTP and distinguishes setup from enrollment', async () => {
  const [setup, enroll] = await Promise.all([runCli(['hosting', 'setup', '--help']), runCli(['hosting', 'enroll', '--help'])]);
  expect(setup.code).toBe(0);
  expect(setup.out).toContain('--mode local|direct|external|tunnel|managed-tunnel|public-http');
  expect(setup.out).toContain('--console HTTP_IP_URL');
  expect(setup.out).toContain('unencrypted');
  expect(setup.out).toContain('--plan (default)');
  expect(setup.out).toContain('--connector-token-stdin');
  expect(setup.out).toContain('omit the token after connecting from Settings');
  expect(setup.out).toContain('--resume');
  expect(enroll.code).toBe(0);
  expect(enroll.out).toContain('--enrollment-token-stdin');
});

test('root help directs interactive users to Hosting while legacy ingress help remains available', async () => {
  const [overall, ingress] = await Promise.all([runCli(['--help']), runCli(['ingress', 'setup', '--help'])]);
  expect(overall.code).toBe(0);
  expect(overall.out).toContain('oma hosting setup|status');
  expect(overall.out).not.toContain('oma ingress setup');
  expect(ingress.code).toBe(0);
  expect(ingress.out).toContain('--mode direct');
  expect(ingress.out).toContain('--mode tunnel');
  expect(ingress.out).toContain('oma ingress setup direct');
  expect(ingress.out).toContain('oma ingress setup tunnel');
  expect(ingress.out).toContain('--api-token-stdin');
  expect(ingress.out).toContain('default');
  expect(ingress.err).toBe('');
});

test('reconfigure is the documented command and setup remains an equivalent alias', async () => {
  const help = await runCli(['--help']);
  expect(help.code).toBe(0);
  expect(help.out).toMatch(/oma reconfigure \[--dev\].*without starting OMA/);
  const usage = await runCli(['reconfigure', '--help']);
  expect(usage.code).toBe(0);
  expect(usage.out).toContain('stage app URL migrations for the next start');
  await installation(configSource, async (root, oma, file) => {
    const [current, legacy] = await Promise.all([
      runCli(['reconfigure'], root, projectCli), runCli(['setup'], root, projectCli),
    ]);
    expect(current.code).toBe(1);
    expect(current.err).toContain('OMA is not installed. Run oma install.');
    expect(legacy).toEqual(current);
    expect(await readdir(oma)).toEqual([operatorConfigName]);
    expect(await readFile(file, 'utf8')).toBe(configSource);
  });
});

test('scripted direct setup infers direct mode and defaults to a plan', async () => {
  expect(await parseIngressSetup(['--console', 'https://CONSOLE.example.test/', '--acme-email', 'ops@example.test'])).toEqual({
    mode: 'direct', consoleUrl: 'https://console.example.test', acmeEmail: 'ops@example.test', apply: false, json: false, closeRegistration: false,
  });
});

test('scripted ingress supports the positional mode and rejects a redundant --mode', async () => {
  const direct = ['--console', 'https://console.example.test', '--acme-email', 'ops@example.test'];
  const tunnel = ['--console', 'https://console.example.test', '--account-id', 'a'.repeat(32), '--zone-id', 'b'.repeat(32)];
  expect(await parseIngressSetup(['direct', ...direct])).toMatchObject({ mode: 'direct', apply: false });
  expect(await parseIngressSetup(['tunnel', ...tunnel])).toMatchObject({ mode: 'tunnel', command: { apply: false } });
  await expect(parseIngressSetup(['direct', '--mode', 'direct', ...direct])).rejects.toThrow('Specify the ingress mode only once');
  await expect(parseIngressSetup(['direct', '--mode', 'tunnel', ...direct])).rejects.toThrow('Specify the ingress mode only once');
});

test('tunnel setup passes the normal flags and credential source to the existing parser', async () => {
  const args = ['--account-id', 'a'.repeat(32), '--zone-id', 'b'.repeat(32), '--console', 'https://console.example.test',
    '--api-token-file', '/private/fixture', '--publish', 'site.example.test', '--publish', 'cms.example.test', '--output', 'json', '--apply'];
  const expected = parseTunnelCommand(['setup', ...args]);
  if (expected.action !== 'setup') throw new Error('Expected tunnel setup');
  expect(await parseIngressSetup(['--mode', 'tunnel', ...args])).toEqual({ mode: 'tunnel', command: expected });
});

test('guided setup prompts only for the missing nonsecret inputs', async () => {
  const answers = ['tunnel', 'a'.repeat(32), 'b'.repeat(32)];
  const asked: string[] = [];
  const result = await parseIngressSetup(['--console', 'https://console.example.test'], async label => {
    asked.push(label);
    return answers.shift()!;
  });
  expect(asked).toEqual(['Ingress mode (direct/tunnel): ', 'Cloudflare account ID: ', 'Cloudflare zone ID: ']);
  const expected = parseTunnelCommand(['setup', '--account-id', 'a'.repeat(32), '--zone-id', 'b'.repeat(32), '--console', 'https://console.example.test']);
  if (expected.action !== 'setup') throw new Error('Expected tunnel setup');
  expect(result).toEqual({ mode: 'tunnel', command: expected });
});

test('guided apply asks the operator to confirm that a private owner account exists before closing registration', async () => {
  const args = ['--console', 'https://console.example.test', '--acme-email', 'ops@example.test', '--apply'];
  const labels: string[] = [];
  const confirmed = await parseIngressSetup(args, async label => { labels.push(label); return 'yes'; });
  expect(labels).toHaveLength(1);
  expect(labels[0]).toContain('already created the first Console account privately');
  expect(confirmed).toHaveProperty('closeRegistration', true);
  expect(await parseIngressSetup(args, async () => '')).toHaveProperty('closeRegistration', false);
});

test('tunnel alias forwards scripted and guided registration closure to the tunnel command', async () => {
  const args = ['--mode', 'tunnel', '--account-id', 'a'.repeat(32), '--zone-id', 'b'.repeat(32), '--console', 'https://console.example.test', '--apply'];
  const scripted = await parseIngressSetup([...args, '--close-registration', '--api-token-stdin']);
  expect(scripted).toMatchObject({ mode: 'tunnel', command: { action: 'setup', closeRegistration: true, tokenStdin: true } });
  const guided = await parseIngressSetup(args, async () => 'yes');
  expect(guided).toMatchObject({ mode: 'tunnel', command: { action: 'setup', closeRegistration: true, tokenStdin: false } });
});

test('a script without an indicated mode fails instead of prompting', async () => {
  await installation(configSource, async root => {
    const result = await runCli(['ingress', 'setup'], root, projectCli);
    expect(result.code).toBe(1);
    expect(result.err).toContain('Use --mode direct or --mode tunnel');
  });
});

test('invalid input is refused before executing either setup mode', async () => {
  const direct = ['--console', 'https://console.example.test', '--acme-email', 'ops@example.test'];
  await expect(parseIngressSetup([...direct, '--apply', '--plan'])).rejects.toThrow('Choose either --plan or --apply');
  await expect(parseIngressSetup(['--mode', 'direct', '--console', 'http://console.example.test', '--acme-email', 'ops@example.test'])).rejects.toThrow('HTTPS');
  await expect(parseIngressSetup(['--mode', 'direct', '--console', 'https://localhost', '--acme-email', 'ops@example.test'])).rejects.toThrow('public DNS');
  await expect(parseIngressSetup(['--mode', 'direct', '--console', 'https://console.example.test', '--acme-email', 'not-an-address'])).rejects.toThrow('email address');
  await expect(parseIngressSetup(['--mode', 'tunnel', '--api-token', 'do-not-echo'])).rejects.toThrow('Unknown ingress option');
  await installation(configSource, async root => {
    const cliResult = await runCli(['ingress', 'setup', '--mode', 'tunnel', '--api-token', 'do-not-echo'], root, projectCli);
    expect(cliResult.code).toBe(1);
    expect(cliResult.err).toContain('Unknown ingress option');
    expect(cliResult.err).not.toContain('do-not-echo');
    expect(cliResult.out).toBe('');
  });
});

const directArgs = ['ingress', 'setup', '--console', 'https://console.example.test', '--acme-email', 'ops@example.test'];
const configSource = `console:
  registrationEnabled: false
  docsEnabled: false
  corsOrigins: [https://client.example.test]
ingress:
  privatePort: 8091
maintenance:
  incidentMonitoring: false
ports:
  consoleBackend: 13001
`;

async function installation(source: string, run: (directory: string, oma: string, file: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'oma-ingress-command-'));
  const oma = join(root, '.oma'), file = join(oma, operatorConfigName);
  try {
    await mkdir(oma, { mode: 0o700 });
    await writeFile(file, source, { mode: 0o600 });
    await run(root, oma, file);
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('a protected .oma with YAML but no installed native manifest is not sufficient for direct setup', async () => {
  await installation(configSource, async (root, oma, file) => {
    const result = await runCli([...directArgs, '--apply'], root, projectCli);
    expect(result.code).toBe(1);
    expect(result.err).toContain('OMA is not installed');
    expect(await readdir(oma)).toEqual([operatorConfigName]);
    expect(await readFile(file, 'utf8')).toBe(configSource);
  });
});

test('direct plan validates the planned listeners and makes no filesystem changes', async () => {
  await installation(configSource, async (root, oma, file) => {
    const result = await runFixtureCli([...directArgs, '--output', 'json'], root);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(result.out)).toMatchObject({ mode: 'direct', apply: false, staged: false, applied: false,
      consoleUrl: 'https://console.example.test', registrationClosed: true,
      listeners: { bindAddress: '0.0.0.0', httpPort: 80, httpsPort: 443, privatePort: 8091 } });
    expect(await readdir(oma)).toEqual([operatorConfigName]);
    expect(await readFile(file, 'utf8')).toBe(configSource);
  });
});

test('a real terminal guides direct setup through missing inputs and previews by default', async () => {
  await installation(configSource, async (root, oma, file) => {
    const transcript: string[] = [];
    const answers = [['Ingress mode (direct/tunnel):', 'direct'], ['Console HTTPS URL:', 'https://console.example.test'],
      ['ACME contact email:', 'ops@example.test']];
    await using terminal = new Bun.Terminal({ cols: 160, data(pty, data) {
      transcript.push(Buffer.from(data).toString());
      if (answers.length && transcript.join('').includes(answers[0][0])) pty.write(answers.shift()![1] + '\n');
    } });
    const child = Bun.spawn([process.execPath, fixtureCli, 'ingress', 'setup'], { cwd: root, terminal, timeout: 3000 });
    expect(await child.exited).toBe(0);
    expect(answers).toEqual([]);
    expect(transcript.join('')).toContain('No changes made');
    expect(transcript.join('')).toContain(`run ${process.geteuid?.() === 0 ? 'sudo ' : ''}oma ingress setup --apply`);
    expect(await readdir(oma)).toEqual([operatorConfigName]);
    expect(await readFile(file, 'utf8')).toBe(configSource);
  });
});

test('a planned Console hostname already claimed by a public catalog app is refused without writes', async () => {
  await catalogFixture(async ({ oma, ctx, configure, install, calls }) => {
    await configure();
    await install('wordpress', { domains: { web: ['console.example.test'] } });
    const file = join(oma, operatorConfigName);
    await writeFile(file, configSource, { mode: 0o600 });
    const result = await runFixtureCli([...directArgs, '--plan'], dirname(oma));
    expect(result.code).toBe(1);
    expect(result.err).toContain('already used by catalog app wordpress/web');
    expect(await readFile(file, 'utf8')).toBe(configSource);
    expect(await readdir(ctx.home)).not.toContain('state');
    expect(await calls()).toEqual([]);
  });
});

test('direct apply atomically stages only ingress and explains the remaining lifecycle', async () => {
  await installation(configSource, async (root, oma, file) => {
    const result = await runFixtureCli([...directArgs, '--apply'], root);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('not active');
    const command = process.geteuid?.() === 0 ? 'sudo oma' : 'oma';
    expect(result.out).toContain(`${command} stop && ${command} reconfigure && ${command} start`);
    expect(await parseOperatorConfig(await readFile(file, 'utf8'))).toEqual({ ...parseOperatorConfig(configSource),
      console: { ...parseOperatorConfig(configSource).console, url: 'https://console.example.test', cookieSecure: true },
      ingress: { ...parseOperatorConfig(configSource).ingress, mode: 'direct', acmeEmail: 'ops@example.test' },
    });
    expect((await lstat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(oma)).not.toContain('.operation');
  });
});

test.each(['{}\n', 'console:\n  registrationEnabled: true\n'])('direct apply refuses to stage public access until registration is explicitly closed', async source => {
  await installation(source, async (root, oma, file) => {
    const plan = await runFixtureCli([...directArgs, '--plan', '--output', 'json'], root);
    expect(plan.code).toBe(0);
    expect(JSON.parse(plan.out).registrationClosed).toBe(false);
    const result = await runFixtureCli([...directArgs, '--apply'], root);
    expect(result.code).toBe(1);
    expect(result.err).toContain('console.registrationEnabled: false');
    expect(await readFile(file, 'utf8')).toBe(source);
    expect(await readdir(oma)).not.toContain('.operation');
  });
});

test('direct apply can close registration atomically with ingress after explicit operator confirmation', async () => {
  await installation('console:\n  registrationEnabled: true\n', async (root, _oma, file) => {
    const preview = await runFixtureCli([...directArgs, '--close-registration', '--output', 'json'], root);
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out)).toMatchObject({ registrationClosed: false, willCloseRegistration: true, staged: false });
    expect(parseOperatorConfig(await readFile(file, 'utf8')).console?.registrationEnabled).toBe(true);
    const result = await runFixtureCli([...directArgs, '--close-registration', '--apply', '--output', 'json'], root);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(JSON.parse(result.out)).toMatchObject({ registrationClosed: true, staged: true, applied: false });
    expect(parseOperatorConfig(await readFile(file, 'utf8'))).toMatchObject({
      console: { registrationEnabled: false, url: 'https://console.example.test', cookieSecure: true }, ingress: { mode: 'direct' },
    });
  });
});

test('direct setup refuses to overlap an active managed tunnel', async () => {
  const source = 'console:\n  url: https://tunnel.example.test\n  registrationEnabled: false\ningress:\n  mode: tunnel\n';
  await installation(source, async (root, oma, file) => {
    const result = await runFixtureCli([...directArgs, '--apply'], root);
    expect(result.code).toBe(1);
    expect(result.err).toContain('managed tunnel');
    expect(await readFile(file, 'utf8')).toBe(source);
    expect(await readdir(oma)).not.toContain('.operation');
  });
});

test('direct setup refuses an unsafe config path without following it', async () => {
  await installation(configSource, async (root, oma, file) => {
    const destination = join(root, 'foreign-config.yaml');
    await writeFile(destination, configSource);
    await rm(file);
    await symlink(destination, file);
    const result = await runFixtureCli([...directArgs, '--apply'], root);
    expect(result.code).toBe(1);
    expect(result.err).toContain('regular file');
    expect(await readFile(destination, 'utf8')).toBe(configSource);
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
    expect(await readdir(oma)).not.toContain('.operation');
  });
});

test('direct apply cannot race a pending tunnel mutation', async () => {
  await installation(configSource, async (root, oma, file) => {
    const release = await acquireLock(join(oma, 'managed-tunnel-operation'), {
      pid: process.pid, opId: 'fixture-owner', command: 'tunnel-setup', started_at: 'fixture-time',
    }, 0);
    try {
      const result = await runFixtureCli([...directArgs, '--apply'], root);
      expect(result.code).toBe(1);
      expect(result.err).toContain('operation holds the mutation lock');
      expect(await readFile(file, 'utf8')).toBe(configSource);
      expect(await readdir(oma)).not.toContain('.operation');
    } finally { await release(); }
  });
});

test('direct setup refuses a saved enabled connector even if operator YAML is not in tunnel mode', async () => {
  await installation(configSource, async (root, oma, file) => {
    const connector = join(oma, 'managed-tunnel');
    await mkdir(connector, { mode: 0o700 });
    await writeFile(join(connector, 'connector.json'), JSON.stringify({ version: 1, enabled: true,
      owner: '26fe06fb-4532-42b1-b20e-b346722574b4', peer: '10.4.5.10' }), { mode: 0o600 });
    const result = await runFixtureCli([...directArgs, '--plan'], root);
    expect(result.code).toBe(1);
    expect(result.err).toContain('cannot overlap a managed tunnel');
    expect(await readFile(file, 'utf8')).toBe(configSource);
  });
});

test('disabled remote ownership records without a local connector are left intact when staging direct ingress', async () => {
  await installation(configSource, async (root, oma, file) => {
    const ownership = join(oma, 'managed-tunnel.json');
    const saved = JSON.stringify({ version: 1, phase: 'disabled', consoleUrl: 'https://tunnel.example.test', apps: {}, remote: {
      accountId: 'a'.repeat(32), zoneId: 'b'.repeat(32), zoneName: 'example.test', name: 'oma-fixture',
      owner: '26fe06fb-4532-42b1-b20e-b346722574b4', dns: {},
    } });
    await writeFile(ownership, saved, { mode: 0o600 });
    const result = await runFixtureCli([...directArgs, '--apply'], root);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(parseOperatorConfig(await readFile(file, 'utf8')).ingress?.mode).toBe('direct');
    expect(await readFile(ownership, 'utf8')).toBe(saved);
  });
});
