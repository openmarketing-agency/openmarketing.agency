import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installedNative, nativeStack, type StackStatus, type StackTarget } from './native-stack';

const workingDir = () => realpathSync(process.cwd());
export const installed = () => installedNative(join(workingDir(), '.oma'));
const native = () => {
  const dir = workingDir();
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 16);
  return nativeStack(dir, `oma-${id}`);
};
const requireInstalled = () => {
  const current = installed();
  if (!current) throw new Error('OMA is not installed. Run oma install.');
  return current;
};

export function applyStack(command: 'install' | 'upgrade', requested?: string, bundle?: string, dev = false) {
  return native().apply(command, { requested, bundle, dev });
}

export async function stackStatus(doctor = false): Promise<StackStatus> {
  const current = installed();
  return current ? native().status(current, doctor) : { version: null, ready: false, services: [] };
}

export function lifecycle(command: 'setup' | 'start' | 'stop' | 'restart', target?: StackTarget) {
  return native().lifecycle(requireInstalled(), command, target);
}

export function superviseInstalledAgent(version: string) {
  return native().supervise(version);
}

export function applyQueuedHosting() {
  return native().applyQueuedHosting(requireInstalled());
}

export function logs(target: string, follow: boolean) {
  return native().logs(requireInstalled(), target, follow);
}

export function setBrowser(enable: boolean) {
  return native().setBrowser(requireInstalled(), enable);
}

export async function browserStatus() {
  const current = installed();
  return current ? native().browserStatus() : { enabled: false, running: false, healthy: false };
}

export function devStack(source: string, image: string) {
  const manifest = installed();
  if (!manifest) throw new Error('Prepare a native development installation: oma install --dev --bundle FILE.');
  return native().dev(manifest, resolve(source), image);
}

export async function cleanDevStack() {
  const manifest = installed();
  if (!manifest) return false;
  await native().lifecycle(manifest, 'dev-clean');
  return true;
}
