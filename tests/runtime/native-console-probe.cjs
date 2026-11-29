// Runs inside the disposable console, using the same port/key-file inputs as Next.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const env = process.env;

async function main() {
  assert.notEqual(process.getuid(), 0);
  assert(!fs.existsSync('/opt/data') && !fs.existsSync('/var/run/docker.sock'));
  const gatewayKey = fs.readFileSync(env.OMA_AGENT_API_KEY_FILE, 'utf8').trim();
  const workspaceKey = fs.readFileSync(env.OMA_WORKSPACE_API_KEY_FILE, 'utf8').trim();
  assert(gatewayKey && workspaceKey && gatewayKey !== workspaceKey, 'Service keys must be distinct');
  for (const path of [env.OMA_AGENT_API_KEY_FILE, env.OMA_WORKSPACE_API_KEY_FILE]) {
    assert.throws(() => fs.closeSync(fs.openSync(path, fs.constants.O_WRONLY)), error => ['EACCES', 'EROFS', 'EPERM'].includes(error.code));
  }
  const bearer = key => ({ Authorization: 'Bearer ' + key });
  async function request(base, path, { key, method = 'GET', body, status = 200 } = {}) {
    const headers = { ...(key ? bearer(key) : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, status, `${method} ${path}`);
    return response.json();
  }
  const workspace = (path, options = {}) => request(env.OMA_WORKSPACE_URL, path, { key: workspaceKey, ...options });
  const models = await request(env.OMA_AGENT_URL, '/v1/models', { key: gatewayKey });
  assert(Array.isArray(models.data));
  await request(env.OMA_AGENT_URL, '/v1/models', { status: 401 });
  await workspace('/health', { key: gatewayKey, status: 401 });
  await workspace('/health', { key: null, status: 401 });
  const state = await workspace('/workspace');
  assert(state.standaloneModels, 'The native bootstrap must seed standalone profiles');
  const edit = state.brands.find(brand => brand.id === 'qa-native');
  if (edit) {
    const body = { revision: edit.revision, name: 'Native smoke test', description: 'Edited over HTTP', knowledge_base: 'Synthetic QA only' };
    await workspace('/workspace/brands/qa-native', { method: 'PUT', body });
    if (edit.name !== body.name) await workspace('/workspace/brands/qa-native', { method: 'PUT', body, status: 409 });
    assert.equal((await workspace('/workspace')).brands.find(brand => brand.id === 'qa-native').description, body.description);
  }
  const sync = await workspace('/workspace/agents/default/sync', { method: 'POST', body: {} });
  assert.equal(sync.id, 'default');
  assert.match(sync.revision, /^[0-9a-f]{64}$/);
  console.log('Console reaches both authenticated native services and syncs state');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
