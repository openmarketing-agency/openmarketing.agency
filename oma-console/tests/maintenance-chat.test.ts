import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { maintenanceChatResponse } from "../lib/server/maintenance-chat";

const origin = "http://console.test";
const incidentId = "87fcb54d-f90d-49de-8e58-ccfa6f487571";
const send = { action: "send", turnId: "07b1bbfa-44ad-4921-b6da-e565df42c478", message: "Why is this unhealthy?" };
const key = "fixture-gateway-key";
const request = (body?: unknown, user: string | null = "operator", site = origin, query = "") =>
  maintenanceChatResponse(new Request(origin + "/api/incidents/chat" + query, body === undefined ? undefined : {
    method: "POST", headers: { origin: site }, body: JSON.stringify(body),
  }), async () => user ? { id: user } : null);

async function fixture(t: TestContext) {
  const calls: Array<{ url: string; body?: Record<string, unknown>; auth?: string; turn?: string }> = [];
  let status = 200;
  let models: unknown = { data: [{ id: "maintenance-model" }] };
  let session = "";
  const server = createServer(async (req, res) => {
    const url = req.url!;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push({ url, body, auth: req.headers.authorization, turn: req.headers["idempotency-key"] as string | undefined });
    let payload: unknown;
    switch (true) {
      case url === "/p/maintenance/v1/models": res.statusCode = status; payload = models; break;
      case url === "/p/maintenance/v1/runs":
        session = body.session_id;
        res.statusCode = status;
        payload = status === 409 ? { error: { message: key } } : { run_id: "run_fixture" };
        break;
      case url === "/p/maintenance/v1/runs/run_fixture":
        payload = { status: "completed", output: `Safe reply ${key}`, pending_controls: [{ kind: "approval", command: key }] }; break;
      case url === "/p/maintenance/v1/runs/run_fixture/stop": payload = { status: "stopping" }; break;
      case url === `/p/maintenance/api/sessions/${session}/oma-activity`: payload = { run_id: "run_fixture" }; break;
      case url.startsWith(`/p/maintenance/api/sessions/${session}/messages?`):
        payload = { data: [{ id: 1, role: "user", content: "Hello" }, { id: 2, role: "tool", content: "raw logs" },
          { id: 3, role: "assistant", content: `Safe reply ${key}` }] }; break;
      default: res.statusCode = 404; payload = { error: "not found" };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(payload));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  for (const [name, value] of Object.entries({ OMA_AGENT_URL: `http://127.0.0.1:${address.port}/p/campaign/v1`, OMA_AGENT_API_KEY: key,
    OMA_DATA_DIR: "/fixture/first-installation", OMA_SECRET_KEY: "fixture-signing-key-with-minimum-length" })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return { calls, status(code: number, body?: unknown) { status = code; if (body !== undefined) models = body; } };
}

test("guards every operation and refuses caller-selected scope, raw context and approval controls", async (t) => {
  const { calls } = await fixture(t);
  assert.equal((await request(undefined, null)).status, 401);
  for (const action of [send, { action: "run", handle: "run_x" }, { action: "stop", handle: "run_x" }]) {
    assert.equal((await request(action, null)).status, 401);
  }
  assert.equal((await request(send, "operator", "https://wrong.test")).status, 403);
  for (const body of [{ ...send, profile: "default" }, { ...send, sessionId: incidentId }, { ...send, incident: {} }, { ...send, incidentId: "../bad" }, { action: "approval" }]) {
    assert.equal((await request(body)).status, 422);
  }
  assert.equal((await request(undefined, "operator", origin, "?profile=default")).status, 422);
  assert.deepEqual(calls, []);
});

test("named Maintenance sends, history, polling and stopping stay in the operator, installation and thread namespace", async (t) => {
  const { calls } = await fixture(t);
  const accepted = await request(send);
  assert.equal(accepted.status, 200);
  const { handle } = await accepted.json();
  assert.match(String(calls[0].body?.session_id), /^oma_[a-f0-9]{32}_[a-f0-9-]{36}$/);
  assert.equal(calls[0].url, "/p/maintenance/v1/runs");
  assert.equal(calls[0].auth, "Bearer " + key);
  assert.deepEqual(Object.keys(calls[0].body ?? {}).sort(), ["input", "session_id"]);
  assert.notEqual(calls[0].turn, send.turnId);
  const run = { action: "run", handle };
  assert.equal((await request(run, "different-account")).status, 404);
  assert.equal((await request({ ...run, incidentId })).status, 404);
  process.env.OMA_DATA_DIR = "/fixture/another-installation";
  assert.equal((await request({ action: "stop", handle })).status, 404);
  process.env.OMA_DATA_DIR = "/fixture/first-installation";
  assert.equal(calls.length, 1);
  const history = await (await request()).json();
  assert.equal(history.connection, "idle");
  assert.equal(history.handle, handle);
  assert.deepEqual(history.messages.map(({ text }: { text: string }) => text), ["Hello", "Safe reply [redacted]"]);
  assert.deepEqual(await (await request(run)).json(), { status: "completed", answer: "Safe reply [redacted]" });
  assert.equal((await request({ action: "stop", handle })).status, 204);
  assert(calls.every(({ url }) => url.startsWith("/p/maintenance/")));
});

test("preserves a conflict as Maintenance busy and distinguishes absent profile, missing model and disconnection", async (t) => {
  const gateway = await fixture(t);
  gateway.status(409);
  const busy = await request(send);
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { detail: "Maintenance is busy. Your draft is still in the composer." });
  for (const [status, body, state] of [[404, {}, "missing-profile"], [200, { data: [{ id: "hermes-agent" }] }, "missing-model"], [503, {}, "disconnected"]] as const) {
    gateway.status(status, body);
    assert.equal((await (await request()).json()).connection, state);
  }
  assert(gateway.calls.every(({ url }) => url.startsWith("/p/maintenance/")));
});
