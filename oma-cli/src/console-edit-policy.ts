// Host-only UI permissions. Keep them out of the ingress config so changing access
// cannot invalidate a hosting transaction or the existing public verification.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJson } from './app-manager/core/fs';
import { withStackOperation } from './stack-operation';

const name = 'console-edit-policy.json';
const schema = z.strictObject({ 'settings.hosting': z.boolean().optional(), 'apps.domains': z.boolean().optional() });
export const consoleEditKey = schema.keyof();
export type ConsoleEditPolicy = z.infer<typeof schema>;

function assertDirectory(oma: string) {
  const info = lstatSync(oma, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.uid !== process.geteuid?.() || info.mode & 0o022) {
    throw new Error('Console editing permissions require an operator-owned .oma directory.');
  }
}

export function readConsoleEditPolicy(oma: string): ConsoleEditPolicy {
  assertDirectory(oma);
  let fd: number;
  try { fd = openSync(join(oma, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('Cannot open Console editing policy.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 1024) {
      throw new Error('Unsafe Console editing policy.');
    }
    const data = Buffer.alloc(info.size + 1);
    if (readSync(fd, data, 0, data.length, 0) !== info.size) throw new Error('Console editing policy changed during read.');
    try { return schema.parse(JSON.parse(data.subarray(0, info.size).toString('utf8'))); }
    catch { throw new Error('Invalid Console editing policy.'); }
  } finally { closeSync(fd); }
}

export async function setConsoleEditPolicy(oma: string, key: z.infer<typeof consoleEditKey>, value: boolean) {
  assertDirectory(oma);
  return withStackOperation(oma, async () => {
    const existing = readConsoleEditPolicy(oma);
    if (existing[key] !== value) await writeJson(join(oma, name), { ...existing, [key]: value }, 0o600);
    return { key, value };
  });
}
