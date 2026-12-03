import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installedNative, nativeStack, type StackStatus, type StackTarget } from './native-stack';
import { inInstallationDirectory, stackProjectDirectory, validateStackProjectDirectory } from './installation-directory';

const workingDir = () => realpathSync(process.cwd());
export const installed = (dir = stackProjectDirectory()) => installedNative(join(dir, '.oma'));
const native = (dir: string) => {
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  return nativeStack(dir, `oma-${id}`);
};
const requireInstalled = (dir: string) => {
  const current = installed(dir);
  if (!current) throw new Error('OMA is not installed. Run oma install.');
  return current;
};

export function applyStack(command: 'install' | 'upgrade', requested?: string, bundle?: string, dev = false) {
  const dir = dev ? workingDir() : stackProjectDirectory();
  if (dev) validateStackProjectDirectory(dir);
  return native(dir).apply(command, { requested, bundle: bundle && resolve(bundle), dev, createProject: !dev });
}

export async function stackStatus(doctor = false): Promise<StackStatus> {
  const dir = stackProjectDirectory();
  const current = installed(dir);
  return current ? inInstallationDirectory(dir, () => native(dir).status(current, doctor)) : { version: null, ready: false, services: [] };
}

export async function uninstallStack() {
  const dir = stackProjectDirectory();
  const manifest = installed(dir);
  if (!manifest) return { changed: false, retained: null };
  return { changed: true, retained: await inInstallationDirectory(dir, () => native(dir).uninstall(manifest)) };
}

export function lifecycle(command: 'setup' | 'start' | 'stop' | 'restart', target?: StackTarget, dir = stackProjectDirectory()) {
  const manifest = requireInstalled(dir);
  return inInstallationDirectory(dir, () => native(dir).lifecycle(manifest, command, target));
}

export function superviseInstalledAgent(version: string) {
  const dir = workingDir();
  validateStackProjectDirectory(dir);
  // An upgrade can supervise a verified staged release before committing its manifest.
  requireInstalled(dir);
  return native(dir).supervise(version);
}

export async function applyQueuedHosting() {
  const dir = workingDir();
  validateStackProjectDirectory(dir);
  const { hostingTarget, requireHostingInstallation } = await import('./hosting-command');
  if (requireHostingInstallation(dir).kind === 'dev') {
    const { oma, docker, lifecycle } = await hostingTarget(dir);
    const { runQueuedHostingApply, verifyHostingConnector } = await import('./hosting-settings-apply');
    return runQueuedHostingApply(dir, { lifecycle, verify: mode => verifyHostingConnector(oma, docker, mode) });
  }
  return native(dir).applyQueuedHosting(requireInstalled(dir));
}

export function logs(target: string, follow: boolean) {
  const dir = stackProjectDirectory();
  const manifest = requireInstalled(dir);
  return inInstallationDirectory(dir, () => native(dir).logs(manifest, target, follow));
}

export function setBrowser(enable: boolean) {
  const dir = stackProjectDirectory();
  const manifest = requireInstalled(dir);
  return inInstallationDirectory(dir, () => native(dir).setBrowser(manifest, enable));
}

export async function browserStatus() {
  const dir = stackProjectDirectory();
  const current = installed(dir);
  return current ? inInstallationDirectory(dir, () => native(dir).browserStatus()) : { enabled: false, running: false, healthy: false };
}

export function devStack(source: string, image: string) {
  const dir = workingDir();
  const manifest = installed(dir);
  if (!manifest) throw new Error('Prepare a native development installation: oma install --dev --bundle FILE.');
  return native(dir).dev(manifest, resolve(source), image);
}

export async function cleanDevStack() {
  const dir = workingDir();
  const manifest = installed(dir);
  if (!manifest) return false;
  await native(dir).lifecycle(manifest, 'dev-clean');
  return true;
}
