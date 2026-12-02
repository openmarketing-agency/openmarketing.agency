import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { incidentsResponse } from "../lib/server/incidents-http";

const id = "d71c8a3b-86fb-4fdc-a07e-63d17bc93b72";
const cursor = `1725673511000.${id}`;
const operator = async () => ({ id: "operator" });
const key = "a".repeat(64);
const incident = {
  id, source: "catalog", target: "test-app", app_id: "test-app", instance_id: "local", deployment_id: "dep-1",
  first_seen: 1725673521000, last_seen: 1725673523000, occurrences: 2, state: "open", delivery: "pending", task_id: null,
  evidence: { reason: "unhealthy", services: [{ service: "web.api", state: "running", health: "unhealthy", restarts: 3 }] },
};
const call = (path = "", detail?: string, who = operator as () => Promise<{id: string} | null>) =>
  incidentsResponse(new Request("http://console.test/api/incidents" + path), detail, who);

async function fixture(t: import("node:test").TestContext) {
  const calls: unknown[] = [];
  let reply = { status: 200, body: {} as unknown };
  const server = createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, auth: req.headers.authorization });
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply.body));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-incidents-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "incidents.key");
  await writeFile(file, key + "\n", { mode: 0o600 });
  for (const [name, value] of Object.entries({
    OMA_APP_MANAGER_URL: `http://127.0.0.1:${address.port}`, OMA_INCIDENTS_API_KEY_FILE: file,
    OMA_APP_MANAGER_API_KEY_FILE: join(dir, "different-audience.key"),
  })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return { calls, respond(status: number, body: unknown) { reply = { status, body }; } };
}

test("requires the installation account and validates exact parameters before contacting the host", async (t) => {
  const { calls } = await fixture(t);
  assert.equal((await call("", undefined, async () => null)).status, 401);
  for (const query of ["?installation=x", "?limit=51", "?limit=0", "?state=closed", "?state=open&state=recovered", "?cursor=bad", "?cursor=" + "a".repeat(513)]) {
    assert.equal((await call(query)).status, 422, query);
  }
  assert.equal((await call("/bad", "../bad")).status, 422);
  assert.equal((await call(`/${id}?state=open`, id)).status, 422);
  assert.deepEqual(calls, []);
});

test("serves projected pending incidents and an exact Maintenance card link using the narrow private credential", async (t) => {
  const host = await fixture(t);
  host.respond(200, { incidents: [{ ...incident, docker_logs: key, evidence: { ...incident.evidence, raw: key } }], next_cursor: cursor });
  const list = await call(`?limit=2&cursor=${cursor}&state=open`);
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await list.json(), { incidents: [{ ...incident, card: null }], next_cursor: cursor });
  host.respond(200, { incident: { ...incident, task_id: "t_123", delivery: "delivered", board: "default" } });
  const detail = await call(`/${id}`, id);
  assert.deepEqual(await detail.json(), { incident: { ...incident, task_id: "t_123", delivery: "delivered", card: { board: "maintenance", task_id: "t_123" } } });
  assert.deepEqual(host.calls, [
    { method: "GET", path: `/incidents?limit=2&cursor=${cursor}&state=open`, auth: "Bearer " + key },
    { method: "GET", path: `/incidents/${id}`, auth: "Bearer " + key },
  ]);
});

test("distinguishes empty, not found and unavailable without forwarding upstream errors", async (t) => {
  const host = await fixture(t);
  host.respond(200, { incidents: [], next_cursor: null });
  assert.deepEqual(await (await call()).json(), { incidents: [], next_cursor: null });
  host.respond(404, { error: key });
  assert.equal((await call(`/${id}`, id)).status, 404);
  const unavailable = await call();
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), new RegExp(key));
  host.respond(200, { incident: { ...incident, id: "881c0823-1fd0-4806-a132-89730f4d6de9" } });
  assert.equal((await call(`/${id}`, id)).status, 503);
  host.respond(200, { incidents: [], next_cursor: null, raw: "x".repeat(1024 * 1024 + 1) });
  assert.equal((await call()).status, 503);
  delete process.env.OMA_INCIDENTS_API_KEY_FILE;
  const before = host.calls.length;
  assert.equal((await call()).status, 503);
  assert.equal(host.calls.length, before);
});
