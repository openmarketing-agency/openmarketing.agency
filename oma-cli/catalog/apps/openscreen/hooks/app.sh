#!/bin/sh
# Setup and verify: the bridge is up, `openscreen mcp` is connected, and the generated key
# lists OpenScreen's tools plus `capture` over MCP. Nothing is recorded or rendered.
set -eu
node --input-type=module - <<'JS'
const key = process.env.OPENSCREEN_API_KEY;
if (!key || key.length < 32) throw new Error('OPENSCREEN_API_KEY is missing');
const health = await fetch('http://127.0.0.1:8931/health', { signal: AbortSignal.timeout(10000) });
if (!health.ok) throw new Error(`OpenScreen bridge is not healthy (${health.status})`);
const call = (id, method, params = {}) => fetch('http://127.0.0.1:8931/mcp', {
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  signal: AbortSignal.timeout(30000),
}).then(async (r) => { if (!r.ok) throw new Error(`MCP ${method} failed (${r.status})`); return r.json(); });
await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'oma-hook', version: '1' } });
const { result } = await call(2, 'tools/list');
const names = (result?.tools ?? []).map((t) => t.name);
for (const tool of ['capture', 'createProject', 'setPointerTrack', 'exportVideo', 'getFrames'])
  if (!names.includes(tool)) throw new Error(`OpenScreen MCP is missing ${tool}`);
const unauthorized = await fetch('http://127.0.0.1:8931/mcp', { method: 'POST', body: '{}' });
if (unauthorized.status !== 401) throw new Error('OpenScreen MCP accepted a request without its key');
console.log(`OpenScreen ready: ${names.length} tools.`);
JS
