import { chmodSync, chownSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { join, relative } from 'node:path';

export const relayDirectory = 'console-relay';
const socketName = 'backend.sock';
export const relayMount = '/run/oma-console-relay';

// The container has no credentials, host networking, or filesystem writes.
// This byte relay preserves HTTP upgrades without interpreting request headers.
export const relayEntrypoint = [
  'node', '-e', `const net = require('node:net'); net.createServer({allowHalfOpen:true}, client => {
    const backend = net.createConnection({path:'${relayMount}/${socketName}',allowHalfOpen:true});
    client.on('error', () => backend.destroy()); backend.on('error', () => client.destroy());
    client.on('close', () => backend.destroy()); backend.on('close', () => client.destroy());
    client.pipe(backend).pipe(client);
  }).listen(Number(process.env.PORT),'0.0.0.0');`,
];

export function prepareRelayDirectory(oma: string, gid: number) {
  const directory = join(oma, relayDirectory);
  const uid = process.geteuid!();
  if (!lstatSync(directory, { throwIfNoEntry: false })) {
    mkdirSync(directory, { mode: 0o700 });
    if (gid !== process.getegid!()) chownSync(directory, uid, gid);
    chmodSync(directory, 0o710);
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== uid || stat.gid !== gid || (stat.mode & 0o7777) !== 0o710) {
    throw new Error('Unsafe private OMA Console relay directory.');
  }
  return directory;
}

/** Called by the single stack supervisor; its installation socket/lock is already held. */
export async function startConsoleRelay(oma: string, port: number, uid: number, gid: number) {
  const directory = prepareRelayDirectory(oma, gid);
  const path = join(directory, socketName);
  const previous = lstatSync(path, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isSocket() || (previous.uid !== uid && previous.uid !== process.geteuid!()) || (previous.mode & 0o077)) {
      throw new Error('Unsafe OMA Console relay socket.');
    }
    rmSync(path);
  }
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, client => {
    const backend = createConnection({ host: '127.0.0.1', port, allowHalfOpen: true });
    sockets.add(client);
    sockets.add(backend);
    client.on('error', () => backend.destroy());
    backend.on('error', () => client.destroy());
    client.on('close', () => { sockets.delete(client); backend.destroy(); });
    backend.on('close', () => { sockets.delete(backend); client.destroy(); });
    client.pipe(backend).pipe(client);
  });
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    // Node unlinks a Unix socket it owns when the server closes.
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
  const mask = process.umask(0o177);
  try {
    // Unix sockaddr lengths are limited even when .oma itself sits deep in a checkout.
    const address = relative(process.cwd(), path);
    if (Buffer.byteLength(address) >= 104) throw new Error('OMA Console relay socket path is too long.');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => { server.off('error', reject); resolve(); });
    });
    try {
      chmodSync(path, 0o600);
      if (uid !== process.geteuid!() || gid !== process.getegid!()) chownSync(path, uid, gid);
    } catch (error) { await close(); throw error; }
  } finally { process.umask(mask); }
  return close;
}
