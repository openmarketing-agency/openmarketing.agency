/** The chat's file routes: who may attach, the chat's limits, and what reaches the agent, in one request or in parts. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const require = createRequire(import.meta.url);
const id = "0123456789abcdef";
const part = 8 * 1024 * 1024;
const unreachable = "Couldn’t reach the agent workspace. Check that oma-agent is running.";

function stub(t: TestContext, file: string, exports: object) {
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

type AgentRequest = { method?: string; url?: string; type?: string; length?: string; body: Buffer };

/** A stand-in agent on a socket: it notes each request and answers with `reply`. Returns the requests, and a way to stop it. */
async function fakeAgent(t: TestContext, reply: (request: AgentRequest) => { status?: number; body: object }) {
  const directory = await mkdtemp(join(tmpdir(), "oma-chat-uploads-"));
  const socketPath = join(directory, "workspace.sock");
  const requests: AgentRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const seen = { method: request.method, url: request.url, type: request.headers["content-type"],
      length: request.headers["content-length"], body: Buffer.concat(chunks) };
    requests.push(seen);
    const { status = 200, body } = reply(seen);
    response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
  const previous = { socket: process.env.OMA_WORKSPACE_SOCKET, url: process.env.OMA_WORKSPACE_URL };
  process.env.OMA_WORKSPACE_SOCKET = socketPath;
  delete process.env.OMA_WORKSPACE_URL;
  const stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
  t.after(async () => {
    for (const [name, value] of [["OMA_WORKSPACE_SOCKET", previous.socket], ["OMA_WORKSPACE_URL", previous.url]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (server.listening) await stop();
    await rm(directory, { recursive: true, force: true });
  });
  return { requests, stop };
}

/** The chat's file routes, loaded afresh for `session`: who is signed in, and whether oma-agent is set up. */
function routes(t: TestContext, session: { user: { id: string } | null; setUp: boolean }) {
  stub(t, require.resolve("server-only"), {});
  stub(t, require.resolve("../lib/dal"), { getSessionUser: async () => session.user });
  stub(t, require.resolve("../lib/server/agent-setup"), { needsAgentSetup: () => !session.setUp });
  const modules = ["../lib/server/uploads", "../app/api/chat/files/route", "../app/api/chat/files/uploads/route",
    "../app/api/chat/files/uploads/[id]/route"].map((path) => require.resolve(path));
  for (const file of modules) delete require.cache[file];
  t.after(() => { for (const file of modules) delete require.cache[file]; });
  const single = require(modules[1]) as typeof import("../app/api/chat/files/route");
  const start = require(modules[2]) as typeof import("../app/api/chat/files/uploads/route");
  const parts = require(modules[3]) as typeof import("../app/api/chat/files/uploads/[id]/route");
  return {
    attach: (file: File) => {
      const body = new FormData();
      body.set("file", file);
      return single.POST(new Request("https://console.test/api/chat/files", { method: "POST", body }));
    },
    start: (body: unknown) => start.POST(new Request("https://console.test/api/chat/files/uploads", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
    })),
    part: (upload: string, offset: string | null, bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) => parts.PUT(
      new Request(`https://console.test/api/chat/files/uploads/${encodeURIComponent(upload)}${offset === null ? "" : `?offset=${offset}`}`, {
        method: "PUT", headers: { "Content-Type": "application/octet-stream", ...headers }, body: bytes,
      }), { params: Promise.resolve({ id: upload }) }),
  };
}

/** A route's answer: its status and JSON, which must never be cached. */
async function answer(response: Response | Promise<Response>) {
  const result = await response;
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  return { status: result.status, body: await result.json() as unknown };
}

test("only someone signed in, with oma-agent set up, can attach a file", async (t) => {
  const { requests } = await fakeAgent(t, () => ({ body: {} }));
  const session = { user: null as { id: string } | null, setUp: true };
  const { attach, start, part: send } = routes(t, session);
  const all = () => [attach(new File(["hi"], "notes.txt")), start({ name: "launch.mp4", type: "video/mp4", size: 2 * part }),
    send(id, "0", new Uint8Array(5))];
  for (const reply of all()) assert.deepEqual(await answer(reply), { status: 401, body: { error: "Sign in to attach files." } });
  session.user = { id: "owner" };
  session.setUp = false;
  for (const reply of all()) {
    assert.deepEqual(await answer(reply), { status: 409, body: { error: "Connect oma-agent before attaching files." } });
  }
  assert.deepEqual(requests, []);
});

test("a file up to 8 MB still goes to the agent in one request", async (t) => {
  const { requests } = await fakeAgent(t, () => ({ body: { id, path: `/home/oma/uploads/chat/${id}/notes.txt`, name: "notes.txt", size: 2, type: "text/plain" } }));
  const { attach } = routes(t, { user: { id: "owner" }, setUp: true });
  assert.deepEqual(await answer(attach(new File(["hi"], "notes.txt", { type: "text/plain" }))), { status: 200,
    body: { id, path: `/home/oma/uploads/chat/${id}/notes.txt`, name: "notes.txt", size: 2, type: "text/plain" } });
  assert.deepEqual(JSON.parse(requests[0].body.toString()), { name: "notes.txt", type: "text/plain", content: "aGk=" });
  assert.deepEqual(await answer(attach(new File([new Uint8Array(part + 1)], "big.bin"))),
    { status: 413, body: { error: "Attach files up to 8 MB." } });
  assert.equal(requests.length, 1);
});

test("a bigger file starts within the chat's limits, and the agent gets just its name, type and size", async (t) => {
  const { requests } = await fakeAgent(t, () => ({ body: { id, received: 0 } }));
  const { start } = routes(t, { user: { id: "owner" }, setUp: true });
  const accepted = [
    { name: "launch.mp4", type: "video/mp4", size: 1024 ** 3 },
    { name: "Launch.MOV", type: "", size: 1024 ** 3 },
    { name: "deck.pdf", type: "application/pdf", size: 100 * 1024 ** 2 },
  ];
  for (const file of accepted) assert.deepEqual(await answer(start(file)), { status: 200, body: { id, received: 0 } });
  assert.deepEqual(await answer(start({ ...accepted[2], path: "/etc/passwd" })), { status: 200, body: { id, received: 0 } });
  assert.deepEqual(requests.map(({ method, url, type, body }) => ({ method, url, type, file: JSON.parse(body.toString()) })),
    [...accepted, accepted[2]].map((file) => ({ method: "POST", url: "/workspace/chat-files/uploads", type: "application/json", file })));

  assert.deepEqual(await answer(start({ name: "launch.mp4", type: "video/mp4", size: 1024 ** 3 + 1 })),
    { status: 413, body: { error: "Attach videos up to 1 GB." } });
  assert.deepEqual(await answer(start({ name: "deck.pdf", type: "application/pdf", size: 100 * 1024 ** 2 + 1 })),
    { status: 413, body: { error: "Attach files up to 100 MB, or videos up to 1 GB." } });
  for (const malformed of ["not json", {}, { name: "deck.pdf", size: part }, { name: "deck.pdf", type: "", size: 0 },
    { name: "deck.pdf", type: "", size: "9000000" }, { name: "deck.pdf", type: "", size: 1.5 }]) {
    assert.deepEqual(await answer(start(malformed)), { status: 422, body: { error: "Couldn’t attach this file. Try again." } });
  }
  assert.equal(requests.length, accepted.length + 1, "a refused file never reaches the agent");
});

test("an agent from before files went in parts asks for an update; its other refusals pass through", async (t) => {
  let reply: { status?: number; body: object } = { status: 404, body: { message: "Unknown workspace request." } };
  const agent = await fakeAgent(t, () => reply);
  const { start } = routes(t, { user: { id: "owner" }, setUp: true });
  const file = { name: "launch.mp4", type: "video/mp4", size: 2 * part };
  assert.deepEqual(await answer(start(file)), { status: 404, body: { error: "Update oma-agent to attach files over 8 MB." } });
  reply = { status: 507, body: { message: "There isn’t room for this file on the agent." } };
  assert.deepEqual(await answer(start(file)), { status: 507, body: { error: "There isn’t room for this file on the agent." } });
  reply = { status: 413, body: { message: "Attach videos up to 1 GB." } };
  assert.deepEqual(await answer(start(file)), { status: 413, body: { error: "Attach videos up to 1 GB." } });
  reply = { body: { id: "not-an-upload", received: 0 } };
  assert.deepEqual(await answer(start(file)),
    { status: 502, body: { error: "oma-agent didn’t confirm the saved file. Update oma-agent and try again." } });
  await agent.stop();
  assert.deepEqual(await answer(start(file)), { status: 503, body: { error: unreachable } });
});

test("a part reaches the agent byte for byte at its offset, and the last one says where the file is", async (t) => {
  const saved = { id, path: `/home/oma/uploads/chat/${id}/launch.mp4`, name: "launch.mp4", size: part + 3, type: "video/mp4" };
  const { requests } = await fakeAgent(t, ({ url, body }) => {
    const received = Number(new URL(url ?? "", "http://agent").searchParams.get("offset")) + body.length;
    return { body: received < saved.size ? { id, received } : { ...saved, received } };
  });
  const { part: send } = routes(t, { user: { id: "owner" }, setUp: true });
  const first = new Uint8Array(part).fill(7);
  assert.deepEqual(await answer(send(id, "0", first, { "Content-Length": String(part) })), { status: 200, body: { id, received: part } });
  assert.deepEqual(await answer(send(id, String(part), new Uint8Array([1, 2, 3]))),
    { status: 200, body: { ...saved, received: part + 3 } });
  assert.deepEqual(requests.map(({ method, url, type, length }) => [method, url, type, length]), [
    ["PUT", `/workspace/chat-files/uploads/${id}?offset=0`, "application/octet-stream", String(part)],
    ["PUT", `/workspace/chat-files/uploads/${id}?offset=${part}`, "application/octet-stream", "3"],
  ]);
  assert.ok(requests[0].body.equals(first), "the agent gets the part's own bytes");
  assert.deepEqual([...requests[1].body], [1, 2, 3]);
});

test("a part with a wrong upload, offset or size never reaches the agent", async (t) => {
  const { requests } = await fakeAgent(t, () => ({ body: { id, received: 5 } }));
  const { part: send } = routes(t, { user: { id: "owner" }, setUp: true });
  const bytes = new Uint8Array(5);
  for (const upload of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdef0", "../../../etc/pas"]) {
    assert.deepEqual(await answer(send(upload, "0", bytes)),
      { status: 404, body: { error: "This upload is no longer available. Attach the file again." } }, upload);
  }
  for (const offset of [null, "", "-1", "1.5", "1e3", "x", "99999999999999999999"]) {
    assert.deepEqual(await answer(send(id, offset, bytes)), { status: 422, body: { error: "Couldn’t attach this file. Try again." } }, String(offset));
  }
  assert.equal((await answer(send(id, "0", bytes, { "Content-Length": String(part + 1) }))).status, 413, "too long by its stated length");
  assert.equal((await answer(send(id, "0", new Uint8Array(part + 1)))).status, 413, "too long by its bytes");
  assert.equal((await answer(send(id, "0", new Uint8Array(0)))).status, 422, "empty");
  assert.deepEqual(requests, []);
});

test("the agent's refusal of a part passes through, and a reply about another upload doesn't count", async (t) => {
  let reply: { status?: number; body: object } = { status: 409, body: { message: "The upload is out of order. Attach the file again." } };
  const agent = await fakeAgent(t, () => reply);
  const { part: send } = routes(t, { user: { id: "owner" }, setUp: true });
  const bytes = new Uint8Array(5);
  assert.deepEqual(await answer(send(id, "5", bytes)), { status: 409, body: { error: "The upload is out of order. Attach the file again." } });
  reply = { status: 404, body: { message: "This upload is no longer available. Attach the file again." } };
  assert.deepEqual(await answer(send(id, "0", bytes)),
    { status: 404, body: { error: "This upload is no longer available. Attach the file again." } });
  reply = { body: { id: "fedcba9876543210", received: 5 } };
  assert.deepEqual(await answer(send(id, "0", bytes)),
    { status: 502, body: { error: "oma-agent didn’t confirm the saved file. Update oma-agent and try again." } });
  await agent.stop();
  assert.deepEqual(await answer(send(id, "0", bytes)), { status: 503, body: { error: unreachable } });
});
