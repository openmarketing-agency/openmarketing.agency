import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consoleOwnerBootstrap } from '../src/owner-bootstrap';

const id = 'a'.repeat(64);
const email = 'owner@example.test';
const password = 'test-stdin-only\n\\"owner\'password';
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function dockerFixture(reply: string, ids = `${id}\n`, exit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'oma-owner-'));
  dirs.push(dir);
  const binary = join(dir, 'docker');
  const trace = join(dir, 'trace.jsonl');
  writeFileSync(binary, `#!${process.execPath}
const args = process.argv.slice(2);
const input = await Bun.stdin.text();
const row = {args, input, containsSecretInEnv: Object.values(process.env).some(v => v.includes('test-stdin-only'))};
const {appendFileSync} = await import('node:fs');
appendFileSync(process.env.TRACE, JSON.stringify(row) + '\\n');
if (args[0] === 'ps') process.stdout.write(process.env.IDS);
else {
  process.stdout.write(process.env.REPLY);
  if (+process.env.EXIT) process.stderr.write('unsafe diagnostic: ' + input);
  process.exitCode = +process.env.EXIT;
}
`, { mode: 0o700 });
  return {
    dir,
    client: consoleOwnerBootstrap(dir, { binary, env: { TRACE: trace, IDS: ids, REPLY: reply, EXIT: String(exit) } }),
    calls: () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
  };
}

test('registration selects only the current installation and transmits the exact password only on exec stdin', async () => {
  const { dir, client, calls } = dockerFixture('oma-owner-bootstrap-v1:registered\n');
  await expect(client.registerOwner(email, password)).resolves.toBeUndefined();
  const project = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  expect(calls()).toEqual([
    { args: ['ps', '--quiet', '--no-trunc', '--filter', `label=com.docker.compose.project=oma-native-${project}`,
      '--filter', 'label=com.docker.compose.service=console', '--filter', 'label=com.docker.compose.oneoff=False',
      '--filter', `label=com.docker.compose.project.config_files=${join(dir, '.oma', 'compose.native.yaml')}`],
      input: '', containsSecretInEnv: false },
    { args: ['exec', '-i', id, 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'register'],
      input: JSON.stringify({ email, password }), containsSecretInEnv: false },
  ]);
});

test('status accepts only the exact versioned readiness reply and sends no credentials', async () => {
  const ready = dockerFixture('oma-owner-bootstrap-v1:ready\n');
  await expect(ready.client.hasInstallationOwner()).resolves.toBe(true);
  expect(ready.calls().at(-1)).toEqual({ args: ['exec', id, 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'status'],
    input: '', containsSecretInEnv: false });
  await expect(dockerFixture('oma-owner-bootstrap-v1:empty\n').client.hasInstallationOwner()).resolves.toBe(false);
  await expect(dockerFixture('oma-owner-bootstrap-v1:ready\nignored\n').client.hasInstallationOwner()).rejects.toThrow('unexpected reply');
});

test.each(['', `${id}\n${'b'.repeat(64)}\n`, '--unexpected\n'])('refuses ambiguous or invalid Docker targets without sending credentials (%j)', async ids => {
  const { client, calls } = dockerFixture('oma-owner-bootstrap-v1:registered\n', ids);
  await expect(client.registerOwner(email, password)).rejects.toThrow('exactly one running Console');
  expect(calls()).toHaveLength(1);
  expect(calls()[0].input).toBe('');
});

test('does not expose subprocess errors or accept a success reply from a failed process', async () => {
  const { client } = dockerFixture('oma-owner-bootstrap-v1:registered\n', undefined, 1);
  await expect(client.registerOwner(email, password)).rejects.toThrow(new Error(
    'Could not run private Console owner bootstrap. Start the installed Console and verify its image supports owner bootstrap.',
  ));
});

test.each([
  ['already-registered', 'already has an owner'],
  ['invalid-input', 'valid email'],
])('maps the %s reply to a fixed operator error', async (status, error) => {
  const { client } = dockerFixture(`oma-owner-bootstrap-v1:${status}\n`);
  await expect(client.registerOwner(email, password)).rejects.toThrow(error);
});

test('password reset sends only the new password on exec stdin and maps each reply', async () => {
  const { client, calls } = dockerFixture('oma-owner-bootstrap-v1:password-reset\n');
  await expect(client.resetOwnerPassword(password)).resolves.toBeUndefined();
  expect(calls().at(-1)).toEqual({ args: ['exec', '-i', id, 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'reset-password'],
    input: JSON.stringify({ password }), containsSecretInEnv: false });
  await expect(dockerFixture('oma-owner-bootstrap-v1:no-owner\n').client.resetOwnerPassword(password)).rejects.toThrow('oma register');
  await expect(dockerFixture('oma-owner-bootstrap-v1:invalid-input\n').client.resetOwnerPassword(password)).rejects.toThrow('no more than 72 bytes');
  await expect(dockerFixture('oma-owner-bootstrap-v1:registered\n').client.resetOwnerPassword(password)).rejects.toThrow('unexpected reply');
});

test('configure-agents sends the settings only on exec stdin and maps each reply', async () => {
  const settings = JSON.stringify({ provider: 'custom', modelId: 'oma-default', baseUrl: 'https://llm.example.test/v1', modelKey: 'test-stdin-only-key' });
  const { client, calls } = dockerFixture('oma-owner-bootstrap-v1:agents-configured\n');
  await expect(client.configureAgents(settings)).resolves.toBe('configured');
  expect(calls().at(-1)).toEqual({ args: ['exec', '-i', id, 'node', '/app/.owner-bootstrap/scripts/owner-bootstrap.js', 'configure-agents'],
    input: settings, containsSecretInEnv: false });
  await expect(dockerFixture('oma-owner-bootstrap-v1:agents-kept\n').client.configureAgents(settings)).resolves.toBe('kept');
  await expect(dockerFixture('oma-owner-bootstrap-v1:no-owner\n').client.configureAgents(settings)).rejects.toThrow('oma register');
  await expect(dockerFixture('oma-owner-bootstrap-v1:invalid-input\n').client.configureAgents(settings)).rejects.toThrow('Check the agent settings');
  await expect(dockerFixture('oma-owner-bootstrap-v1:agents-failed\n').client.configureAgents(settings)).rejects.toThrow('Could not save');
  await expect(dockerFixture('oma-owner-bootstrap-v1:registered\n').client.configureAgents(settings)).rejects.toThrow('upgrade OMA');
  const large = dockerFixture('oma-owner-bootstrap-v1:agents-configured\n');
  await expect(large.client.configureAgents('x'.repeat(4097))).rejects.toThrow('too large');
  expect(() => large.calls()).toThrow();
});
