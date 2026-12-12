/** Checks public auth, compiled development styles, and signed-in chat routing with a disposable database. */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const port = "3217";
const origin = "http://127.0.0.1:" + port;
const development = process.argv.includes("--dev");
if (!development) {
  // Match the production image's static assets without loading workstation environment files.
  await Promise.all([
    cp("public", ".next/standalone/public", { recursive: true }),
    cp(".next/static", ".next/standalone/.next/static", { recursive: true }),
  ]);
}
const data = await mkdtemp(join(tmpdir(), "oma-routing-"));
const bridgeKey = randomBytes(32).toString("hex");
const bridgeKeyFile = join(data, "fake-operator-key");
await writeFile(bridgeKeyFile, bridgeKey, { mode: 0o600 });
let configuredUrl = origin;
const bridge = createServer(async (req, res) => {
  if (!["/console/domain", "/console/hosting"].includes(req.url) || req.headers.authorization !== `Bearer ${bridgeKey}`) {
    res.writeHead(404).end();
    return;
  }
  if (req.url === "/console/hosting") {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ mode: "local", consoleUrl: origin, managed: false, applied: true }));
    return;
  }
  if (req.method === "POST") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    configuredUrl = JSON.parse(Buffer.concat(chunks)).url;
  }
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ url: configuredUrl, applied: configuredUrl === origin }));
});
bridge.listen(0, "127.0.0.1");
await once(bridge, "listening");
// The first request to a dev route also waits for Turbopack to compile it.
const requestTimeoutMs = development ? 30_000 : 5_000;
const command = development
  ? ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1"]
  : [".next/standalone/server.js"];
const app = spawn(process.execPath, command, {
  env: {
    PATH: process.env.PATH,
    HOSTNAME: "127.0.0.1",
    PORT: port,
    OMA_DATA_DIR: data,
    OMA_SECRET_KEY: randomUUID(),
    OMA_APP_MANAGER_URL: `http://127.0.0.1:${bridge.address().port}`,
    OMA_APP_MANAGER_API_KEY_FILE: bridgeKeyFile,
    NEXT_TELEMETRY_DISABLED: "1",
  },
  stdio: development ? ["ignore", "pipe", "pipe"] : "inherit",
});
const exited = once(app, "exit");
let developmentOutput = "";
if (development) {
  for (const [source, destination] of [[app.stdout, process.stdout], [app.stderr, process.stderr]]) {
    source.setEncoding("utf8").on("data", (chunk) => {
      developmentOutput += chunk;
      destination.write(chunk);
    });
  }
}

function request(path, options) {
  return fetch(origin + path, { redirect: "manual", signal: AbortSignal.timeout(requestTimeoutMs), ...options });
}

async function assertRedirect(path, destination, headers) {
  const response = await request(path, { headers });
  assert.equal(response.status, 307, path);
  assert.equal(new URL(response.headers.get("location"), origin).href, origin + destination);
}

async function assertPage(path, text, headers) {
  const response = await request(path, { headers });
  assert.equal(response.status, 200, path);
  const html = await response.text();
  assert.ok(html.includes(text), path + " did not render " + text);
  return html;
}

async function assertConsoleStyles(html) {
  // Check the styles the browser receives, including the console's Tailwind mappings.
  const stylesheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(stylesheets.length, "Login must link to compiled stylesheets");
  const css = (await Promise.all(stylesheets.map(async (path) => {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    return response.text();
  }))).join("\n");
  // The production CSS optimizer can group selectors that have the same declaration.
  assert.ok(/(?:^|[{},])\s*\.bg-primary\s*(?:,[^{}]+)?\{\s*background-color:\s*var\(--accent\)\s*[;}]/.test(css), "Missing Tailwind button background");
  assert.ok(/(?:^|[{},])\s*\.border-input\s*(?:,[^{}]+)?\{\s*border-color:\s*var\(--control\)\s*[;}]/.test(css), "Missing Tailwind input border");
  assert.match(css, /--brand-harbor-blue:\s*#276392/i);
  assert.match(css, /font-family:\s*Figtree\b/);
}

try {
  let ready = false;
  for (let attempt = 0; app.exitCode === null && attempt < 100; attempt++) {
    const response = await request("/health", { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (response?.ok) {
      ready = true;
      break;
    }
    await setTimeout(100);
  }
  assert.ok(ready, "The console did not start");
  await assertRedirect("/", "/home");
  await assertRedirect("/home", "/login?next=%2Fhome");
  await assertRedirect("/dashboard", "/login?next=%2Fdashboard");
  await assertRedirect("/tasks", "/login?next=%2Ftasks");
  await assertRedirect("/settings/channels", "/login?next=%2Fsettings%2Fchannels");
  await assertRedirect("/settings/console", "/login?next=%2Fsettings%2Fconsole");
  await assertRedirect("/settings/hosting", "/login?next=%2Fsettings%2Fhosting");
  await assertRedirect("/external-mcps", "/login?next=%2Fexternal-mcps");
  assert.equal((await request("/api/external-mcps")).status, 401);
  const loginPage = await assertPage("/login?next=%2Fdashboard", "Sign in");
  assert.match(loginPage, /src="\/oma-wordmark\.svg"/);
  await assertConsoleStyles(loginPage);
  await assertPage("/register", "Create account");
  await assertPage("/docs", 'href="/oma-brand.css"');
  for (const path of ["/oma-wordmark.svg", "/favicon.ico", "/oma-brand.css"]) {
    assert.equal((await request(path)).status, 200, path);
  }
  const fonts = [
    ...["", "-ext", "-italic", "-ext-italic"].map((suffix) => `figtree-latin${suffix}`),
    ...["", "-ext"].map((suffix) => `bricolage-grotesque-latin${suffix}`),
  ];
  for (const font of fonts) {
    const path = `/fonts/${font}.woff2`;
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), "font/woff2", path);
  }

  const email = "routing@example.test";
  // The password policy asks for an uppercase letter, which a UUID never has.
  const password = randomUUID() + "A";
  const registered = await request("/api/v1/auth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(registered.status, 201);
  const signedIn = await request("/api/v1/auth/jwt/login", {
    method: "POST", body: new URLSearchParams({ username: email, password }),
  });
  assert.equal(signedIn.status, 200);
  const { access_token: token } = await signedIn.json();
  const headers = { cookie: "oma_access=" + token };

  const domainPath = "/api/settings/console-domain";
  const hostingPath = "/api/settings/hosting";
  assert.equal((await request(hostingPath)).status, 401);
  assert.deepEqual(await (await request(hostingPath, { headers })).json(), { mode: "local", consoleUrl: origin, managed: false, applied: true });
  assert.equal((await request(domainPath)).status, 401);
  const consoleDomain = await request(domainPath, { headers });
  assert.equal(consoleDomain.status, 200);
  assert.deepEqual(await consoleDomain.json(), { url: origin, applied: true });
  const domainChange = (requestOrigin) => request(domainPath, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", Origin: requestOrigin },
    body: JSON.stringify({ url: "https://console.example.test" }),
  });
  assert.equal((await domainChange("https://other.example.test")).status, 403);
  assert.equal(configuredUrl, origin);
  const savedDomain = await domainChange(origin);
  assert.equal(savedDomain.status, 200);
  assert.deepEqual(await savedDomain.json(), { url: "https://console.example.test", applied: false });
  assert.deepEqual(await (await request(domainPath, { headers })).json(), { url: "https://console.example.test", applied: false });

  await assertPage("/external-mcps", "External MCPs", headers);
  const external = await request("/api/external-mcps", { headers });
  assert.equal(external.status, 200);
  assert.deepEqual(await external.json(), { available: false, endpoints: [] });
  assert.equal((await request("/api/external-mcps", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json", Origin: "https://other.example.test" },
    body: JSON.stringify({ action: "register", name: "Fixture", url: "https://fixture.example.test/mcp" }),
  })).status, 403);

  for (const path of ["/dashboard", "/settings", "/settings/channels", "/approvals"]) {
    await assertPage(path, "Workspace chat", headers);
  }
  await assertPage("/settings", 'href="/settings/channels"', headers);
  await assertPage("/settings", 'href="/settings/hosting"', headers);
  await assertPage("/settings/channels", 'aria-current="page" href="/settings/channels"', headers);
  await assertPage("/settings/hosting", 'aria-current="page" href="/settings/hosting"', headers);
  await assertRedirect("/settings/console", "/settings/hosting", headers);
  const channelsPath = "/api/workspace/channels";
  assert.ok([307, 401].includes((await request(channelsPath)).status));
  assert.equal((await request(channelsPath, { headers })).status, 503);
  assert.equal((await request(channelsPath, { method: "PUT", headers })).status, 415);
  const updateSlack = (requestOrigin) => request(channelsPath, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/json", Origin: requestOrigin },
    body: JSON.stringify({ kind: "connection", platform: "slack", values: { allowedUsers: "U12345" } }),
  });
  assert.equal((await updateSlack("https://other.example.test")).status, 403);
  assert.equal((await updateSlack(origin)).status, 503);
  const dashboardPage = await assertPage("/dashboard", 'href="/calendar"', headers);
  assert.match(dashboardPage, /src="\/oma-wordmark\.svg"/);
  assert.match(dashboardPage, /<nav class="rail" aria-label="Main">/);
  await assertPage("/dashboard", 'aria-label="Open navigation"', headers);
  await assertPage("/dashboard", 'aria-controls="workspace-conversation" aria-expanded="false"', headers);
  // The chat sits on the right and can be minimized; the server keeps it the way the user left it.
  assert.match(dashboardPage, /data-chat-minimized="false"/);
  assert.match(dashboardPage, /aria-controls="workspace-conversation-body" aria-expanded="true" aria-label="Minimize chat"/);
  const minimizedPage = await assertPage("/dashboard", 'data-chat-minimized="true"', { cookie: headers.cookie + "; oma-chat-minimized=1" });
  assert.match(minimizedPage, /aria-expanded="false" aria-label="Open chat"/);
  // A link that asks for a chat, such as "New campaign", brings a minimized chat back.
  await assertPage("/dashboard?chat=new", 'data-chat-minimized="false"', { cookie: headers.cookie + "; oma-chat-minimized=1" });
  await assertPage("/dashboard?setup=1", 'data-chat-open="true"', headers);
  const setupPage = await request("/dashboard?setup=1", { headers });
  assert.equal(setupPage.status, 200);
  assert.match(await setupPage.text(), /<section id="project-setup-activity"[^>]*>[\s\S]*?<\/section><div class="runtime-messages"/);
  const chatActivity = "/api/chat/activity?thread=" + randomUUID();
  assert.ok([307, 401].includes((await request(chatActivity)).status));
  assert.equal((await request("/api/chat/activity?thread=invalid", { headers })).status, 422);
  const layoutStatus = "/api/workspace/layouts?kind=brand&id=fixture";
  assert.ok([307, 401].includes((await request(layoutStatus)).status));
  const offlineLayout = await request(layoutStatus, { headers });
  assert.equal(offlineLayout.status, 503);
  assert.equal(offlineLayout.headers.get("cache-control"), "private, no-store");
  const retryDesign = (retryHint) => request("/api/workspace/layouts", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "brand", id: "fixture", reuseExisting: false, retryHint }),
  });
  assert.equal((await retryDesign("structure")).status, 503, "A supported retry reaches the offline workspace.");
  assert.equal((await retryDesign("user-supplied instructions")).status, 404, "Unknown retry hints are rejected before generation.");
  const researchStatus = "/api/workspace/layouts?kind=research&id=fixture&documentId=9876abcd1234def0";
  assert.equal((await request(researchStatus, { headers })).status, 503);
  await assertPage("/tasks", "Tasks unavailable", headers);
  // A campaign's chat lives in its Overview, so the shell's side chat stays out of a campaign's page.
  const campaignPage = await assertPage("/campaigns/fixture?view=deploy", "Loading campaign", headers);
  assert.ok(!campaignPage.includes('id="workspace-conversation"'), "the side chat stays out of a campaign's page");
  await assertPage("/campaigns/fixture/connect", "Campaign chat", headers);
  const lifecyclePath = "/api/campaigns/fixture/lifecycle";
  assert.ok([307, 401].includes((await request(lifecyclePath)).status));
  assert.equal((await request("/api/campaigns/bad!/lifecycle", { headers })).status, 404);
  const lifecycle = await request(lifecyclePath, { headers });
  assert.equal(lifecycle.status, 503, "Missing workspace must be reported as unavailable");
  assert.equal(lifecycle.headers.get("cache-control"), "private, no-store");
  console.log("Public auth and signed-in chat routes passed.");
} finally {
  app.kill();
  await exited;
  await new Promise((resolve) => bridge.close(resolve));
  await rm(data, { recursive: true, force: true });
}

if (development) {
  assert.doesNotMatch(developmentOutput, /encountered uncached data|Could not validate `instant`/);
}
