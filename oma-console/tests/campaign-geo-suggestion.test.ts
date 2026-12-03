/** Verifies the independent AI search campaign proposal contract. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadAgentWorkspace, requestCampaignSuggestion } from "../lib/server/agent-workspace";
import { sameOriginPost } from "../lib/server/http";

test("checks for a separate GEO campaign without editing the saved campaigns", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oma-"));
  const socket = join(dir, "ws");
  const previous = process.env.OMA_WORKSPACE_SOCKET;

  const suggestion = {
    name: "AI Search Visibility",
    description: "Track brand citations in AI answers about retail footwear.",
    goals: ["Measure citation frequency and linked sources."],
    tasks: [{ name: "Capture the baseline", work: "Test public query prompts.", verification: "Save answer evidence.",
      toolsets: ["web"], connectors: [], fallback: "Capture available public results." }],
    cadence: "Weekly",
  };

  let savedSuggestion: unknown = undefined;
  let status = 200;
  let response: unknown = { suggestion };
  const writes: { method?: string; url?: string; body: unknown }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/workspace") {
      res.end(JSON.stringify({ brands: [], playbooks: [], agents: [], skipped: 0, campaignSuggestion: savedSuggestion, campaigns: [{
        id: "demo", name: "Demo", description: "", playbookId: "", version: "", orchestrator: "",
        agentIds: [], goals: [], plans: [], board: "",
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
  assert.equal((await loadAgentWorkspace()).records?.campaignSuggestion, undefined);
  await assert.rejects(requestCampaignSuggestion({ campaignId: "demo" }), { status: 422 });
  assert.deepEqual(writes, []);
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
