/** Model-provider sign-in is relayed for the owner only, from the Console, with checked shapes both ways. */

import assert from "node:assert/strict";
import test from "node:test";
import { WorkspaceRequestError } from "../lib/server/agent-workspace";
import { modelCatalogResponse, providerAuthResponse } from "../lib/server/provider-auth-http";

const origin = "http://localhost:3000";
const request = (body: unknown, source = origin) => new Request(`${origin}/api/agent/provider-auth`, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: source }, body: JSON.stringify(body),
});
const owner = async () => ({ id: "owner" });
const unexpected = async () => assert.fail("must not contact the agent");
const sessionId = "s".repeat(24);

test("rejects strangers, other origins, and malformed requests before contacting the agent", async () => {
  assert.equal((await providerAuthResponse(request({ action: "start", provider: "openai-codex" }), async () => null, unexpected)).status, 401);
  assert.equal((await providerAuthResponse(request({ action: "start", provider: "openai-codex" }, "https://evil.example.test"),
    owner, unexpected)).status, 403);
  for (const body of [{ action: "start" }, { action: "start", provider: "../etc" }, { action: "poll", provider: "openai-codex" },
    { action: "start", provider: "openai-codex", token: "x" }, { action: "approve", provider: "openai-codex" }]) {
    assert.equal((await providerAuthResponse(request(body), owner, unexpected)).status, 422, JSON.stringify(body));
  }
});

test("relays a device sign-in and its status, and refuses unchecked agent replies", async () => {
  const started = { sessionId, userCode: "ABCD-1234", verificationUrl: "https://auth.example.test/device", expiresIn: 900, pollInterval: 5 };
  const sent: unknown[] = [];
  const start = await providerAuthResponse(request({ action: "start", provider: "openai-codex" }), owner,
    async (body) => { sent.push(body); return { ...started, access_token: "never-forwarded" }; });
  assert.equal(start.status, 200);
  assert.deepEqual(await start.json(), started);
  const poll = await providerAuthResponse(request({ action: "poll", provider: "openai-codex", sessionId }), owner,
    async (body) => { sent.push(body); return { status: "approved", message: "" }; });
  assert.deepEqual(await poll.json(), { status: "approved", message: "" });
  assert.deepEqual(sent, [{ action: "start", provider: "openai-codex" }, { action: "poll", provider: "openai-codex", sessionId }]);

  const insecure = await providerAuthResponse(request({ action: "start", provider: "openai-codex" }), owner,
    async () => ({ ...started, verificationUrl: "http://auth.example.test/device" }));
  assert.equal(insecure.status, 502);
  const refused = await providerAuthResponse(request({ action: "start", provider: "openai-api" }), owner, async () => {
    throw new WorkspaceRequestError(422, "Choose a provider that supports sign-in from Console.");
  });
  assert.equal(refused.status, 422);
  assert.match((await refused.json()).error, /supports sign-in/);
});

test("the model catalog is owner-only and reports an agent that can't list providers", async () => {
  assert.equal((await modelCatalogResponse(async () => null, unexpected)).status, 401);
  assert.equal((await modelCatalogResponse(owner, async () => undefined)).status, 503);
  const catalog = { providers: [] };
  assert.deepEqual(await (await modelCatalogResponse(owner, async () => catalog)).json(), catalog);
});

test("a catalog refresh asks the agent to rediscover models live", async () => {
  const asked: boolean[] = [];
  const load = async (refresh: boolean) => { asked.push(refresh); return { providers: [] }; };
  await modelCatalogResponse(owner, load);
  await modelCatalogResponse(owner, load, true);
  assert.deepEqual(asked, [false, true]);
});
