import { createConnection, createServer, type Socket } from 'node:net';
import { chmodSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export type DevState = 'starting' | 'ready' | 'stopping' | 'paused';
export const devSocket = './.oma/supervisor.sock';
const stateTimeout = 2_000;
const lifecycleTimeout = 360_000;

export function devSocketEntry(directory: string) {
  const entry = lstatSync(join(directory, devSocket), { throwIfNoEntry: false });
  if (entry && (!entry.isSocket() || entry.uid !== process.geteuid?.() || (entry.mode & 0o7777) !== 0o600)) {
    throw new Error('Unsafe OMA dev supervisor socket.');
  }
  return entry;
}

function requestDevSupervisor(directory: string, command: string, timeout = stateTimeout): Promise<string | null> {
  if (!devSocketEntry(directory)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    // Resolve only the socket connect in the checkout so deep paths fit sockaddr_un.
    // No promise or event handler runs while the process cwd is temporarily changed.
    const cwd = realpathSync(process.cwd());
    let client: Socket;
    if (directory === cwd) client = createConnection(devSocket);
    else if (Buffer.byteLength(join(directory, devSocket)) < 100) client = createConnection(join(directory, devSocket));
    else {
      process.chdir(directory);
      try { client = createConnection(devSocket); }
      finally { process.chdir(cwd); }
    }
    client.setTimeout(timeout, () => client.destroy(new Error('OMA dev supervisor did not respond.')));
    client.once('connect', () => client.write(`${command}\n`));
    client.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') resolve(null);
      else reject(error);
    });
    client.once('end', () => reject(new Error('Incomplete OMA dev supervisor reply.')));
    let result = '';
    client.on('data', chunk => {
      result += String(chunk);
      if (result.length > 8192) return client.destroy(new Error('Invalid OMA dev supervisor reply.'));
      if (result.endsWith('\n')) {
        client.destroy();
        resolve(result.slice(0, -1));
      }
    });
  });
}

export async function queryDevSupervisor(command: 'status' | 'stop', directory = realpathSync(process.cwd())): Promise<DevState | null> {
  const state = await requestDevSupervisor(directory, command);
  if (state === null || state === 'starting' || state === 'ready' || state === 'stopping' || state === 'paused') return state;
  throw new Error('Invalid OMA dev supervisor reply.');
}

export type DevLifecycleVerb = 'stop' | 'setup' | 'start';

export async function requestDevHostingLifecycle(directory: string, verb: DevLifecycleVerb, transaction: string) {
  const reply = await requestDevSupervisor(directory, `hosting-${verb} ${transaction}`, lifecycleTimeout);
  if (reply === 'ok') return;
  if (reply === null) throw new Error('No running dev supervisor; start local development first.');
  throw new Error('The dev Hosting operation failed. Check the dev supervisor logs.');
}

export async function requestDevDocker(directory: string) {
  const reply = await requestDevSupervisor(directory, 'hosting-docker');
  if (reply === null || reply === 'unavailable') throw new Error('No active local dev Docker pin; start local development first.');
  try { return JSON.parse(reply) as unknown; }
  catch { throw new Error('Invalid OMA dev Docker pin.'); }
}

type HostingControl = { docker: () => string; lifecycle: (verb: DevLifecycleVerb, transaction: string) => Promise<void> };

export async function listenForDevControl(state: () => DevState, stop: () => void, directory: string, hosting: HostingControl) {
  const path = directory === realpathSync(process.cwd()) ? devSocket : join(directory, devSocket);
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.setTimeout(stateTimeout, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    let input = '';
    const read = (chunk: Buffer) => {
      input += String(chunk);
      if (input.length > 128) return socket.destroy();
      if (!input.includes('\n')) return;
      socket.off('data', read);
      if (input === 'stop\n') { socket.end('stopping\n'); stop(); }
      else if (input === 'status\n') socket.end(`${state()}\n`);
      else if (input === 'hosting-docker\n') socket.end(`${hosting.docker()}\n`);
      else {
        const request = /^hosting-(stop|setup|start) ([0-9]+:[0-9]+)\n$/.exec(input);
        if (!request) return socket.destroy();
        socket.setTimeout(0); // The stack's lifecycle bounds its own commands and waits.
        void hosting.lifecycle(request[1] as DevLifecycleVerb, request[2]).then(
          () => socket.end('ok\n'), () => socket.end('failed\n'),
        );
      }
    };
    socket.on('data', read);
  });
  const mask = process.umask(0o177);
  try { await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => { server.off('error', reject); resolve(); });
  }); } finally { process.umask(mask); }
  try { chmodSync(path, 0o600); }
  catch (error) { server.close(); throw error; }
  return async () => {
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}
