import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { brandChanges } from "../components/app-brand";
import type { WordPressBrandPreview } from "../lib/apps";
import { unwrapKeepAlive } from "../lib/keepalive";
import { appsResponse } from "../lib/server/apps-http";

const origin = "http://console.test";
const key = "a".repeat(64);
const user = async () => ({ id: "operator" });
const preview: WordPressBrandPreview = {
  brand: {
    name: "Acme", tagline: "Rockets for small teams", website_url: "https://acme.example/",
    colors: { base: "#FFFFFF", contrast: "#111827", highlight: "#FDE7D3", primary_tint: "#D7EFE9",
      primary: "#0F766E", muted: "#4B5563", surface: "#F9FAFB", border: "#E5E7EB" },
    fonts: { heading: { name: "Literata", generic: "serif" }, body: { name: "Inter", generic: "sans-serif" } },
  },
  logo: "data:image/png;base64,iVBORw0KGgo=", icon: false, warnings: ["The brand has no newsletter."],
  deployment: { deploymentId: "dep-1", state: "running", url: "http://wordpress.localhost:3000" },
};

async function workspace(t: TestContext, reply: (path: string, method: string, body: unknown) => [number, unknown]) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({ path: req.url ?? "", method: req.method ?? "", body });
    const [status, payload] = reply(req.url ?? "", req.method ?? "", body);
    res.statusCode = status;
    res.end(JSON.stringify(payload));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-brand-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "key");
  await writeFile(file, `${key}\n`, { mode: 0o600 });
  for (const [name, value] of Object.entries({ OMA_WORKSPACE_URL: `http://127.0.0.1:${address.port}`, OMA_WORKSPACE_API_KEY_FILE: file })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return calls;
}

/** Applying a brand streams keepalives; read the JSON answer it carries, as the browser client does. */
async function call(body?: unknown, options: { origin?: string; type?: string; who?: typeof user | (() => Promise<null>) } = {}) {
  return unwrapKeepAlive(await appsResponse(new Request(`${origin}/api/apps/wordpress/brand`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { origin: options.origin ?? origin, "content-type": options.type ?? "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), ["wordpress", "brand"], options.who ?? user));
}

test("the brand preview comes from the agent workspace and is checked before reaching the browser", async (t) => {
  let answer: [number, unknown] = [200, preview];
  const calls = await workspace(t, () => answer);
  const response = await call();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), preview);
  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [["/workspace/apps/wordpress/brand", "GET"]]);
  answer = [200, { ...preview, logo: "javascript:alert(1)" }];
  assert.equal((await call()).status, 503);
  answer = [404, { message: "Save a brand in the Brand page before applying it to WordPress." }];
  const missing = await call();
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "Save a brand in the Brand page before applying it to WordPress.");
});

test("applying a brand needs a session, the Console origin and only the deployment the owner saw", async (t) => {
  const calls = await workspace(t, (_, method) => method === "POST"
    ? [200, { status: "applied", url: "http://wordpress.localhost:3000" }] : [200, preview]);
  assert.equal((await call({ deploymentId: "dep-1" }, { who: async () => null })).status, 401);
  assert.equal((await call({ deploymentId: "dep-1" }, { origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await call({ deploymentId: "dep-1" }, { type: "text/plain" })).status, 415);
  assert.equal((await call({ deploymentId: "dep-1", brand: { name: "Injected" } })).status, 422);
  assert.equal((await call({ deploymentId: "../dep" })).status, 422);
  assert.equal(calls.length, 0);
  const applied = await call({ deploymentId: "dep-1" });
  assert.equal(applied.status, 200);
  assert.deepEqual(await applied.json(), { status: "applied", url: "http://wordpress.localhost:3000" });
  assert.deepEqual(calls, [{ path: "/workspace/apps/wordpress/brand", method: "POST", body: { deploymentId: "dep-1" } }]);
});

test("a refused brand keeps the workspace's guidance and hides unexpected failures", async (t) => {
  let answer: [number, unknown] = [409, { message: "Start WordPress and wait until it is healthy, then try again." }];
  await workspace(t, () => answer);
  const refused = await call({ deploymentId: "dep-1" });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "Start WordPress and wait until it is healthy, then try again.");
  answer = [500, { message: "Traceback: secret" }];
  const failed = await call({ deploymentId: "dep-1" });
  assert.equal(failed.status, 503);
});

test("the dialog lists exactly what the brand will change", () => {
  assert.deepEqual(brandChanges(preview), [
    "Site title: Acme — “Rockets for small teams”", "Colors from the brand palette", "Fonts: Literata and Inter",
    "Logo", "A link to the brand website",
  ]);
  assert.deepEqual(brandChanges({ ...preview, brand: { name: "Acme" }, logo: null }), ["Site title: Acme"]);
});

test("a fresh WordPress install takes the saved brand, and no saved brand leaves the default design", async (t) => {
  const { applyBrandAfterInstall } = await import("../lib/use-app-operation");
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const run = async (answers: Record<string, [number, unknown]>) => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${input}`);
      const [status, body] = answers[init?.method ?? "GET"];
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    const notes: unknown[] = [];
    await applyBrandAfterInstall((note) => notes.push(note));
    return { calls, notes: notes.map((note) => (note as { status?: string } | undefined)?.status) };
  };
  const applied = await run({ GET: [200, preview], POST: [200, { status: "applied", url: null }] });
  assert.deepEqual(applied.calls, ["GET /api/apps/wordpress/brand", "POST /api/apps/wordpress/brand"]);
  assert.deepEqual(applied.notes, ["applying", "applied"]);
  assert.deepEqual((await run({ GET: [404, { error: "Save a brand in the Brand page before applying it to WordPress." }] })).notes,
    ["applying", undefined]);
  const stopped = await run({ GET: [200, { ...preview, deployment: { ...preview.deployment, state: "stopped" } }] });
  assert.deepEqual(stopped, { calls: ["GET /api/apps/wordpress/brand"], notes: ["applying", "failed"] });
  assert.deepEqual((await run({ GET: [200, preview], POST: [409, { error: "WordPress did not accept the brand design." }] })).notes,
    ["applying", "failed"]);
});
