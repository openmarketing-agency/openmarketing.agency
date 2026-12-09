// Host-owned switch for handing incidents to the Maintenance agent. When it is
// off, the supervisor still monitors and records incidents, but creates no
// Maintenance board task. Keep it out of config.yaml so toggling it cannot
// invalidate a hosting transaction. The supervisor reads it live.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJson } from './app-manager/core/fs';

const name = 'maintenance.json';
const schema = z.strictObject({ enabled: z.boolean() });

function assertDirectory(oma: string) {
  const info = lstatSync(oma, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.uid !== process.geteuid?.() || info.mode & 0o022) {
    throw new Error('The Maintenance setting requires an operator-owned .oma directory.');
  }
}

/** Disabled by default. */
export function readMaintenanceSetting(oma: string): { enabled: boolean } {
  assertDirectory(oma);
  let fd: number;
  try { fd = openSync(join(oma, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: false };
    throw new Error('Cannot open the Maintenance setting.');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 1024) {
      throw new Error('Unsafe Maintenance setting.');
    }
    const data = Buffer.alloc(info.size + 1);
    if (readSync(fd, data, 0, data.length, 0) !== info.size) throw new Error('The Maintenance setting changed during read.');
    try { return schema.parse(JSON.parse(data.subarray(0, info.size).toString('utf8'))); }
    catch { throw new Error('Invalid Maintenance setting.'); }
  } finally { closeSync(fd); }
}

/** For the supervisor's delivery loop: an unreadable setting means disabled. */
export function maintenanceEnabled(oma: string) {
  try { return readMaintenanceSetting(oma).enabled; } catch { return false; }
}

export async function setMaintenanceEnabled(oma: string, enabled: boolean) {
  if (readMaintenanceSetting(oma).enabled !== enabled || !lstatSync(join(oma, name), { throwIfNoEntry: false })) {
    await writeJson(join(oma, name), { enabled }, 0o600);
  }
  return { enabled };
}
