import { createConnection, createServer, type Socket } from 'node:net';
import { chmodSync, lstatSync } from 'node:fs';

export type DevState = 'starting' | 'ready' | 'stopping';
export const devSocket = './.oma/supervisor.sock';

export function queryDevSupervisor(command: 'status' | 'stop'): Promise<DevState | null> {
  const entry = lstatSync(devSocket, { throwIfNoEntry: false });
  if (!entry) return Promise.resolve(null);
  if (!entry.isSocket() || entry.uid !== process.geteuid?.() || (entry.mode & 0o777) !== 0o600) {
    throw new Error('Unsafe OMA dev supervisor socket.');
  }
  return new Promise((resolve, reject) => {
    const client = createConnection(devSocket);
    client.setTimeout(2_000, () => client.destroy(new Error('OMA dev supervisor did not respond.')));
    client.once('connect', () => client.write(`${command}\n`));
    client.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') resolve(null);
      else reject(error);
    });
    client.once('end', () => reject(new Error('Incomplete OMA dev supervisor reply.')));
    let result = '';
    client.on('data', chunk => {
      result += String(chunk);
      if (result.length > 4096) return client.destroy(new Error('Invalid OMA dev supervisor reply.'));
      if (result.endsWith('\n')) {
        client.destroy();
        const state = result.trim();
        if (state === 'starting' || state === 'ready' || state === 'stopping') resolve(state);
        else reject(new Error('Invalid OMA dev supervisor reply.'));
      }
    });
  });
}

export async function listenForDevControl(state: () => DevState, stop: () => void) {
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    let input = '';
    socket.on('data', chunk => {
      input += String(chunk);
      if (input.length > 32) return socket.destroy();
      if (input === 'stop\n') { socket.end('stopping\n'); stop(); }
      else if (input === 'status\n') socket.end(`${state()}\n`);
      else if (input.includes('\n')) socket.destroy();
    });
  });
  const mask = process.umask(0o177);
  try { await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(devSocket, () => { server.off('error', reject); resolve(); });
  }); } finally { process.umask(mask); }
  try { chmodSync(devSocket, 0o600); }
  catch (error) { server.close(); throw error; }
  return async () => {
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}
