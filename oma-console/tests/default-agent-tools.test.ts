import assert from "node:assert/strict";
import test from "node:test";
import { WorkspaceRequestError } from "../lib/server/agent-workspace";
import { defaultAgentToolsResponse } from "../lib/server/default-agent-tools-http";

const origin = "http://localhost:3000";
const url = `${origin}/api/settings/default-tools`;
const post = (body: unknown, source = origin) => new Request(url, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: source, "Sec-Fetch-Site": "same-origin" },
  body: JSON.stringify(body),
});
const owner = async () => ({ id: "owner" });
const revision = "a".repeat(64);
const tools = {
  revision, available: true,
  apps: [{ id: "wordpress", name: "WordPress", connected: false, status: "running", deployments: [{ state: "running", url: "http://x" }] }],
  external: [{ id: "ext-0123456789ab", name: "Analytics", connected: false }],
};

test("default agent tools require an owner and a same-origin JSON change before touching Workspace", async () => {
  const unexpected = async () => assert.fail("must not contact Workspace");
  assert.equal((await defaultAgentToolsResponse(new Request(url), async () => null, unexpected)).status, 401);
  assert.equal((await defaultAgentToolsResponse(post({ revision, id: "wordpress", connect: true }, "https://other.example.test"),
    owner, unexpected)).status, 403);
  assert.equal((await defaultAgentToolsResponse(post({ revision, id: "Bad ID", connect: true }), owner, unexpected)).status, 422);
  assert.equal((await defaultAgentToolsResponse(post({ revision, id: "wordpress", connect: "yes" }), owner, unexpected)).status, 422);
});

test("default agent tools forward the exact change and return the refreshed list", async () => {
  const sent: unknown[] = [];
  const send = async (body?: unknown) => {
    sent.push(body);
    return body ? { id: "default", revision, tools: { ...tools, apps: [{ ...tools.apps[0], connected: true, status: "connected" }] } } : tools;
  };
  const listed = await defaultAgentToolsResponse(new Request(url), owner, send);
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).external, tools.external);
  const changed = await defaultAgentToolsResponse(post({ revision, id: "wordpress", connect: true }), owner, send);
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).apps[0].connected, true);
  assert.deepEqual(sent, [undefined, { revision, id: "wordpress", connect: true }]);
});

test("Workspace refusals keep their status and message", async () => {
  const refuse = async () => { throw new WorkspaceRequestError(409, "The default agent changed. Reload its tools and try again."); };
  const response = await defaultAgentToolsResponse(post({ revision, id: "wordpress", connect: false }), owner, refuse);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Reload its tools/);
});
