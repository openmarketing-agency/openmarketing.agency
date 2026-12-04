import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installedNative, nativeStack, type StackStatus, type StackTarget } from './native-stack';
import { inInstallationDirectory, stackProjectDirectory, validateStackProjectDirectory } from './installation-directory';
import { checkoutVersion, isCheckout, validateCheckout } from './checkout-runtime';
import type { StartupScope } from './native-supervisor';

const workingDir = () => realpathSync(process.cwd());
export const installed = (dir = stackProjectDirectory()) => installedNative(join(dir, '.oma'));
const native = (dir: string, checkout = false) => {
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  return nativeStack(dir, `oma-${id}`, checkout);
};
const runtime = (dir: string) => native(dir, isCheckout(dir));
const requireArtifacts = (stack: ReturnType<typeof runtime>) => {
  const current = stack.currentArtifacts();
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
  const stack = runtime(dir), current = stack.currentArtifacts();
  return current ? inInstallationDirectory(dir, () => stack.status(current, doctor)) : { version: null, ready: false, services: [] };
}

export async function uninstallStack() {
  const dir = stackProjectDirectory();
  const manifest = installed(dir);
  if (!manifest) return { changed: false, retained: null };
  return { changed: true, retained: await inInstallationDirectory(dir, () => native(dir).uninstall(manifest)) };
}

export function lifecycle(command: 'setup' | 'reconfigure' | 'start' | 'stop' | 'restart', target?: StackTarget, dir = stackProjectDirectory()) {
  const stack = runtime(dir), artifacts = requireArtifacts(stack);
  return inInstallationDirectory(dir, () => stack.lifecycle(artifacts, command, target));
}

export function reconfigureDev() {
  const dir = workingDir();
  validateCheckout(dir);
  return lifecycle('reconfigure', undefined, dir);
}

export function startForeground(signal: AbortSignal, dir = stackProjectDirectory()) {
  const stack = runtime(dir), artifacts = requireArtifacts(stack);
  return inInstallationDirectory(dir, () => stack.foreground(artifacts, signal));
}

export type HostingLifecycle = (verb: 'stop' | 'setup' | 'start') => Promise<void>;
export function withHostingLifecycle<T>(dir: string, work: (run: HostingLifecycle) => Promise<T>) {
  const stack = runtime(dir);
  return inInstallationDirectory(dir, () => stack.withHostingLifecycle(requireArtifacts(stack), work));
}

export function superviseInstalledAgent(version: string, operation: string, scope: StartupScope, lockCount = 0) {
  const dir = workingDir();
  validateStackProjectDirectory(dir);
  // An upgrade can supervise a verified staged release before committing its manifest.
  const stack = runtime(dir), artifacts = requireArtifacts(stack);
  if ((version === checkoutVersion) !== (artifacts.version === checkoutVersion)) throw new Error('OMA runtime and supervisor release do not match.');
  return stack.supervise(version, operation, scope, lockCount);
}

export async function applyQueuedHosting() {
  const dir = workingDir();
  validateStackProjectDirectory(dir);
  const stack = runtime(dir);
  return stack.applyQueuedHosting(requireArtifacts(stack));
}

export function logs(target: string, follow: boolean) {
  const dir = stackProjectDirectory();
  const stack = runtime(dir), artifacts = requireArtifacts(stack);
  return inInstallationDirectory(dir, () => stack.logs(artifacts, target, follow));
}

export function setBrowser(enable: boolean) {
  const dir = stackProjectDirectory();
  const stack = runtime(dir), artifacts = requireArtifacts(stack);
  return inInstallationDirectory(dir, () => stack.setBrowser(artifacts, enable));
}

export async function browserStatus() {
  const dir = stackProjectDirectory();
  const stack = runtime(dir), current = stack.currentArtifacts();
  return current ? inInstallationDirectory(dir, () => stack.browserStatus()) : { enabled: false, running: false, healthy: false };
}

export const hasRuntime = (dir: string) => Boolean(runtime(dir).currentArtifacts());

export function devStack(source: string, image: string, signal: AbortSignal) {
  const dir = workingDir();
  const manifest = installed(dir);
  if (!manifest) throw new Error('Prepare a native development installation: oma install --dev --bundle FILE.');
  return native(dir).dev(manifest, resolve(source), image, signal);
}

export async function cleanDevStack() {
  const dir = workingDir();
  const stack = runtime(dir), manifest = stack.currentArtifacts();
  if (!manifest) return false;
  await stack.lifecycle(manifest, 'dev-clean');
  return true;
}
