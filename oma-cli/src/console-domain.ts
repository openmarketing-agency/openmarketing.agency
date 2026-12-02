import { constants } from 'node:fs';
import { lstat, mkdir, open, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { write } from './app-manager/core/fs';
import { consoleOrigin } from './native-console-origin';

export async function saveConsoleOrigin(directory: string, value: string) {
  const url = consoleOrigin(value).origin;
  const oma = join(directory, '.oma');
  const owner = process.geteuid?.();
  const state = await lstat(oma).catch(error => {
    if (error.code === 'ENOENT') throw new Error('Prepare this installation with oma install or make dev-install first.');
    throw error;
  });
  if (!state.isDirectory() || state.uid !== owner || (state.mode & 0o022)) throw new Error('OMA state must be a real directory writable only by the installation owner.');
  const lock = join(oma, '.operation');
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('An OMA operation or local dev stack is active; stop it or retry when it completes.');
    throw error;
  }
  try {
    const file = join(oma, '.env');
    const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw new Error('Cannot open the OMA operator configuration as a regular file.');
    });
    let source = '';
    if (input) {
      try {
        const info = await input.stat();
        if (!info.isFile() || info.uid !== owner || info.nlink !== 1 || (info.mode & 0o022) || info.size > 64 * 1024) throw new Error('Unsafe OMA operator configuration file.');
        const data = Buffer.alloc(info.size + 1);
        const { bytesRead } = await input.read(data, 0, data.length, 0);
        if (bytesRead !== info.size) throw new Error('OMA operator configuration changed while it was read.');
        source = data.toString('utf8', 0, bytesRead);
      } finally { await input.close(); }
    }
    const next = `OMA_APP_URL=${url}`;
    let replaced = false;
    const lines = source.split(/\r?\n/).filter(line => {
      if (!line.startsWith('OMA_APP_URL=')) return true;
      if (replaced) return false;
      replaced = true;
      return true;
    }).map(line => line.startsWith('OMA_APP_URL=') ? next : line);
    if (!replaced) {
      if (lines.at(-1) === '') lines.pop();
      lines.push(next, '');
    } else if (lines.at(-1) !== '') lines.push('');
    const text = lines.join('\n');
    if (Buffer.byteLength(text) > 64 * 1024) throw new Error('OMA operator configuration exceeds the supported size.');
    await write(file, text, 0o600);
    return url;
  } finally { await rmdir(lock); }
}
