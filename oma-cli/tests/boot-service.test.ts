import { afterEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootServiceId, bootServiceStatus, disableBootService, enableBootService, launchdPlist, systemdUnit, waitForDocker, type BootHost } from '../src/boot-service';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));
const dir = '/srv/oma project';

function host(overrides: Partial<BootHost> = {}, { lingerAfterEnable = true, systemd = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oma-boot-'));
  roots.push(root);
  const uid = process.geteuid!();
  mkdirSync(join(root, 'opt/bin'), { recursive: true, mode: 0o755 });
  chmodSync(join(root, 'opt/bin'), 0o755);
  writeFileSync(join(root, 'opt/bin/oma'), '', { mode: 0o755 });
  if (systemd) mkdirSync(join(root, 'run/systemd/system'), { recursive: true });
  const calls: string[][] = [];
  let lingering = false, enabled = false;
  const fake: BootHost = {
    platform: 'linux', uid, home: '/home/owner', user: 'owner', executable: '/opt/bin/oma', root, ...overrides,
    command(binary, args) {
      calls.push([binary, ...args]);
      if (binary === 'loginctl' && args[0] === 'enable-linger') lingering = lingerAfterEnable;
      if (binary === 'loginctl') return { status: 0, stdout: lingering ? 'yes\n' : 'no\n', stderr: '' };
      if (args.includes('enable')) enabled = true;
      if (args.includes('disable')) enabled = false;
      if (args.includes('is-enabled')) return { status: enabled ? 0 : 1, stdout: enabled ? 'enabled\n' : 'disabled\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  };
  return { fake, calls, root };
}

test('systemd units wait for Docker, start and stop through oma, and escape specifiers', () => {
  const user = systemdUnit('/srv/100%', '/home/a b/oma', false);
  expect(user).toContain('ExecStart="/home/a b/oma" _boot-start\n');
  expect(user).toContain('ExecStop="/home/a b/oma" stop\n');
  expect(user).toContain('WorkingDirectory=/srv/100%%\n');
  expect(user).toContain('Type=oneshot\nRemainAfterExit=yes\n');
  expect(user).toContain('WantedBy=default.target');
  expect(user).not.toContain('docker.service');
  const system = systemdUnit('/opt/oma', '/usr/local/bin/oma', true);
  expect(system).toContain('After=docker.service network-online.target');
  expect(system).toContain('WantedBy=multi-user.target');
});

test('launchd plists escape paths and keep the detached supervisor alive', () => {
  const plist = launchdPlist('/Users/a&b/oma', '/Users/a&b/.local/bin/oma');
  expect(plist).toContain('<string>/Users/a&amp;b/.local/bin/oma</string><string>_boot-start</string>');
  expect(plist).toContain('<key>AbandonProcessGroup</key><true/>');
  expect(plist).toContain(`agency.openmarketing.${bootServiceId('/Users/a&b/oma')}`);
});

test('enabling a user stack writes, enables and lingers without starting OMA now', () => {
  const { fake, calls, root } = host();
  const result = enableBootService(dir, fake);
  const file = join(root, 'home/owner/.config/systemd/user', `${bootServiceId(dir)}.service`);
  expect(result).toMatchObject({ kind: 'systemd-user', file, installed: true, enabled: true, startsBeforeLogin: true });
  expect(readFileSync(file, 'utf8')).toBe(systemdUnit(dir, '/opt/bin/oma', false));
  expect(calls).toContainEqual(['systemctl', '--user', 'enable', `${bootServiceId(dir)}.service`]);
  expect(calls.some(call => call.includes('start') || call.includes('--now'))).toBe(false);
  expect(calls).toContainEqual(['loginctl', 'enable-linger', 'owner']);

  expect(disableBootService(dir, fake)).toMatchObject({ installed: false, enabled: false });
  expect(existsSync(file)).toBe(false);
});

test('without lingering permission the user is told the sudo command', () => {
  const { fake } = host({}, { lingerAfterEnable: false });
  const result = enableBootService(dir, fake);
  expect(result.startsBeforeLogin).toBe(false);
  expect(result.notes.join('\n')).toContain('sudo loginctl enable-linger owner');
});

test('refuses replaceable executables and hosts without systemd', () => {
  const writable = host();
  chmodSync(join(writable.root, 'opt/bin/oma'), 0o777);
  expect(() => enableBootService(dir, writable.fake)).toThrow('only you or root can modify');
  expect(() => enableBootService(dir, host({}, { systemd: false }).fake)).toThrow('systemd is not running');
  expect(() => bootServiceStatus(dir, host({ platform: 'win32' }).fake)).toThrow('Linux (systemd) and macOS');
});

test('a root-managed stack needs a root-owned executable', () => {
  const { fake } = host({ uid: 0 });
  if (process.geteuid!() !== 0) expect(() => enableBootService('/opt/oma', fake)).toThrow('only root can modify');
});

test('waits for Docker and gives up with a clear error', async () => {
  let checks = 0, clock = 0;
  await waitForDocker(() => ++checks === 3, { sleep: async ms => { clock += ms; }, now: () => clock });
  expect(checks).toBe(3);
  await expect(waitForDocker(() => false, { timeoutMs: 10, intervalMs: 5, sleep: async ms => { clock += ms; }, now: () => clock }))
    .rejects.toThrow('Docker did not become available');
});
