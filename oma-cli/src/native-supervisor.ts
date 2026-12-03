import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { nativeAgentServices, type NativeAgentService } from './native-agent';
import { installedBaseEnv } from './native-docker';

const workerStates = ['inactive', 'activating', 'active', 'failed'] as const;
export type AgentWorkerState = typeof workerStates[number];
export type AgentSupervisorStatus = {
  version: string;
  phase: 'starting' | 'ready' | 'stopping';
  services: Record<NativeAgentService, AgentWorkerState>;
  credentialsChanged: boolean;
};
export const agentSocket = './.oma/agent.sock';
const socketEntry = (path: string) => {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isSocket() || entry.uid !== process.geteuid?.() || (entry.mode & 0o777) !== 0o600)) {
    throw new Error('Unsafe OMA agent supervisor socket.');
  }
  return entry;
};

export async function queryAgentSupervisor(path: string, command: 'status' | 'stop' | 'watch-on' | 'watch-off'): Promise<AgentSupervisorStatus | null> {
  if (!socketEntry(path)) return null;
  return new Promise((resolve, reject) => {
    const client = createConnection(path);
    client.setEncoding('utf8');
    client.setTimeout(command.startsWith('watch-') ? 8_000 : 2_000, () => client.destroy(new Error('OMA agent supervisor did not respond.')));
    client.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(null);
      else reject(error);
    });
    client.once('connect', () => client.write(`${command}\n`));
    let data = '';
    client.on('data', chunk => {
      data += chunk;
      if (data.length > 2048) client.destroy(new Error('Invalid OMA agent supervisor reply.'));
    });
    client.once('end', () => {
      try {
        const reply = JSON.parse(data) as AgentSupervisorStatus & { error?: unknown };
        if (command.startsWith('watch-') && reply.error === 'watch') {
          reject(new Error('The OMA supervisor could not change Console Watch. Check oma logs agent.'));
          return;
        }
        if (!/^(?:\d+\.\d+\.\d+|dev)$/.test(reply.version) || !['starting', 'ready', 'stopping'].includes(reply.phase) ||
          typeof reply.credentialsChanged !== 'boolean' ||
          !nativeAgentServices.every(service => workerStates.includes(reply.services[service]))) throw new Error();
        resolve(reply);
      } catch { reject(new Error('Invalid OMA agent supervisor reply.')); }
    });
  });
}

export async function serveAgentSupervisor(path: string, status: () => AgentSupervisorStatus, stop: () => void,
  watch?: (enabled: boolean) => Promise<void>) {
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    socket.setEncoding('utf8');
    socket.setTimeout(2_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    let input = '';
    socket.on('data', chunk => {
      input += chunk;
      if (input === 'status\n') socket.end(JSON.stringify(status()));
      else if (input === 'stop\n') socket.end(JSON.stringify(status()), stop);
      else if (input === 'watch-on\n' || input === 'watch-off\n') {
        socket.removeAllListeners('data');
        socket.setTimeout(8_000);
        const failed = () => socket.end(JSON.stringify({ error: 'watch' }));
        if (!watch) failed();
        else void watch(input === 'watch-on\n').then(() => socket.end(JSON.stringify(status())), failed);
      } else if (input.length > 10 || input.includes('\n')) socket.destroy();
    });
  });
  const mask = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.off('error', reject); resolve(); });
    });
  } finally { process.umask(mask); }
  return async () => {
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}

// Calls are serialized by the installed stack's operation lock. Only remove a
// stale socket when the private endpoint is no longer listening.
async function removeStaleSocket() {
  if (socketEntry(agentSocket) && !(await queryAgentSupervisor(agentSocket, 'status')) && socketEntry(agentSocket)) {
    unlinkSync(agentSocket);
  }
}

export async function stopAgentSupervisor(version: string) {
  const before = await queryAgentSupervisor(agentSocket, 'status');
  if (before) {
    if (before.version !== version) throw new Error(`OMA agent supervisor owns release ${before.version}, not ${version}.`);
    await queryAgentSupervisor(agentSocket, 'stop');
    const deadline = performance.now() + 120_000;
    while (await queryAgentSupervisor(agentSocket, 'status')) {
      if (performance.now() >= deadline) throw new Error('OMA agent supervisor did not stop. Check its logs.');
      await Bun.sleep(100);
    }
  }
  await removeStaleSocket();
}

export async function startAgentSupervisor(version: string, cwd: string, logPath: string, operation: string) {
  const entry = process.argv[1];
  const args = [...(entry.startsWith('/$bunfs/') ? [] : [entry]), '_agent-supervisor', version, operation];
  await removeStaleSocket();
  const fd = openSync(logPath, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  let child;
  try {
    const log = fstatSync(fd);
    if (!log.isFile() || log.uid !== process.geteuid?.() || log.nlink !== 1 || (log.mode & 0o777) !== 0o600) {
      throw new Error('Unsafe OMA agent supervisor log.');
    }
    child = spawn(process.execPath, args, { cwd, detached: true, stdio: ['ignore', fd, fd],
      env: installedBaseEnv });
  } finally { closeSync(fd); }
  let failure: Error | undefined;
  child.once('error', error => { failure = error; });
  try {
    const deadline = performance.now() + 300_000;
    while (performance.now() < deadline && !failure && child.exitCode === null && child.signalCode === null) {
      const state = await queryAgentSupervisor(agentSocket, 'status');
      if (state && state.version !== version) throw new Error(`Another OMA agent release is running: ${state.version}.`);
      if (state?.phase === 'ready') { child.unref(); return state.credentialsChanged; }
      if (state?.phase === 'stopping') break;
      await Bun.sleep(100);
    }
    throw new Error(`OMA agent supervisor did not become ready. Check ${logPath}.`, { cause: failure });
  } catch (error) {
    if (!failure && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
      child.kill('SIGTERM');
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([exited, new Promise<void>(resolve => { timer = setTimeout(resolve, 25_000); })]); }
      finally { clearTimeout(timer); }
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    }
    throw error;
  }
}
