import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { maintenanceResponse, readMaintenance } from "../lib/server/apps-http";
import { maintenanceChatResponse } from "../lib/server/maintenance-chat";

const origin = "http://console.test";
const key = "d".repeat(64);

async function bridge(t: TestContext, initial = false) {
  let enabled = initial;
  const calls: Array<{ method?: string; body?: unknown; auth?: string }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push({ method: req.method, body, auth: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    if (req.url !== "/maintenance") { res.statusCode = 404; res.end("{}"); return; }
    if (req.method === "POST") enabled = body.enabled;
    res.end(JSON.stringify({ enabled }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-maintenance-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "key");
  await writeFile(file, `${key}\n`, { mode: 0o600 });
  for (const [name, value] of Object.entries({ OMA_APP_MANAGER_URL: `http://127.0.0.1:${address.port}`, OMA_APP_MANAGER_API_KEY_FILE: file })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return calls;
}

const call = (body?: unknown, { user = "operator" as string | null, site = origin } = {}) =>
  maintenanceResponse(new Request(origin + "/api/incidents/maintenance", body === undefined ? undefined : {
    method: "POST", headers: { origin: site, "content-type": "application/json" }, body: JSON.stringify(body),
  }), async () => user ? { id: user } : null);

test("Maintenance is read and switched through the private operator bridge", async (t) => {
  const calls = await bridge(t);
  assert.deepEqual(await (await call()).json(), { enabled: false });
  assert.deepEqual(await (await call({ enabled: true })).json(), { enabled: true });
  assert.deepEqual(await readMaintenance(), { enabled: true });
  assert.deepEqual(calls.map(({ method, body, auth }) => ({ method, body, auth: auth === `Bearer ${key}` })), [
    { method: "GET", body: undefined, auth: true },
    { method: "POST", body: { enabled: true }, auth: true },
    { method: "GET", body: undefined, auth: true },
  ]);
});

test("Maintenance changes require a session, a same-origin write and a boolean-only body", async (t) => {
  const calls = await bridge(t);
  assert.equal((await call(undefined, { user: null })).status, 401);
  assert.equal((await call({ enabled: true }, { site: "https://other.example.test" })).status, 403);
  assert.equal((await call({ enabled: "yes" })).status, 422);
  assert.equal((await call({ enabled: true, extra: 1 })).status, 422);
  assert.equal(calls.length, 0);
});

test("the Maintenance chat refuses new messages while the host reports Maintenance disabled", async (t) => {
  await bridge(t, false);
  const response = await maintenanceChatResponse(new Request(origin + "/api/incidents/chat", {
    method: "POST", headers: { origin }, body: JSON.stringify({ action: "send", turnId: "07b1bbfa-44ad-4921-b6da-e565df42c478", message: "Hi" }),
  }), async () => ({ id: "operator" }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).detail ?? "", /Maintenance is disabled/);
});
