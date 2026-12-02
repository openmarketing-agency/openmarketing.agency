/** Verifies authenticated planning request contracts and the Console’s projection of saved tool plans and GEO suggestions. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentWorkspace, regenerateCampaignToolPlan, requestCampaignSuggestion } from "../lib/server/agent-workspace";
import { sameOriginPost } from "../lib/server/http";

test("refreshes an existing tool plan and requests a standalone GEO suggestion through separate Workspace endpoints", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oma-"));
  const socket = join(dir, "ws");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const revision = "a".repeat(64);
  const result = { revision: "b".repeat(64), taskCount: 1, suggestionCount: 0 };
  const task = {
    task: "Establish page-speed baseline", agent: "lead__auditor", toolsets: ["browser"],
    work: "Run mobile and desktop tests.", verification: "Save the public metrics for each tested URL.",
  };
  const plan = { tasks: [task], checks: { "page-speed": task.task } };
  const suggestion = {
    name: "AI Search Visibility",
    description: "Track brand citations in AI answers about retail footwear.",
    goals: ["Measure citation frequency and linked sources."],
    tasks: [{ name: "Capture the baseline", work: "Test public query prompts.", verification: "Save answer evidence.",
      toolsets: ["web"], connectors: [], fallback: "Capture available public results." }],
    cadence: "Weekly",
  };
  let savedPlan: typeof plan | undefined = undefined;
  let savedSuggestion: unknown = undefined;
  let status = 200;
  let response: unknown = result;
  const writes: { method?: string; url?: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/workspace") {
      res.end(JSON.stringify({ brands: [], playbooks: [], agents: [], skipped: 0, campaignSuggestion: savedSuggestion, campaigns: [{
        id: "demo", name: "Demo", description: "", playbookId: "", version: "", orchestrator: "",
        agentIds: [], goals: [], plans: [], board: "", toolPlan: savedPlan,
      }] }));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    writes.push({ method: req.method, url: req.url, body: JSON.parse(body) });
    res.writeHead(status).end(JSON.stringify(response));
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;

  assert.equal((await loadAgentWorkspace()).records?.campaigns[0]?.id, "demo");
  assert.equal((await loadAgentWorkspace()).records?.campaigns[0]?.toolPlan, undefined);
  assert.equal((await loadAgentWorkspace()).records?.campaignSuggestion, undefined);
  await assert.rejects(regenerateCampaignToolPlan("demo", { revision, integrations: [] }), { status: 422 });
  assert.deepEqual(writes, []);
  assert.deepEqual(await regenerateCampaignToolPlan("demo", { revision }), result);
  assert.deepEqual(writes, [{ method: "POST", url: "/workspace/campaigns/demo/tool-plan", body: { revision } }]);

  savedPlan = plan;
  assert.deepEqual((await loadAgentWorkspace()).records?.campaigns[0]?.toolPlan, {
    ...plan, tasks: [{ ...task, connectors: [] }],
  });

  status = 409;
  const message = "This campaign changed. Refresh before regenerating its tool plan.";
  response = { message };
  await assert.rejects(regenerateCampaignToolPlan("demo", { revision }), { status: 409, message });

  status = 200;
  response = { taskCount: 1 };
  await assert.rejects(regenerateCampaignToolPlan("demo", { revision }), { status: 502 });

  writes.length = 0;
  await assert.rejects(requestCampaignSuggestion({ campaignId: "demo" }), { status: 422 });
  assert.deepEqual(writes, []);
  response = { suggestion };
  assert.deepEqual(await requestCampaignSuggestion({}), response);
  assert.deepEqual(writes, [{ method: "POST", url: "/workspace/campaign-suggestions", body: {} }]);
  savedSuggestion = { ...suggestion, privateField: "Excluded from public projection." };
  assert.deepEqual((await loadAgentWorkspace()).records?.campaignSuggestion, suggestion);
  assert.deepEqual((await loadAgentWorkspace()).records?.campaigns.map(({ id }) => id), ["demo"]);

  response = { suggestion: null };
  assert.deepEqual(await requestCampaignSuggestion({}), response);
  response = {};
  assert.deepEqual(await requestCampaignSuggestion({}), response);
  response = { suggestion: { ...suggestion, tasks: [] } };
  await assert.rejects(requestCampaignSuggestion({}), { status: 502 });
  savedSuggestion = { name: "Incomplete suggestion" };
  assert.equal((await loadAgentWorkspace()).records?.campaignSuggestion, undefined);
  assert.equal((await loadAgentWorkspace()).records?.campaigns[0]?.id, "demo");

  status = 429;
  response = { message: "A campaign suggestion is already running." };
  await assert.rejects(requestCampaignSuggestion({}), { status: 429 });
});

test("requires a matching browser origin for campaign planning writes", () => {
  const url = "https://console.test/api/campaigns/suggestions";
  const check = (headers: Record<string, string>) => sameOriginPost(new Request(url, { method: "POST", headers }));
  assert.equal(check({ origin: "https://console.test", "sec-fetch-site": "same-origin" }), true);
  assert.equal(check({ origin: "https://console.test", "sec-fetch-site": "cross-site" }), false);
  assert.equal(check({ origin: "https://untrusted.test" }), false);
  assert.equal(check({}), false);
});
