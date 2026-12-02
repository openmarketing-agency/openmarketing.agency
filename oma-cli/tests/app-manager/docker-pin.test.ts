import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '../../src/app-manager/core/context';
import { tar } from '../../src/app-manager/core/tar';
import { Config, Manifest } from '../../src/app-manager/schemas';

const uid = 'ef9535e0-2aad-4611-b937-cec26454f02a';
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture(app: string) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'oma-docker-pin-')));
  dirs.push(home);
  const ambient = join(home, 'ambient');
  const checkout = join(home, 'checkout');
  const binary = join(home, 'custom-docker');
  const host = `unix://${join(home, 'pinned.sock')}`;
  const ctx = new Context({ home });
  const cwd = ctx.appDir(app);
  await mkdir(cwd, { recursive: true });
  await mkdir(ambient);
  await mkdir(checkout);
  // Subprocesses start with only a fixture PATH, so a regression cannot reach any real Docker CLI.
  const fake = join(home, 'fake-docker.ts');
  await writeFile(fake, `
    import { appendFileSync, writeFileSync } from 'node:fs';
    const [home, source, app, ...args] = process.argv.slice(2);
    const command = args[0] === 'compose' ? args[9] : args[0];
    const socket = process.env.DOCKER_HOST;
    appendFileSync(home + '/calls', JSON.stringify({ source, socket, context: process.env.DOCKER_CONTEXT,
      extra: process.env.AMBIENT_ONLY, cwd: process.cwd(), command, args: args.slice(0, 15) }) + '\\n');
    if (source === 'ambient' && app !== 'logs-test') process.exit(99);
    if (command === 'logs') {
      if (!args.includes('--follow')) process.exit(99);
      const hold = args.includes('--timestamps');
      if (hold) process.once('SIGTERM', () => {
        console.log('cancelled');
        process.exit(0);
      });
      process.stdout.write('stdout fixture-private\\n');
      process.stderr.write('stderr fixture-private');
      if (hold) await Bun.sleep(5_000);
    }
    if (command === 'wait') await Bun.sleep(5_000);
    if (args[0] === 'compose' && command === 'ps') console.log(JSON.stringify([app, 'db'].map(Service =>
      ({ Service, State: 'running', Health: 'healthy' }))));
    if (args[0] === 'compose' && command === 'run' && app === 'wordpress') {
      const input = JSON.parse(await Bun.stdin.text());
      if (input.operation !== 'ensure' || !/^[A-Za-z0-9]{24}$/.test(input.password)) process.exit(99);
      console.log(JSON.stringify({ status: 'issued', uuid: '${uid}' }));
    }
    if (args[0] === 'compose' && command === 'run' && app === 'listmonk') {
      const volume = args[args.indexOf('--volume') + 1];
      const target = JSON.parse(args.at(-1));
      if (!volume.endsWith(':/run/oma-listmonk')) process.exit(99);
      const file = volume.split(':')[0] + '/issuance.json';
      writeFileSync(file, JSON.stringify({ version: 1, target, marker: '${uid}', role_id: 2, user_id: 3,
        api_token: 'x'.repeat(48) }), { mode: 0o600 });
    }
    if (args[0] === 'compose' && command === 'exec' && app === 'ghost') {
      if (args.at(-1) !== '${uid}' || !/^[a-f0-9]{32}$/.test(args.at(-2))) process.exit(99);
      console.log(JSON.stringify({ admin_api_key: 'a'.repeat(24) + ':' + 'b'.repeat(64) }));
    }
    if (args.includes('dump')) process.stdout.write(await Bun.file(home + '/snapshot.json').bytes());
    if (command === 'cp') process.stdout.write(await Bun.file(home + '/snapshot.tar').bytes());
  `);
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  for (const [file, source] of [[binary, 'custom'], [join(ambient, 'docker'), 'ambient'], [join(checkout, 'docker'), 'checkout']]) {
    const cmd = [process.execPath, fake, home, source, app].map(quote).join(' ');
    await writeFile(file, `#!/bin/sh\nexec ${cmd} "$@"\n`, { mode: 0o700 });
  }
  const start = (code: string) => Bun.spawn([process.execPath, '-e', `
    import { Context } from './src/app-manager/core/context';
    const home = ${JSON.stringify(home)}, binary = ${JSON.stringify(binary)};
    const pin = { DOCKER_HOST: ${JSON.stringify(host)} };
    const installed = { dockerBinary: binary, dockerEnv: { ...pin, PATH: '/usr/bin:/bin', HOME: home } };
    const checkout = { dockerEnv: { ...process.env, ...pin, PATH: ${JSON.stringify(checkout)} } };
    delete checkout.dockerEnv.DOCKER_CONTEXT;
    ${code}
  `], {
    cwd: join(import.meta.dir, '../..'),
    env: { PATH: ambient, DOCKER_HOST: 'tcp://ambient.invalid:2375', DOCKER_CONTEXT: 'wrong-context', AMBIENT_ONLY: 'checkout-copy' },
    stdout: 'pipe', stderr: 'pipe', timeout: 9000,
  });
  const run = async (code: string) => {
    const child = start(code);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect({ exitCode, stderr: exitCode ? stderr : undefined }).toEqual({ exitCode: 0, stderr: undefined });
    return { stdout, stderr };
  };
  const calls = async (): Promise<{ source: string; socket: string; context?: string; extra?: string;
    cwd: string; command: string; args: string[] }[]> =>
    (await readFile(ctx.p('calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { ctx, cwd, host, start, run, calls };
}

for (const [label, options, source] of [
  ['installed', 'installed', 'custom'], ['checkout', 'checkout', 'checkout'], ['default', '{}', 'ambient'],
]) {
  test(`logs follow streams through the same ${label} Docker selection as buffered commands`, async () => {
    const f = await fixture('logs-test');
    const result = await f.run(`
      import { docker, followLogs } from './src/app-manager/docker';
      const ctx = new Context({ home, ...${options} });
      ctx.secrets.add('fixture-private');
      await docker(ctx, ['version']);
      await followLogs(ctx, 'logs-test', ['--tail', '2']);
    `);
    const pinned = source !== 'ambient';
    const expected = { source, socket: pinned ? f.host : 'tcp://ambient.invalid:2375' };
    const calls = await f.calls();
    expect(calls).toEqual([
      expect.objectContaining({ ...expected, command: 'version' }),
      expect.objectContaining({ ...expected, command: 'logs', cwd: f.cwd }),
    ]);
    expect(calls.map(call => call.context)).toEqual(Array(2).fill(pinned ? undefined : 'wrong-context'));
    expect(calls.map(call => call.extra)).toEqual(Array(2).fill(source === 'custom' ? undefined : 'checkout-copy'));
    expect(calls[1].args.slice(9)).toEqual(['logs', '--follow', '--tail', '2']);
    expect(result).toEqual({ stdout: 'stdout [REDACTED]\n', stderr: 'stderr [REDACTED]' });
  });
}

test('SIGINT stops the pinned logs subprocess and removes its signal handler', async () => {
  const f = await fixture('logs-test');
  const child = f.start(`
    import { followLogs } from './src/app-manager/docker';
    const initial = process.listenerCount('SIGINT');
    await followLogs(new Context({ home, ...installed, timeout: '8' }), 'logs-test', ['--timestamps']);
    if (process.listenerCount('SIGINT') !== initial) process.exitCode = 1;
  `);
  const reader = child.stdout.getReader();
  const stderr = new Response(child.stderr).text();
  try {
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('stdout fixture-private\n');
    child.kill('SIGINT');
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toBe('cancelled\n');
    expect(await child.exited).toBe(0);
    expect(await stderr).toBe('stderr fixture-private');
    expect(await f.calls()).toEqual([expect.objectContaining({ source: 'custom', socket: f.host, command: 'logs' })]);
  } finally {
    if (child.exitCode === null) child.kill('SIGINT');
    await child.exited;
    reader.releaseLock();
  }
}, 10_000);

test('buffered Docker calls retain the requested timeout', async () => {
  const f = await fixture('logs-test');
  const result = await f.run(`
    import { docker } from './src/app-manager/docker';
    const ctx = new Context({ home, ...installed });
    const result = await docker(ctx, ['wait'], { timeout: 1500, allowFailure: true });
    if (result.exitCode === 0) process.exitCode = 1;
  `);
  expect(result).toEqual({ stdout: '', stderr: '' });
  expect(await f.calls()).toEqual([expect.objectContaining({ source: 'custom', socket: f.host, command: 'wait' })]);
}, 10_000);

for (const [app, options, source, resultKey] of [
  ['wordpress', 'installed', 'custom', 'application_password'],
  ['listmonk', 'checkout', 'checkout', 'api_token'],
]) {
  test(`${app} credential provisioning checks health and runs its worker on the same pinned Docker`, async () => {
    const f = await fixture(app);
    const target = { instance_id: 'inst_fixture', app_id: app, deployment_id: uid };
    await saveApp(f.ctx, app);
    const result = await f.run(`
      import { provisionWordPress } from './src/app-manager/wordpress-provision';
      import { provisionListmonk } from './src/app-manager/listmonk-provision';
      const provision = ${app === 'wordpress' ? 'provisionWordPress' : 'provisionListmonk'};
      const result = await provision(new Context({ home, ...${options} }), ${JSON.stringify(target)});
      console.log(${JSON.stringify(resultKey)} in result);
    `);
    expect(result).toEqual({ stdout: 'true\n', stderr: '' });
    const calls = await f.calls();
    expect(calls.map(({ source, socket, context, command, cwd }) => ({ source, socket, context, command, cwd }))).toEqual(
      ['ps', 'run'].map(command => ({ source, socket: f.host, context: undefined, command, cwd: f.cwd })),
    );
    expect(calls[1].args.slice(9)).toEqual(['run', '--rm', '--no-deps', '-T',
      ...(app === 'listmonk' ? ['--interactive=false', '--pull'] : ['--pull', 'never'])]);
    const journal = f.ctx.p('state', `${app}-provision`, 'issuance.json');
    expect((await stat(journal)).mode & 0o777).toBe(0o600);
  });
}

test('Ghost provisions only the matching deployment through the pinned Docker service', async () => {
  const f = await fixture('ghost');
  await saveApp(f.ctx, 'ghost');
  const result = await f.run(`
    import { provisionGhost } from './src/app-manager/ghost-provision';
    const ctx = new Context({ home, ...installed });
    const target = { instance_id: 'inst_fixture', app_id: 'ghost', deployment_id: '${uid}' };
    const stale = await provisionGhost(ctx, { ...target, instance_id: 'other' }).catch(error => error.code);
    if (stale !== 'GHOST_TARGET_CHANGED') process.exit(1);
    const credentials = await provisionGhost(ctx, target);
    console.log('admin_api_key' in credentials);
  `);
  expect(result).toEqual({ stdout: 'true\n', stderr: '' });
  const calls = await f.calls();
  expect(calls.map(({ source, socket, command }) => ({ source, socket, command }))).toEqual(
    ['ps', 'exec'].map(command => ({ source: 'custom', socket: f.host, command })),
  );
  expect(calls[1].args.slice(9)).toEqual(['exec', '-T', '--user', 'node', '--workdir', '/var/lib/ghost/current']);
});

async function saveApp(ctx: Context, id: string) {
  const version = '6.2.0';
  const hook = { service: id, script: 'hooks/test.sh' };
  const manifest = Manifest.parse({ id, name: id, version, description: 'fixture', main_service: id,
    resources: { memory_mb: 0, disk_mb: 0 }, hooks: { setup: hook, verify: hook } });
  await ctx.saveConfig(Config.parse({ instance_id: 'inst_fixture', base_domain: 'localhost',
    ingress: { http_port: 18080, https_port: 18443, tls: 'off', acme_email: null },
    channel: 'pinned', release_url: 'https://example.invalid', updates: 'off',
    backup: { repository: ctx.p('repository'), policy: 'self-managed', nightly_window: '01:00-05:00' },
    heartbeat: { url: null } }));
  await ctx.saveApp({ id, deployment_id: uid, version, manifest, catalog: '1.0', fingerprint: '',
    desired_state: 'running', state: 'running', links: {}, domains: {}, outputs: [],
    installed_at: 'before', updated_at: 'before', last_verify: null, last_backup: null });
  await mkdir(ctx.p('apps', id, 'hooks'));
  await writeFile(ctx.p('apps', id, 'hooks', 'test.sh'), 'true\n');
  await writeFile(ctx.p('apps', id, 'compose.yml'), `services: { ${id}: {} }\n`);
}

test('restore with config reads the binary archive through the pin used to create the staging container', async () => {
  const app = 'restore-test';
  const { ctx, host, run, calls } = await fixture(app);
  await saveApp(ctx, app);
  const snapshot = { ...await ctx.app(app), version: 'old' };
  const binary = Uint8Array.of(0x23, 0x20, 0x80, 0xff, 0x0a);
  await mkdir(ctx.p('secrets'));
  await writeFile(ctx.p('secrets', 'backup.env'), 'RESTIC_PASSWORD=fixture-only\n');
  await writeFile(ctx.p('snapshot.json'), JSON.stringify(snapshot));
  await writeFile(ctx.p('snapshot.tar'), tar({
    'compose.yml': `services: { ${app}: {} }\n`, '.env': 'DEMO=restored\n', 'hooks/test.sh': binary,
  }));
  await run(`
    import { restoreData } from './src/app-manager/backup';
    const ctx = new Context({ home, ...installed });
    ctx.opId = 'restore_test';
    await restoreData(ctx, '${app}', 'fixture', true, { log: async () => {} });
  `);
  const events = await calls();
  expect(events.every(call => call.source === 'custom' && call.socket === host && call.context === undefined)).toBe(true);
  const staging = events.findIndex(call => call.command === 'create');
  const name = events[staging].args[2];
  expect(events.slice(staging, staging + 3).map(call => call.args.slice(0, 3))).toEqual([
    ['create', '--name', name], ['cp', `${name}:/config/${app}/.`, '-'], ['rm', name],
  ]);
  expect(await readFile(ctx.p('apps', app, '.env'), 'utf8')).toBe('DEMO=restored\n');
  expect((await stat(ctx.p('apps', app, '.env'))).mode & 0o777).toBe(0o600);
  expect(new Uint8Array(await readFile(ctx.p('apps', app, 'hooks', 'test.sh')))).toEqual(binary);
  expect((await ctx.app(app)).version).toBe('old');
}, 10_000);
