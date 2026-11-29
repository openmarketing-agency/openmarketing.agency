import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { loadAgentWorkspace, workspaceRequest, workspaceStream } from '../lib/server/agent-workspace';

const token = 'a'.repeat(64);

test('workspace JSON, conflicts and streaming go over HTTP with the service bearer token', async (t) => {
  const requests: [string | undefined, string | undefined, string | undefined, string][] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push([req.method, req.url, req.headers.authorization, Buffer.concat(chunks).toString()]);
    if (req.url === '/workspace/documents/layout') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"type":"del');
      res.end('ta","text":"hello"}\n{"type":"done"}\n');
      return;
    }
    res.writeHead(req.method === 'PUT' ? 409 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.method === 'PUT' ? { message: 'Revision conflict' } : { revision: 'saved' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const previous = { url: process.env.OMA_WORKSPACE_URL, key: process.env.OMA_WORKSPACE_API_KEY };
  t.after(() => {
    if (previous.url === undefined) delete process.env.OMA_WORKSPACE_URL; else process.env.OMA_WORKSPACE_URL = previous.url;
    if (previous.key === undefined) delete process.env.OMA_WORKSPACE_API_KEY; else process.env.OMA_WORKSPACE_API_KEY = previous.key;
  });
  process.env.OMA_WORKSPACE_URL = `http://127.0.0.1:${address.port}`;
  process.env.OMA_WORKSPACE_API_KEY = token;
  assert.deepEqual(await workspaceRequest('/workspace'), { revision: 'saved' });
  await assert.rejects(workspaceRequest('/workspace/campaigns/demo/config', { revision: 'old' }), { status: 409, message: 'Revision conflict' });
  const events: unknown[] = [];
  await workspaceStream('/workspace/documents/layout', { input: 'draft' }, event => events.push(event));
  assert.deepEqual(events, [{ type: 'delta', text: 'hello' }, { type: 'done' }]);
  delete process.env.OMA_WORKSPACE_API_KEY;
  await assert.rejects(workspaceRequest('/workspace'), { status: 503 });
  assert.equal(requests.length, 3);
  assert(requests.every(([, , authorization]) => authorization === `Bearer ${token}`));
  assert.deepEqual(requests.map(([method]) => method), ['GET', 'PUT', 'POST']);
  assert.match((await loadAgentWorkspace()).error ?? '', /workspace/i);
});
