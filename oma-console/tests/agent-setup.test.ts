/** Verifies the agent setup form and the private sync of settings and credentials to both built-in agents. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { saveStandaloneModel } from "../lib/server/agent-workspace";

test("agent setup leaves submission available for browser validation before hydration", (t) => {
  const require = createRequire(import.meta.url);
  const view = require.resolve("../components/standalone-model-settings.tsx");
  const dependencies = [
    [require.resolve("../app/actions/workspace.ts"), { saveStandaloneModelAction: async () => ({}) }],
    [require.resolve("../components/standalone-model-settings.css"), {}],
    [require.resolve("next/navigation"), { useRouter: () => ({ refresh() {} }) }],
  ] as const;
  const original = new Map(dependencies.map(([path]) => [path, require.cache[path]]));
  for (const [path, exports] of dependencies) {
    const stub = new Module(path);
    stub.exports = exports;
    stub.loaded = true;
    require.cache[path] = stub;
  }
  t.after(() => {
    for (const [path, previous] of original) {
      if (previous) require.cache[path] = previous;
      else delete require.cache[path];
    }
    delete require.cache[view];
  });

  const { StandaloneModelSettings } = require(view) as typeof import("../components/standalone-model-settings");
  const selection = { provider: "", modelId: "", baseUrl: "", reasoningEffort: "" } as const;
  const models = { revision: "a".repeat(64), default: selection, maintenance: selection, composioUrl: "", hasComposioKey: false };
  const html = renderToStaticMarkup(createElement(StandaloneModelSettings, { setup: true, models }));
  const button = html.match(/<button[^>]*>Sync and continue<\/button>/)?.[0];
  assert.ok(button);
  assert.doesNotMatch(button, /(?:^|\s)disabled(?:=""|(?=\s|>))/);
  for (const field of ["provider", "modelId", "baseUrl", "modelKey", "composioUrl", "composioKey"]) {
    const input = html.match(new RegExp(`<input(?=[^>]*name="${field}")[^>]*>`))?.[0];
    assert.ok(input, `Missing input for ${field}`);
    // Named providers default to their standard endpoint, so only a custom provider needs a base URL.
    assert.equal(/\brequired\b/.test(input), !field.startsWith("composio") && field !== "baseUrl", field);
  }
  assert.match(html, /<input(?=[^>]*name="modelId")[^>]*placeholder="deepseek\/deepseek-v4\.1-flash"/);
  // Before the catalog loads, a named or empty provider shows no base URL field to retract later.
  assert.doesNotMatch(html, /Provider base URL/);

  // Setup ignores the bootstrap placeholder model; Settings shows what is saved.
  const seeded = { provider: "openrouter", modelId: "deepseek/deepseek-v4.1-flash", baseUrl: "", reasoningEffort: "" } as const;
  const seededModels = { ...models, default: seeded, maintenance: seeded };
  const fresh = renderToStaticMarkup(createElement(StandaloneModelSettings, { setup: true, models: seededModels }));
  assert.match(fresh, /<input(?=[^>]*name="provider")(?=[^>]*value="")[^>]*>/);
  assert.match(fresh, /<input(?=[^>]*name="modelId")(?=[^>]*value="")[^>]*>/);
  const saved = renderToStaticMarkup(createElement(StandaloneModelSettings, { models: seededModels }));
  assert.match(saved, /<input(?=[^>]*name="provider")(?=[^>]*value="openrouter")[^>]*>/);
  assert.doesNotMatch(saved, /Provider base URL/);
  const custom = { ...seeded, provider: "custom" };
  assert.match(renderToStaticMarkup(createElement(StandaloneModelSettings, { models: { ...models, default: custom, maintenance: custom } })),
    /Provider base URL/);

  // Setup and Settings both pair the two Composio fields in a desktop row.
  const settings = renderToStaticMarkup(createElement(StandaloneModelSettings, { models }));
  for (const rendered of [html, settings]) {
    assert.match(rendered, /Camofox browser \(optional\)/);
    assert.match(rendered, /Improve research coverage/);
  }
  for (const rendered of [html, settings]) {
    assert.match(rendered, /<div class="ds-two"><div class="ds-field"><label for="composio-key">[^]*?<div class="ds-field"><label for="composio-url">/);
  }
});

test("requires a valid base URL and confirms the same reasoning effort on both agents", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-agent-setup-"));
  const socketPath = join(directory, "workspace.sock");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const selection = { provider: "openrouter", modelId: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.ai/api/v1" };
  const reasoningEffort = "high";
  const modelKey = "sk-or-v1-fixture-agent-setup";
  const composioUrl = "https://connect.composio.dev/mcp";
  const composioKey = "ck_fixture-composio";
  const input = { ...selection, reasoningEffort, revision: "a".repeat(64), composioUrl };
  const revisions = { default: "b".repeat(64), maintenance: "c".repeat(64) };
  const synced = {
    revision: "d".repeat(64),
    default: { ...selection, reasoningEffort },
    maintenance: { ...selection, reasoningEffort },
    composioUrl, hasComposioKey: true,
  };
  const native = { ...synced };
  let failMaintenance = false;
  const calls: { path?: string; body: unknown }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/workspace/agents/model-catalog") {
      const row = { signedIn: false, canSignIn: false, models: [], needsBaseUrl: false, baseUrl: "" };
      response.end(JSON.stringify({ providers: [
        { ...row, id: "openrouter", name: "OpenRouter", provider: "openrouter", auth: "api_key" },
        { ...row, id: "openai-codex", name: "OpenAI Codex", provider: "openai-codex", auth: "account", canSignIn: true },
        { ...row, id: "custom", name: "Custom endpoint", provider: "custom", auth: "api_key", needsBaseUrl: true },
      ] }));
      return;
    }
    if (request.method === "GET") {
      response.end(JSON.stringify({ brands: [], playbooks: [], campaigns: [], agents: [], skipped: 0, standaloneModels: native }));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ path: request.url, body: JSON.parse(body) });
    if (request.url === "/workspace/agents/model") {
      const update = JSON.parse(body);
      if (update.composioUrl && !update.setComposioKey && !native.hasComposioKey) {
        response.writeHead(422).end(JSON.stringify({ message: "Enter the Composio API key for this MCP URL." }));
      } else response.end(JSON.stringify({ revisions }));
    } else if (request.url?.endsWith("/maintenance/sync") && failMaintenance) {
      response.writeHead(409).end(JSON.stringify({ message: "The maintenance record changed." }));
    } else {
      const id = request.url?.includes("/default/") ? "default" : "maintenance";
      response.end(JSON.stringify({ id, revision: revisions[id] }));
    }
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socketPath;

  assert.ok((await saveStandaloneModel({ ...input, provider: "", modelId: "bad id" })).error);
  assert.ok((await saveStandaloneModel({ ...input, reasoningEffort: "show" })).error);
  for (const baseUrl of ["http://openrouter.ai/api/v1", "https://user@openrouter.ai/api/v1"]) {
    assert.match((await saveStandaloneModel({ ...input, baseUrl })).error ?? "", /valid HTTPS provider base URL/);
  }
  // Named providers default to their standard endpoint; a custom endpoint must name one.
  for (const baseUrl of ["", undefined]) {
    assert.match((await saveStandaloneModel({ ...input, provider: "custom", baseUrl })).error ?? "", /valid HTTPS provider base URL/);
  }
  // The provider comes from the agent's catalog; account providers sign in instead of taking a key.
  assert.match((await saveStandaloneModel({ ...input, provider: "not-in-hermes" })).error ?? "", /Choose a provider from the list/);
  const codex = { ...input, provider: "openai-codex", modelId: "gpt-5.5", baseUrl: "" };
  assert.match((await saveStandaloneModel({ ...codex, modelKey })).error ?? "", /uses account sign-in, not an API key/);
  assert.match((await saveStandaloneModel(codex, { requireKey: true })).error ?? "", /Sign in to OpenAI Codex first/);
  assert.ok((await saveStandaloneModel({ ...input, modelKey: "invalid\nkey" })).error);
  // Setup requires the provider key, but can skip Composio entirely.
  assert.match((await saveStandaloneModel(input, { requireKey: true })).error ?? "", /Enter your provider API key/);

  for (const url of ["https://connect.composio.dev/mcp?key=1"]) {
    assert.match((await saveStandaloneModel({ ...input, composioUrl: url })).error ?? "", /Composio MCP URL/);
  }
  assert.match((await saveStandaloneModel({ ...input, composioKey: "uak_fixture" })).error ?? "", /ak_ or ck_/);
  assert.equal(calls.length, 0);
  native.hasComposioKey = false;
  assert.match((await saveStandaloneModel({ ...input, modelKey }, { requireKey: true })).error ?? "", /Composio API key/);
  native.hasComposioKey = true;
  calls.length = 0;
  assert.deepEqual(await saveStandaloneModel({ ...input, modelKey, composioKey }, { requireKey: true }), { models: synced });
  assert.deepEqual(calls, [
    { path: "/workspace/agents/model", body: { ...input, setModelKey: true, setComposioKey: "x-consumer-api-key" } },
    { path: "/workspace/agents/default/sync", body: {
      revision: revisions.default, env: { HERMES_MODEL_API_KEY: modelKey, COMPOSIO_API_KEY: composioKey },
    } },
    { path: "/workspace/agents/maintenance/sync", body: { revision: revisions.maintenance, env: { HERMES_MODEL_API_KEY: modelKey } } },
  ]);
  calls.length = 0;
  assert.deepEqual(await saveStandaloneModel(input), { models: synced });
  assert.deepEqual(calls, [
    { path: "/workspace/agents/model", body: input },
    { path: "/workspace/agents/default/sync", body: { revision: revisions.default } },
    { path: "/workspace/agents/maintenance/sync", body: { revision: revisions.maintenance } },
  ]);

  // A project key uses x-api-key, and the key still goes only to the default agent's sync.
  calls.length = 0;
  const projectKey = "ak_fixture-composio";
  assert.deepEqual(await saveStandaloneModel({ ...input, composioKey: projectKey }), { models: synced });
  assert.deepEqual(calls, [
    { path: "/workspace/agents/model", body: { ...input, setComposioKey: "x-api-key" } },
    { path: "/workspace/agents/default/sync", body: { revision: revisions.default, env: { COMPOSIO_API_KEY: projectKey } } },
    { path: "/workspace/agents/maintenance/sync", body: { revision: revisions.maintenance } },
  ]);
  native.composioUrl = "https://other.example.com/mcp";
  assert.match((await saveStandaloneModel(input)).error ?? "", /confirm the saved settings on both agents/);
  native.composioUrl = composioUrl;

  calls.length = 0;
  const modelOnly = { ...selection, reasoningEffort, revision: input.revision };
  assert.deepEqual(await saveStandaloneModel({ ...modelOnly, composioUrl: "" }), { models: synced });
  assert.deepEqual(calls[0]?.body, modelOnly, "do not send a deletion when the field is blank");
  calls.length = 0;
  native.composioUrl = "";
  native.hasComposioKey = false;
  assert.deepEqual(await saveStandaloneModel({ ...modelOnly, modelKey }, { requireKey: true }), { models: native });
  assert.deepEqual(calls[0]?.body, { ...modelOnly, setModelKey: true });
  native.composioUrl = composioUrl;
  native.hasComposioKey = true;

  failMaintenance = true;
  const failed = await saveStandaloneModel(input);
  assert.equal(failed.error, "The maintenance record changed.");
  assert.deepEqual(failed.models, synced);
  failMaintenance = false;
  native.maintenance = { ...synced.maintenance, reasoningEffort: "none" };
  assert.match((await saveStandaloneModel(input)).error ?? "", /confirm the saved settings on both agents/);
});

test("a hosted gateway names its Composio header for a key without a Composio prefix", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-agent-setup-"));
  const socketPath = join(directory, "workspace.sock");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const selection = { provider: "custom", modelId: "oma-default", baseUrl: "https://llm.example.test/v1", reasoningEffort: "" };
  const composioUrl = "https://tools.example.test/mcp";
  const revisions = { default: "b".repeat(64), maintenance: "c".repeat(64) };
  const models = { revision: "d".repeat(64), default: selection, maintenance: selection, composioUrl, hasComposioKey: true };
  const calls: { path?: string; body: unknown }[] = [];
  const server = createServer(async (request, response) => {
    if (request.method === "GET") {
      response.end(JSON.stringify({ brands: [], playbooks: [], campaigns: [], agents: [], skipped: 0, standaloneModels: models }));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push({ path: request.url, body: JSON.parse(body) });
    if (request.url === "/workspace/agents/model") response.end(JSON.stringify({ revisions }));
    else {
      const id = request.url?.includes("/default/") ? "default" : "maintenance";
      response.end(JSON.stringify({ id, revision: revisions[id] }));
    }
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socketPath;

  const input = { ...selection, revision: "a".repeat(64), composioUrl, modelKey: "sk-fixture-virtual", composioKey: "omat_tools_fixture" };
  // Without a named header the prefix rule still applies.
  assert.match((await saveStandaloneModel(input, { requireKey: true })).error ?? "", /ak_ or ck_/);
  assert.match((await saveStandaloneModel({ ...input, composioHeader: "authorization" })).error ?? "", /Check the provider/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await saveStandaloneModel({ ...input, composioHeader: "x-api-key" }, { requireKey: true }), { models });
  assert.deepEqual(calls, [
    { path: "/workspace/agents/model", body: { ...selection, revision: input.revision, composioUrl, setModelKey: true, setComposioKey: "x-api-key" } },
    { path: "/workspace/agents/default/sync", body: {
      revision: revisions.default, env: { HERMES_MODEL_API_KEY: "sk-fixture-virtual", COMPOSIO_API_KEY: "omat_tools_fixture" },
    } },
    { path: "/workspace/agents/maintenance/sync", body: { revision: revisions.maintenance, env: { HERMES_MODEL_API_KEY: "sk-fixture-virtual" } } },
  ]);
});
