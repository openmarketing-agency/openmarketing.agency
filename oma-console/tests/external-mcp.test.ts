import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { externalMcpAdminHeaders, WorkspaceRequestError } from "../lib/server/agent-workspace";
import { externalMcpResponse } from "../lib/server/external-mcp-http";

const origin = "http://localhost:3000";
const url = `${origin}/api/external-mcps`;
const request = (body: unknown, source = origin) => new Request(url, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: source }, body: JSON.stringify(body),
});
const owner = async () => ({ id: "owner", email: "owner@example.test" });

test("External MCP proof is sent only to loopback or the OMA-enabled Docker host bridge", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oma-external-mcp-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const key of ["OMA_WORKSPACE_URL", "OMA_WORKSPACE_DOCKER_BRIDGE", "OMA_EXTERNAL_MCP_ADMIN_KEY_FILE"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const proof = "a".repeat(64);
  process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE = join(directory, "external-mcp-admin.key");
  writeFileSync(process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE, proof, { mode: 0o400 });

  delete process.env.OMA_WORKSPACE_DOCKER_BRIDGE;
  process.env.OMA_WORKSPACE_URL = "http://127.0.0.1:18643";
  assert.deepEqual(externalMcpAdminHeaders(), { "X-OMA-External-MCP-Admin": proof });

  const bridge = "http://host.docker.internal:18643";
  const denied = { status: 501 } satisfies Partial<WorkspaceRequestError>;
  process.env.OMA_WORKSPACE_URL = bridge;
  assert.throws(externalMcpAdminHeaders, denied);
  process.env.OMA_WORKSPACE_DOCKER_BRIDGE = "1";
  for (const url of ["https://host.docker.internal:18643", "http://omaworkspace.example.test:18643",
    "http://host.docker.internal.example.test:18643", "http://host.docker.internal:18643/another-path"]) {
    process.env.OMA_WORKSPACE_URL = url;
    assert.throws(externalMcpAdminHeaders, denied);
  }
  process.env.OMA_WORKSPACE_URL = bridge;
  assert.deepEqual(externalMcpAdminHeaders(), { "X-OMA-External-MCP-Admin": proof });
  delete process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE;
  assert.throws(externalMcpAdminHeaders, denied);
});

test("external MCP administration rejects missing owner and cross-origin mutations before touching Workspace", async () => {
  const unexpected = async () => { assert.fail("must not contact Workspace"); };
  assert.equal((await externalMcpResponse(new Request(url), async () => null, unexpected)).status, 401);
  assert.equal((await externalMcpResponse(request({ action: "revoke", id: "workspace_" + "a".repeat(32) }), async () => null, unexpected)).status, 401);
  assert.equal((await externalMcpResponse(request({ action: "register" }, "https://other.example.test"), owner, unexpected)).status, 403);
});

test("admin registration sends secrets only to Workspace, with a projected no-store reply", async () => {
  const secret = "fake-upstream-secret";
  const id = "workspace_" + "a".repeat(32);
  const body = { action: "register", name: "Fixture", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": secret } };
  const response = await externalMcpResponse(request({ ...body, name: "  Fixture  " }), owner, async (sent) => {
    assert.deepEqual(sent, body);
    return { available: true, endpoints: [{ id, status: "not-tested", name: body.name, url: body.url,
      has_headers: true, headers: body.headers }] };
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const data = await response.json();
  assert.equal(data.endpoints[0].has_headers, true);
  assert.equal(data.endpoints[0].name, "Fixture");
  assert.ok(!JSON.stringify(data).includes(secret));
});

test("registering an External MCP requires a nonblank name", async () => {
  for (const name of [undefined, "", "   "]) {
    const response = await externalMcpResponse(request({ action: "register", name, url: "https://mcp.example.test/mcp" }), owner,
      async () => assert.fail("must reject missing names before contacting Workspace"));
    assert.equal(response.status, 422);
  }
});
