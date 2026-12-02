import { afterEach, expect, test } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context, type DockerOptions } from '../../src/app-manager/core/context';
import { schedulerDir } from '../../src/app-manager/platform';
import { JOBS, schedule, type SchedulerRuntime } from '../../src/app-manager/platform/scheduler';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function fixture(docker: DockerOptions = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oma-scheduler-')));
  dirs.push(base);
  const project = path.join(base, 'release & workspace');
  const home = path.join(project, '.oma', 'catalog-apps');
  const ctx = new Context({ home, ...docker });
  await ctx.saveConfig({
    instance_id: 'inst_unit', base_domain: 'localhost', channel: 'stable',
    ingress: { http_port: 18080, https_port: 18443, private_port: 8090, tls: 'off', acme_email: null },
    release_url: 'https://example.com', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' },
    heartbeat: { url: null },
  });
  const calls: [string[], boolean | undefined][] = [];
  const loaded = new Set<string>();
  const binary = path.join(base, 'oma');
  await fs.writeFile(binary, '# fixture, never executed\n', { mode: 0o755 });
  const runtime: SchedulerRuntime = {
    kind: 'darwin', root: true, uid: 0, wsl: false, systemd: false,
    dir: path.join(base, 'LaunchDaemons'), binary,
    async statPath(file) {
      const meta = await fs.lstat(file).catch((error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!meta) return;
      // Test without sudo: simulate root ownership but keep the real fixture types/modes.
      meta.uid = 0;
      if (file !== base && !file.startsWith(base + path.sep)) meta.mode = (meta.mode & ~0o777) | 0o755;
      return meta;
    },
    async run(args, allowFailure) {
      calls.push([args, allowFailure]);
      if (args[0] === 'print') return loaded.has(args[1]);
      if (args[0] === 'bootstrap') loaded.add(`${args[1]}/${path.basename(args[2], '.plist')}`);
      if (args[0] === 'bootout') loaded.delete(args[1]);
      return true;
    },
  };
  return { base, project, ctx, calls, runtime };
}

const label = (job: string) => `agency.openmarketing.omactl.${job}`;

test('scheduler destinations match the privilege level on macOS and Linux', () => {
  expect(schedulerDir('darwin', true, '/var/root')).toBe('/Library/LaunchDaemons');
  expect(schedulerDir('darwin', false, '/Users/oma')).toBe('/Users/oma/Library/LaunchAgents');
  expect(schedulerDir('linux', true, '/root')).toBe('/etc/systemd/system');
  expect(schedulerDir('linux', false, '/home/oma')).toBe('/home/oma/.config/systemd/user');
});

test('installed macOS jobs bootstrap, report and unload only in the system domain', async () => {
  const { ctx, calls, runtime } = await fixture({
    dockerBinary: '/fixture/docker', dockerEnv: { DOCKER_HOST: 'unix:///fixture/docker.sock' },
  });
  const { jobs } = await schedule(ctx, 'install', runtime);
  expect(calls).toEqual(JOBS.flatMap((job) => [
    [['print', `system/${label(job)}`], true],
    [['bootstrap', 'system', path.join(runtime.dir, `${label(job)}.plist`)], undefined],
  ]));
  for (const { files } of jobs) expect((await fs.stat(files[0])).mode & 0o777).toBe(0o600);
  expect((await schedule(ctx, 'status', runtime)).jobs.every((job) => job.installed && 'active' in job && job.active)).toBe(true);
  calls.length = 0;
  // A loaded job must be removable even if its plist has disappeared.
  await fs.unlink(jobs[0].files[0]);
  await schedule(ctx, 'remove', runtime);
  expect(calls).toEqual(JOBS.flatMap((job) => [
    [['print', `system/${label(job)}`], true],
    [['bootout', `system/${label(job)}`], undefined],
  ]));
  expect((await schedule(ctx, 'status', runtime)).jobs.every((job) => !job.installed && 'active' in job && !job.active)).toBe(true);
});

test('system jobs refuse a symlinked daemon directory or log before calling launchctl', async () => {
  const { base, ctx, calls, runtime } = await fixture();
  await fs.symlink(base, runtime.dir);
  await expect(schedule(ctx, 'install', runtime)).rejects.toMatchObject({ code: 'UNSAFE_SCHEDULER_PATH' });
  await fs.unlink(runtime.dir);
  await fs.mkdir(ctx.p('logs'), { mode: 0o700 });
  await fs.symlink(ctx.p('omactl.yml'), ctx.p('logs', 'verify.log'));
  await expect(schedule(ctx, 'install', runtime)).rejects.toMatchObject({
    code: 'UNSAFE_SCHEDULER_PATH', message: expect.stringContaining(ctx.p('logs', 'verify.log')),
  });
  expect(calls).toEqual([]);
});

test('system plists select the installed Docker configuration without snapshotting shell variables', async () => {
  const { project, ctx, runtime } = await fixture({
    dockerBinary: '/fixture/docker', dockerEnv: { DOCKER_HOST: 'unix:///fixture/docker.sock' },
  });
  const { jobs } = await schedule(ctx, 'install', runtime);
  for (const { job, files } of jobs) {
    const plist = await fs.readFile(files[0], 'utf8');
    expect(plist).toContain(`<key>WorkingDirectory</key><string>${project.replace('&', '&amp;')}</string>`);
    expect(plist).toContain(`<string>apps</string><string>--output</string><string>json</string><string>scheduled</string><string>${job}</string>`);
    expect(plist).not.toContain('<string>--home</string>');
    expect(plist).not.toContain('DOCKER_');
    expect(plist).toContain('<key>Umask</key><integer>63</integer>');
  }
});

test.skipIf(process.platform !== 'darwin')('a parsed daemon plist resolves the pinned executable and socket in the catalog CLI', async () => {
  const { base, project, ctx, runtime } = await fixture();
  const docker = { binary: path.join(base, 'pinned docker'), host: 'unix:///fixture/nondefault.sock' };
  await fs.writeFile(path.join(project, '.oma', 'native-install.json'), JSON.stringify({ docker }));
  const resultFile = path.join(base, 'docker-invocation');
  await fs.writeFile(docker.binary, `#!/bin/sh\nprintf '%s\n' "$0" "$DOCKER_HOST" "$*" > "$SCHEDULER_RESULT"\n`, { mode: 0o755 });
  // A lost pin must not cause this test to contact an actual Docker engine.
  await fs.writeFile(path.join(base, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const { jobs } = await schedule(ctx, 'install', runtime);
  const parsed = jobs.map(({ files }) => {
    const plist = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', files[0]]);
    expect(plist.stderr.toString()).toBe('');
    expect(plist.exitCode).toBe(0);
    return JSON.parse(plist.stdout.toString()) as { WorkingDirectory: string; ProgramArguments: string[]; EnvironmentVariables: Record<string, string> };
  });
  const [boot] = parsed;
  expect(boot.WorkingDirectory).toBe(project);
  expect(boot.EnvironmentVariables).toEqual({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' });
  expect(boot.ProgramArguments).toEqual([runtime.binary, 'apps', '--output', 'json', 'scheduled', 'boot-repair']);

  // Substitute Bun and a fixture pin reader for the compiled binary and the root-only
  // installation reader; the actual app CLI and Docker runner consume the plist argv/cwd.
  const cli = import.meta.resolve('../../src/app-manager/cli/index.ts');
  const run = Bun.spawnSync([process.execPath, '--eval', `
    import { readFileSync } from 'node:fs';
    import { resolve } from 'node:path';
    import { runApps } from ${JSON.stringify(cli)};
    const [namespace, ...args] = JSON.parse(process.env.SCHEDULER_ARGV);
    if (namespace !== 'apps') throw new Error('Expected the catalog CLI');
    await runApps(args, resolve('.oma', 'catalog-apps'), () => {
      const { docker } = JSON.parse(readFileSync('.oma/native-install.json', 'utf8'));
      return { dockerBinary: docker.binary, dockerEnv: { DOCKER_HOST: docker.host, SCHEDULER_RESULT: process.env.SCHEDULER_RESULT } };
    });
  `], {
    cwd: boot.WorkingDirectory,
    env: { ...boot.EnvironmentVariables, PATH: base, DOCKER_HOST: 'unix:///fixture/wrong.sock',
      SCHEDULER_ARGV: JSON.stringify(boot.ProgramArguments.slice(1)), SCHEDULER_RESULT: resultFile },
    timeout: 5_000,
  });
  expect(run.stderr.toString()).toBe('');
  expect(await fs.readFile(resultFile, 'utf8')).toBe(`${docker.binary}\n${docker.host}\ninfo --format json\n`);
  // The boot probe succeeded; the minimal catalog has no apps to repair afterward.
  expect(JSON.parse(run.stdout.toString())).toMatchObject({ error: { code: 'APP_REQUIRED' } });
  expect(run.exitCode).toBe(2);
});

test('checkout jobs remain GUI agents with an explicit catalog home', async () => {
  const { base, ctx, calls, runtime } = await fixture();
  const user = { ...runtime, uid: 501, root: false, dir: path.join(base, 'Library', 'LaunchAgents') };
  const { jobs } = await schedule(ctx, 'install', user);
  for (const { job, files } of jobs) {
    expect(calls).toContainEqual([['bootstrap', 'gui/501', files[0]], undefined]);
    const plist = await fs.readFile(files[0], 'utf8');
    expect(plist).toContain(`<string>--home</string><string>${ctx.home.replace('&', '&amp;')}</string>`);
    expect(plist).not.toContain('<key>WorkingDirectory</key>');
    expect((await fs.stat(files[0])).mode & 0o777).toBe(0o644);
    expect(calls).toContainEqual([['print', `gui/501/${label(job)}`], true]);
  }
  await schedule(ctx, 'remove', user);
  for (const job of JOBS) expect(calls).toContainEqual([['bootout', `gui/501/${label(job)}`], undefined]);
});

test('Linux root jobs still install and remove systemd timers', async () => {
  const { base, ctx, calls, runtime } = await fixture();
  const linux = { ...runtime, kind: 'linux', systemd: true, dir: path.join(base, 'systemd') };
  const { jobs } = await schedule(ctx, 'install', linux);
  for (const { job, files } of jobs) {
    expect(calls).toContainEqual([['enable', '--now', `oma-${job}.timer`], undefined]);
    expect(await fs.readFile(files[0], 'utf8')).toContain('Wants=docker.service');
  }
  await schedule(ctx, 'remove', linux);
  for (const job of JOBS) expect(calls).toContainEqual([['disable', '--now', `oma-${job}.timer`], undefined]);
});
