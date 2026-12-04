import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { validateStackProjectDirectory } from './installation-directory';
import { nativeCallerIdentity } from './native-agent';

export const localDevMarker = 'local-dev';
export const checkoutArtifactFile = 'checkout-runtime.json';
export const checkoutVersion = 'dev';
export const composeFileName = (checkout: boolean) => checkout ? 'compose.local-dev.yaml' : 'compose.native.yaml';
export const composeProject = (project: string, checkout: boolean) => project.replace('oma-', checkout ? 'oma-dev-' : 'oma-native-');
export const checkoutConsoleImage = ({ uid, gid }: { uid: number; gid: number }) => `oma-console:dev-${uid}-${gid}`;
export const checkoutAgentDirectory = (oma: string, release = checkoutVersion) => join(oma, 'agent-runtime', 'releases', release);
export type CheckoutArtifacts = { generation: string; camofox: string; release?: string };

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
export const isCheckout = (dir: string) => stat(join(dir, '.oma'))?.isDirectory() && Boolean(stat(join(dir, '.oma', localDevMarker)));
export const pinnedCamofox = (value: unknown): value is string => typeof value === 'string' && /^ghcr\.io\/jo-inc\/camofox-browser@sha256:[a-f0-9]{64}$/.test(value);

export function validateCheckout(dir: string, create = false) {
  const account = nativeCallerIdentity(), oma = join(dir, '.oma'), marker = join(oma, localDevMarker);
  validateStackProjectDirectory(dir, account.uid);
  if (create && !stat(oma)) mkdirSync(oma, { mode: 0o700 });
  if (['oma-native-stack.json', 'oma-native-stack.uninstalled.json', 'oma-stack.json'].some(name => stat(join(oma, name))) ||
      (!stat(marker) && stat(join(oma, 'native-install.json')))) {
    throw new Error('This directory has released OMA installation state; use a separate checkout for development.');
  }
  const installed = Boolean(stat(marker));
  if (installed && readCheckoutFile(marker, 2) !== '1\n') throw new Error('Unsafe local OMA dev marker.');
  if (!installed && !create) throw new Error('Run make dev-install first.');
  // An old foreground/background owner does not share the native control socket.
  // Do not modify its state, remove its locks, or activate a second owner.
  if (stat(join(oma, '.dev-session')) || stat(join(oma, 'supervisor.sock'))) {
    throw new Error('A legacy OMA dev supervisor already owns this checkout. Stop it with the previous CLI before switching runtimes.');
  }
  return { dir, oma, marker, account, installed };
}

function readCheckoutFile(path: string, maxBytes: number) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > maxBytes) {
      throw new Error(`Unsafe OMA dev file: ${path}`);
    }
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

export function checkoutArtifacts(oma: string): CheckoutArtifacts {
  const file = join(oma, checkoutArtifactFile);
  if (!stat(file)) throw new Error('Run make dev-install to prepare this checkout for the shared OMA runtime.');
  const { generation, camofox, release } = JSON.parse(readCheckoutFile(file, 4096));
  if (typeof generation !== 'string' || !/^[a-f0-9-]{36}$/.test(generation) || !pinnedCamofox(camofox) ||
      (release !== undefined && release !== `${checkoutVersion}-${generation}`)) {
    throw new Error('Invalid OMA checkout artifact descriptor. Run make dev-install.');
  }
  return { generation, camofox, release };
}

export function checkoutConsoleSource(dir: string, source = join(dir, 'oma-console')) {
  const path = join(dir, 'oma-console'), startup = join(path, 'scripts', 'compose-startup.cjs');
  const entry = stat(startup);
  if (!entry?.isFile() || entry.uid !== process.geteuid?.() || (entry.mode & 0o022) || realpathSync(startup) !== startup || realpathSync(source) !== path) {
    throw new Error('Select the caller-owned oma-console source directory in this checkout.');
  }
  return path;
}
