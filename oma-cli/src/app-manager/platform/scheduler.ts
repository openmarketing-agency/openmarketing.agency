import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { Context } from '../core/context';
import { fs, path, write, exists } from '../core/fs';
import { schedulerDir, osKind, rootUser, binaryPath, isWsl, systemdAvailable } from './index';
import { OmaError, assert } from '../core/errors';
export const JOBS = ['boot-repair', 'nightly-backup', 'update-check', 'verify'] as const;
const launchLabel = (job: string) => `agency.openmarketing.omactl.${job}`;
export function nightlyMinute(instance: string, window: string) {
  const [a, b] = window.split('-').map((t) => {
    const [h, m] = t.split(':').map(Number);
    assert(h < 24 && m < 60, 'INVALID_WINDOW', 'Invalid nightly backup window', 2);
    return h * 60 + m;
  });
  const duration = (b - a + 1440) % 1440;
  assert(duration > 0, 'INVALID_WINDOW', 'Nightly window must have a nonzero duration', 2);
  return (a + (createHash('sha256').update(instance).digest().readUInt32BE(0) % duration)) % 1440;
}
const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unitArg = (s: string) =>
  '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%') + '"';
export function systemdUnits(
  job: string,
  home: string,
  minute: number,
  binary: string,
  env: Record<string, string> = {},
) {
  const args = [binary, 'apps', '--home', home, '--output', 'json', 'scheduled', job].map(unitArg).join(' ');
  const service = `[Unit]\nDescription=OMA ${job}\nAfter=docker.service\n\n[Service]\nType=oneshot\nExecStart=${args}\n${Object.entries(
    env,
  )
    .map(([k, v]) => `Environment=${unitArg(k + '=' + v)}\n`)
    .join('')}TimeoutStartSec=3600\n`;
  const calendar =
    job === 'nightly-backup'
      ? `*-*-* ${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00`
      : job === 'update-check'
        ? '*-*-* 00/6:00:00'
        : 'hourly';
  const timer = `[Unit]\nDescription=OMA ${job}\n\n[Timer]\n${job === 'boot-repair' ? 'OnBootSec=2min' : `OnCalendar=${calendar}\nPersistent=true`}\nUnit=oma-${job}.service\n\n[Install]\nWantedBy=timers.target\n`;
  return { service, timer };
}
export function launchPlist(
  job: string,
  home: string,
  minute: number,
  binary: string,
  env: Record<string, string> = {},
  daemon?: { installationDir?: string },
) {
  // An explicit --home bypasses the CLI's installation-scoped Docker lookup.
  const installationDir = daemon?.installationDir;
  const args = [binary, 'apps', ...(installationDir ? [] : ['--home', home]), '--output', 'json', 'scheduled', job];
  const directory = installationDir ? `<key>WorkingDirectory</key><string>${xml(installationDir)}</string>` : '';
  const umask = daemon ? `<key>Umask</key><integer>${0o077}</integer>` : '';
  const schedule =
    job === 'boot-repair'
      ? '<key>RunAtLoad</key><true/>'
      : job === 'nightly-backup'
        ? `<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${Math.floor(minute / 60)}</integer><key>Minute</key><integer>${minute % 60}</integer></dict>`
        : `<key>StartInterval</key><integer>${job === 'verify' ? 3600 : 21600}</integer>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${launchLabel(job)}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>${directory}${umask}${schedule}<key>EnvironmentVariables</key><dict>${Object.entries(
    env,
  )
    .map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join(
      '',
    )}</dict><key>StandardOutPath</key><string>${xml(path.join(home, 'logs', job + '.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(home, 'logs', job + '.log'))}</string></dict></plist>\n`;
}
async function controller(args: string[], allowFailure = false): Promise<boolean> {
  const command = osKind() === 'darwin' ? '/bin/launchctl' : 'systemctl';
  try {
    const child = Bun.spawn([command, ...args], { stdout: 'pipe', stderr: 'pipe', timeout: 30000 });
    const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    if (exit !== 0 && !allowFailure)
      throw new OmaError('SCHEDULER_FAILED', `${command}: ${stderr}`, 3);
    return exit === 0;
  } catch (e) {
    if (allowFailure) return false;
    throw e;
  }
}
export type SchedulerRuntime = {
  kind: string;
  dir: string;
  binary: string;
  root: boolean;
  uid: number;
  wsl: boolean;
  systemd: boolean;
  statPath: (file: string) => Promise<Stats | undefined>;
  run: (args: string[], allowFailure?: boolean) => Promise<boolean>;
};

const statPath: SchedulerRuntime['statPath'] = (file) => fs.lstat(file).catch((error) => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});

function assertSystemPath(safe: unknown, file: string) {
  assert(safe, 'UNSAFE_SCHEDULER_PATH', `Unsafe path for a system launchd job: ${file}`, 3);
}

async function systemDirectory(file: string, inspect: SchedulerRuntime['statPath'], createMode?: number) {
  assertSystemPath(path.isAbsolute(file) && path.normalize(file) === file, file);
  const parent = path.dirname(file);
  if (parent !== file) await systemDirectory(parent, inspect);
  let entry = await inspect(file);
  if (!entry && createMode !== undefined) {
    await fs.mkdir(file, { mode: createMode }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    entry = await inspect(file);
  }
  assertSystemPath(entry?.isDirectory() && entry.uid === 0 && !(entry.mode & 0o022), file);
}

export async function schedule(
  ctx: Context,
  command: 'install' | 'remove' | 'status',
  overrides: Partial<SchedulerRuntime> = {},
) {
  const kind = overrides.kind ?? osKind(), root = overrides.root ?? rootUser();
  const runtime: SchedulerRuntime = {
    kind,
    dir: schedulerDir(kind, root),
    binary: binaryPath(),
    root,
    uid: process.getuid?.() ?? 0,
    wsl: await isWsl(),
    systemd: await systemdAvailable(),
    statPath,
    run: controller,
    ...overrides,
  };
  assert(
    ['linux', 'darwin'].includes(runtime.kind),
    'UNSUPPORTED_PLATFORM',
    'Scheduling requires Linux, WSL2 or macOS',
    3,
  );
  const dir = runtime.dir, mac = runtime.kind === 'darwin', daemon = mac && runtime.root;
  const jobs = JOBS.map((job) => ({
    job,
    files: mac
      ? [path.join(dir, `${launchLabel(job)}.plist`)]
      : [path.join(dir, `oma-${job}.service`), path.join(dir, `oma-${job}.timer`)],
  }));
  const flags = runtime.root ? [] : ['--user'];
  const domain = daemon ? 'system' : `gui/${runtime.uid}`;
  if (daemon && command === 'install') {
    await systemDirectory(ctx.home, runtime.statPath);
    await systemDirectory(dir, runtime.statPath, 0o755);
  } else if (daemon && command === 'remove') {
    // Do not traverse a replaced daemon directory, or create it just to unload a job.
    await systemDirectory(path.dirname(dir), runtime.statPath);
    if (await runtime.statPath(dir)) await systemDirectory(dir, runtime.statPath);
  }
  const config = await ctx.config();
  const minute = nightlyMinute(config.instance_id, config.backup.nightly_window);
  if (command === 'status')
    return {
      jobs: await Promise.all(
        jobs.map(async (j) => ({
          ...j,
          installed: (await Promise.all(j.files.map(exists))).every(Boolean),
          active: await runtime.run(
            mac
              ? ['print', `${domain}/${launchLabel(j.job)}`]
              : [...flags, 'is-active', `oma-${j.job}.timer`],
            true,
          ),
        })),
      ),
    };
  assert(
    !/^(bun|node)(?:\.exe)?$/.test(path.basename(runtime.binary)),
    'COMPILED_BINARY_REQUIRED',
    'Install schedules using a compiled oma binary',
  );
  if (runtime.wsl)
    assert(runtime.systemd, 'SYSTEMD_DISABLED', 'Enable systemd before installing schedules');
  const env: Record<string, string> = { PATH: daemon ? '/usr/bin:/bin:/usr/sbin:/sbin' : process.env.PATH ?? '' };
  if (!daemon) {
    for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG'])
      if (process.env[key]) env[key] = process.env[key]!;
  }
  let binary = runtime.binary;
  if (daemon && command === 'install') {
    assertSystemPath(path.isAbsolute(binary), binary);
    binary = await fs.realpath(binary);
    await systemDirectory(path.dirname(binary), runtime.statPath);
    const executable = await runtime.statPath(binary);
    assertSystemPath(executable?.isFile() && executable.uid === 0 && !(executable.mode & 0o022) && (executable.mode & 0o100), binary);
    await systemDirectory(ctx.p('logs'), runtime.statPath, 0o700);
    for (const job of JOBS) {
      const file = ctx.p('logs', `${job}.log`);
      const log = await runtime.statPath(file);
      assertSystemPath(!log || (log.isFile() && log.uid === 0 && log.nlink === 1 && (log.mode & 0o777) === 0o600), file);
    }
  } else if (!mac || command === 'install') {
    await fs.mkdir(ctx.p('logs'), { recursive: true, mode: 0o700 });
  }
  // This is the unified CLI's default catalog home relative to an installation.
  const oma = path.dirname(ctx.home);
  const installationDir = path.basename(oma) === '.oma' && path.basename(ctx.home) === 'catalog-apps'
    ? path.dirname(oma)
    : undefined;
  for (const { job, files } of jobs) {
    if (command === 'install') {
      if (mac) await write(files[0], launchPlist(job, ctx.home, minute, binary, env, daemon ? { installationDir } : undefined), daemon ? 0o600 : 0o644);
      else {
        const units = systemdUnits(job, ctx.home, minute, runtime.binary, env);
        await write(
          files[0],
          runtime.root
            ? units.service.replace(
                'After=docker.service',
                'After=docker.service\nWants=docker.service',
              )
            : units.service,
        );
        await write(files[1], units.timer);
      }
    }
    if (mac) {
      const service = `${domain}/${launchLabel(job)}`;
      const loaded = await runtime.run(['print', service], true);
      if (loaded) await runtime.run(['bootout', service]);
      if (command === 'install') await runtime.run(['bootstrap', domain, files[0]]);
    } else if (command === 'install') {
      await runtime.run([...flags, 'daemon-reload']);
      await runtime.run([...flags, 'enable', '--now', `oma-${job}.timer`]);
    } else if (await exists(files[1]))
      await runtime.run([...flags, 'disable', '--now', `oma-${job}.timer`]);
    if (command === 'remove') for (const file of files) await fs.rm(file, { force: true });
  }
  if (!mac) {
    await runtime.run([...flags, 'daemon-reload']);
    if (!runtime.root)
      ctx.warn(
        'LINGERING_REQUIRED',
        'User timers need lingering: ask an administrator to run loginctl enable-linger for this user',
      );
  }
  return { jobs: jobs.map((j) => ({ ...j, installed: command === 'install' })) };
}
