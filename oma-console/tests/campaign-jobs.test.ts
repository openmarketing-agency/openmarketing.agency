/** Verifies schedule writes and the campaign lifecycle over the private workspace connection. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { campaignJobUpdate, loadAgentWorkspace, saveCampaignJobSchedule, WorkspaceRequestError } from "../lib/server/agent-workspace";

const revision = "a".repeat(64);
const nextRevision = "b".repeat(64);
const campaignRevision = "c".repeat(64);
const stoppingRevision = "d".repeat(64);
const pausedRevision = "e".repeat(64);
const syncedRevision = "f".repeat(64);
const resumedRevision = "1".repeat(64);
const campaignId = "example";
const agentId = "example__writer";
const draft = { jobId: "review / weekly?#", revision, schedule: "30 9 * * MON", timezone: "Asia/Kathmandu", repeat: 4 };
const legacyJob = { name: "Weekly review", schedule: "every 2h" };
const originalJob = { ...legacyJob, id: draft.jobId };
const savedJob = { ...originalJob, schedule: draft.schedule, timezone: draft.timezone, repeat: draft.repeat };
const campaignPath = `/workspace/campaigns/${campaignId}`;

function lifecycle(state: "paused" | "resumed", expectedRevision: string) {
  return { method: "PUT", path: `${campaignPath}/lifecycle`, body: { state, revision: expectedRevision } };
}

function sync(expectedRevision: string) {
  return { method: "POST", path: `${campaignPath}/sync`, body: { revision: expectedRevision } };
}

const patch = {
  method: "PATCH", path: `${campaignPath}/jobs/${agentId}/review%20%2F%20weekly%3F%23`,
  body: { revision, schedule: draft.schedule, timezone: draft.timezone, repeat: draft.repeat },
};

type LifecycleState = "paused" | "pausing" | "resumed";
type FailureStage = "pause" | "patch" | "sync" | "resume";

async function campaignJobWorkspace(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "oma-campaign-jobs-"));
  const socket = join(directory, "workspace.sock");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const calls: { method: string | undefined; path: string | undefined; body: unknown }[] = [];
  const state = {
    installationState: "installed",
    lifecycleState: "paused" as LifecycleState,
    agentRevision: revision,
    campaignRevision,
    job: originalJob,
    agentIds: [agentId],
    agentOwner: campaignId,
    legacyInventory: false,
    omitLifecycleState: false,
    needsSecondPause: false,
    resumeRemainsPaused: false,
    unexpectedJobId: false,
    failure: undefined as { stage: FailureStage; status: number } | undefined,
  };
  const configuration = () => ({
    revision: state.campaignRevision, modelId: "", provider: "", baseUrl: "", hasModelKey: false,
  });
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/workspace") {
      response.end(JSON.stringify({
        brands: [], playbooks: [], skipped: 0,
        campaigns: [{
          id: campaignId, name: "Example", description: "", playbookId: "", version: "", orchestrator: agentId,
          agentIds: state.agentIds, goals: [], plans: [], board: "", installationState: state.installationState,
          lifecycleState: state.omitLifecycleState ? undefined : state.lifecycleState, configuration: configuration(),
        }],
        agents: [{
          id: agentId, campaignId: state.agentOwner, name: "Writer", description: "", toolsets: [],
          jobs: [state.legacyInventory ? legacyJob : state.job],
          ...(state.legacyInventory ? {} : { revision: state.agentRevision }),
        }],
      }));
      return;
    }

    let body = "";
    for await (const chunk of request) body += chunk;
    const input = body ? JSON.parse(body) : undefined;
    calls.push({ method: request.method, path: request.url, body: input });
    const stage = request.url === `${campaignPath}/lifecycle` ? input?.state === "paused" ? "pause" : "resume"
      : request.method === "PATCH" ? "patch" : request.url === `${campaignPath}/sync` ? "sync" : undefined;
    if (state.failure && state.failure.stage === stage) {
      response.writeHead(state.failure.status).end(JSON.stringify({ message: "Check the saved job." }));
      return;
    }
    switch (stage) {
      case "pause":
        state.lifecycleState = state.needsSecondPause ? "pausing" : "paused";
        state.campaignRevision = state.needsSecondPause ? stoppingRevision : pausedRevision;
        state.needsSecondPause = false;
        break;
      case "resume":
        state.lifecycleState = state.resumeRemainsPaused ? "paused" : "resumed";
        state.campaignRevision = resumedRevision;
        break;
      case "patch":
        state.agentRevision = nextRevision;
        state.job = savedJob;
        response.end(JSON.stringify({
          revision: state.agentRevision,
          job: { ...state.job, id: state.unexpectedJobId ? "another-job" : state.job.id, prompt: "private runtime prompt" },
        }));
        return;
      case "sync":
        state.campaignRevision = syncedRevision;
        response.end(JSON.stringify(configuration()));
        return;
      default:
        response.writeHead(404).end(JSON.stringify({ message: "Unknown fixture route." }));
        return;
    }
    response.end(JSON.stringify({ id: campaignId, state: state.lifecycleState, revision: state.campaignRevision }));
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;
  return { calls, state };
}

function hasWorkspaceError(status: number, message?: RegExp) {
  return (error: unknown) => error instanceof WorkspaceRequestError && error.status === status
    && (!message || message.test(error.message));
}

test("validates schedule edit envelopes before sending them to the workspace", () => {
  assert.ok(campaignJobUpdate.safeParse(draft).success);
  assert.ok(campaignJobUpdate.safeParse({ ...draft, jobId: "..", timezone: null, repeat: null }).success);
  for (const invalid of [
    { ...draft, revision: "stale" }, { ...draft, jobId: " " }, { ...draft, jobId: "\ud800" },
    { ...draft, schedule: "\t" }, { ...draft, timezone: "" }, { ...draft, repeat: 0 }, { ...draft, repeat: 1.5 },
    { ...draft, timezone: undefined, repeat: undefined }, { ...draft, prompt: "unrelated change" },
  ]) {
    assert.equal(campaignJobUpdate.safeParse(invalid).success, false);
  }
});

test("loads older job records and stages draft changes with only the scheduling fields", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.installationState = "draft";
  state.legacyInventory = true;
  const legacy = (await loadAgentWorkspace()).records?.agents[0];
  assert.equal(legacy?.revision, undefined);
  assert.deepEqual(legacy?.jobs, [legacyJob]);
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(412, /update the agent runtime/i));
  assert.deepEqual(calls, []);
  state.legacyInventory = false;
  const authored = (await loadAgentWorkspace()).records?.agents[0];
  assert.equal(authored?.revision, revision);
  assert.deepEqual(authored?.jobs, [originalJob]);
  assert.deepEqual(await saveCampaignJobSchedule(campaignId, agentId, draft), {
    revision: nextRevision, job: savedJob, outcome: "staged",
  });
  assert.deepEqual(calls, [patch]);
});

test("preflights missing jobs, revisions, and unchanged timing before pausing", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.lifecycleState = "resumed";
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, { ...draft, jobId: "elsewhere" }), hasWorkspaceError(404));
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, { ...draft, revision: nextRevision }),
    hasWorkspaceError(409, /close and reopen/i));
  state.agentIds = [];
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(404));
  state.agentIds = [agentId];
  state.agentOwner = "elsewhere";
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(404));
  state.agentOwner = campaignId;
  assert.deepEqual(await saveCampaignJobSchedule(campaignId, agentId, {
    ...draft, schedule: legacyJob.schedule, timezone: null, repeat: null,
  }), { revision, job: originalJob });
  assert.deepEqual(calls, []);
  assert.equal(state.lifecycleState, "resumed");
});

test("serializes schedule saves and rejects a stale revision after an earlier save", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.installationState = "draft";
  await Promise.all([
    saveCampaignJobSchedule(campaignId, agentId, draft),
    assert.rejects(saveCampaignJobSchedule(campaignId, agentId, { ...draft, repeat: 2 }), hasWorkspaceError(409)),
  ]);
  assert.deepEqual(calls, [patch]);
});

test("waits for an installed campaign with its default running state to stop and resumes the synced revision", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.lifecycleState = "resumed";
  state.omitLifecycleState = true;
  state.needsSecondPause = true;
  assert.deepEqual(await saveCampaignJobSchedule(campaignId, agentId, draft), {
    revision: nextRevision, job: savedJob, outcome: "resumed",
  });
  assert.deepEqual(calls, [
    lifecycle("paused", campaignRevision), lifecycle("paused", stoppingRevision), patch,
    sync(pausedRevision), lifecycle("resumed", syncedRevision),
  ]);
  assert.equal(state.lifecycleState, "resumed");
});

test("syncs a paused campaign and completes an existing pause without resuming either one", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  assert.deepEqual(await saveCampaignJobSchedule(campaignId, agentId, draft), {
    revision: nextRevision, job: savedJob, outcome: "paused",
  });
  assert.deepEqual(calls, [patch, sync(campaignRevision)]);
  assert.equal(state.lifecycleState, "paused");

  calls.length = 0;
  state.lifecycleState = "pausing";
  state.campaignRevision = stoppingRevision;
  state.agentRevision = revision;
  state.job = originalJob;
  assert.equal((await saveCampaignJobSchedule(campaignId, agentId, draft)).outcome, "paused");
  assert.deepEqual(calls, [lifecycle("paused", stoppingRevision), patch, sync(pausedRevision)]);
  assert.equal(state.lifecycleState, "paused");
});

test("skips the schedule write when a campaign is installing or cannot be paused", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.installationState = "installing";
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(412));
  assert.deepEqual(calls, []);
  state.installationState = "installed";
  state.lifecycleState = "resumed";
  state.failure = { stage: "pause", status: 409 };
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(409));
  assert.deepEqual(calls, [lifecycle("paused", campaignRevision)]);
});

test("preserves an actionable schedule error and keeps the campaign paused", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  for (const status of [404, 409, 412, 422]) {
    calls.length = 0;
    state.lifecycleState = "resumed";
    state.campaignRevision = campaignRevision;
    state.failure = { stage: "patch", status };
    await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft),
      hasWorkspaceError(status, /Check the saved job\. The campaign remains paused\./));
    assert.deepEqual(calls, [lifecycle("paused", campaignRevision), patch]);
    assert.equal(state.lifecycleState, "paused");
  }
});

test("reports a saved schedule when campaign sync fails and leaves the campaign paused", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.lifecycleState = "resumed";
  state.failure = { stage: "sync", status: 412 };
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft),
    hasWorkspaceError(502, /Schedule saved, but campaign sync failed\. The campaign is paused\./));
  assert.deepEqual(calls, [lifecycle("paused", campaignRevision), patch, sync(pausedRevision)]);
  assert.deepEqual(state.job, savedJob);
  assert.equal(state.lifecycleState, "paused");
});

test("reports confirmed sync when restarting fails or the campaign stays stopped", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  for (const status of [502, 412]) {
    calls.length = 0;
    state.lifecycleState = "resumed";
    state.campaignRevision = campaignRevision;
    state.agentRevision = revision;
    state.job = originalJob;
    state.failure = status === 502 ? { stage: "resume", status: 503 } : undefined;
    state.resumeRemainsPaused = status === 412;
    await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(status, /campaign synced/i));
    assert.deepEqual(calls, [lifecycle("paused", campaignRevision), patch, sync(pausedRevision), lifecycle("resumed", syncedRevision)]);
    assert.deepEqual(state.job, savedJob);
    assert.equal(state.lifecycleState, "paused");
  }
});

test("rejects a workspace receipt for a different job before synchronizing", async (t) => {
  const { calls, state } = await campaignJobWorkspace(t);
  state.unexpectedJobId = true;
  await assert.rejects(saveCampaignJobSchedule(campaignId, agentId, draft), hasWorkspaceError(503, /different scheduled job/i));
  assert.deepEqual(calls, [patch]);
});
