/**
 * Checks the facts the first session keeps once seen, how it reads the workspace, and how the ground rules are saved:
 * a campaign that ran keeps "Connect accounts" done, the first approval stays when it falls off the newest page, the
 * campaigns are read after their tools refresh, and the rules change only the plan's campaigns, through the campaign
 * page's own mode action.
 */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";

import { checklist } from "../lib/first-session";
import type { CampaignPublication } from "../lib/server/agent-publications";

const require = createRequire(import.meta.url);
const real = {
  workspace: require("../lib/server/agent-workspace.ts") as typeof import("../lib/server/agent-workspace"),
  publications: require("../lib/server/agent-publications.ts") as typeof import("../lib/server/agent-publications"),
  channels: require("../lib/server/channels.ts") as typeof import("../lib/server/channels"),
};

/** Puts `exports` in place of a module until the test ends. */
function stub(t: TestContext, path: string, exports: object) {
  const file = require.resolve(path);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

/** Loads a module again, so it reads the stubs in place now. */
function fresh<T>(t: TestContext, path: string): T {
  const file = require.resolve(path);
  const previous = require.cache[file];
  delete require.cache[file];
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
  return require(file) as T;
}

const reply = (id: string, fields: Partial<CampaignPublication> = {}): CampaignPublication => ({
  id, revision: 2, status: "pending_approval", platform: "reddit", kind: "reply", awaitingPublisher: false,
  createdAt: "2035-01-01T07:30:00+00:00", account: { id: "acct-1", displayName: "Presenton", handle: "presenton_dev", avatar: "" },
  accountChoice: null, accountOptions: [], content: { text: "Depends how much AI you want in the loop.", media: [] },
  target: null, approval: null, result: null, answers: null, rationale: "", checks: [], author: "", scheduledAt: null,
  scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false, ...fields,
});
const byPerson = (at: string) => ({ approvedBy: "owner", approvedAt: at, source: "human" as const });
const onItsOwn = (at: string) => ({ approvedBy: "", approvedAt: at, source: "automatic" as const });

type World = {
  phase?: "launching" | "saved" | "review";
  lifecycle?: "paused" | "resumed";
  publications?: CampaignPublication[] | Error;
  marks?: Record<string, string>;
  /** The revision the workspace has after the tool refresh saved a connection. */
  later?: string;
};

/** Stubs the workspace the session reads: one confirmed campaign, its publications, and the person's marks. */
function stubWorkspace(t: TestContext, { phase = "saved", lifecycle = "resumed", publications = [], marks = {}, later }: World = {}) {
  const campaign = (revision: string) => ({
    id: "buying-intent", name: "Buying-Intent Listening", installationState: "installed", lifecycleState: lifecycle,
    configuration: { revision, mode: "approve", replies: "approve" },
  });
  const seen = { writes: [] as string[][], calls: [] as string[] };
  stub(t, "../lib/server/onboarding-progress.ts", {
    readOnboarding: async () => {
      seen.calls.push("onboarding");
      return {
        progress: { phase, campaignIds: ["buying-intent"], brandName: "Presenton", launch: { steps: [], problem: "" } },
        records: { campaigns: [campaign("rev-1")], brands: [] }, campaignIds: ["buying-intent"],
      };
    },
  });
  const tools = { integrations: [{ id: "reddit", name: "Reddit" }], connections: [] };
  stub(t, "../lib/server/agent-workspace.ts", {
    ...real.workspace,
    refreshCampaignToolConnections: async () => { seen.calls.push("refresh"); return tools; },
    readCampaignToolConnections: async () => { seen.calls.push("read tools"); return tools; },
    loadAgentWorkspace: async () => {
      seen.calls.push("workspace");
      return { records: { campaigns: [campaign(later ?? "rev-1")], brands: [] } };
    },
  });
  stub(t, "../lib/campaign-tools-view.ts", { unconnectedTools: () => [] });
  stub(t, "../lib/server/agent-publications.ts", {
    ...real.publications,
    listCampaignPublications: async () => {
      if (publications instanceof Error) throw publications;
      return { publications, skipped: 0 };
    },
    loadPublicationCalendar: async () => ({ publications: [], skipped: 0, truncated: false, unavailableCampaigns: [] }),
  });
  stub(t, "../lib/server/channels.ts", { ...real.channels, loadChannelSettings: async () => null });
  stub(t, "../lib/server/user-marks.ts", {
    readUserMarks: () => ({ ...marks }),
    setUserMark: (userId: string, mark: string, value = "1") => { marks[mark] = value; seen.writes.push([userId, mark, value]); },
  });
  return { seen, marks };
}

const load = (t: TestContext) => fresh<typeof import("../lib/server/first-session")>(t, "../lib/server/first-session.ts");

test("a campaign that ran keeps Connect accounts done after it is paused", async (t) => {
  const { seen, marks } = stubWorkspace(t);
  const running = await load(t).readFirstSession("owner");
  assert.equal(running.started, true);
  assert.deepEqual(seen.writes, [["owner", "started", "1"]]);

  const { seen: later } = stubWorkspace(t, { lifecycle: "paused", marks });
  const paused = await load(t).readFirstSession("owner");
  assert.equal(paused.campaigns[0].state, "ready");
  assert.equal(paused.started, true, "the kept fact stands");
  assert.equal(checklist(paused).find(({ key }) => key === "connect")?.state, "done");
  assert.deepEqual(later.writes, [], "nothing new to keep");
});

test("before the plan is confirmed, nothing is kept", async (t) => {
  const { seen } = stubWorkspace(t, { phase: "review", publications: [reply("p1", { status: "published", approval: byPerson("2035-01-01T09:00:00Z") })] });
  const state = await load(t).readFirstSession("owner");
  assert.equal(state.confirmed, false);
  assert.ok(state.approved, "the approval still reads");
  assert.deepEqual(seen.writes, []);
});

test("the first approval is the person's when there is one, else the first that went out on its own", async (t) => {
  await t.test("the person's, even after an automatic one", async (t) => {
    const { seen } = stubWorkspace(t, { publications: [
      reply("auto", { status: "published", approval: onItsOwn("2035-01-01T08:00:00Z"), result: { providerId: "x", url: "", publishedAt: "2035-01-01T08:01:00Z" } as CampaignPublication["result"] }),
      reply("late", { status: "approved", approval: byPerson("2035-01-01T10:00:00Z") }),
      reply("early", { status: "published", approval: byPerson("2035-01-01T09:00:00Z"), result: { providerId: "y", url: "", publishedAt: "2035-01-01T09:05:00Z" } as CampaignPublication["result"] }),
    ] });
    const { approved } = await load(t).readFirstSession("owner");
    assert.equal(approved?.id, "early");
    assert.equal(approved?.by, "person");
    assert.equal(approved?.status, "published");
    assert.equal(approved?.sentAt, "2035-01-01T09:05:00Z");
    const kept = seen.writes.find(([, mark]) => mark === "first-approval");
    assert.deepEqual(JSON.parse(kept![2]), { id: "early", campaignId: "buying-intent", title: approved!.title, platform: "reddit", by: "person" });
  });
  await t.test("on its own, when the rules let everything out", async (t) => {
    stubWorkspace(t, { publications: [reply("auto", { status: "publishing", approval: onItsOwn("2035-01-01T08:00:00Z") })] });
    const { approved } = await load(t).readFirstSession("owner");
    assert.equal(approved?.by, "auto");
    assert.equal(approved?.status, "publishing");
    assert.equal(approved?.sentAt, null);
  });
  await t.test("a draft still waiting is no approval", async (t) => {
    stubWorkspace(t, { publications: [reply("waiting")] });
    assert.equal((await load(t).readFirstSession("owner")).approved, null);
  });
});

test("a kept approval stands when it falls off the newest page, or when the list can't be read", async (t) => {
  const marks = { "first-approval": JSON.stringify({ id: "old", campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", by: "person" }) };
  const cases: [string, CampaignPublication[] | Error][] = [["off the page", [reply("newer")]], ["unreadable", new Error("down")]];
  for (const [name, publications] of cases) {
    await t.test(name, async (t) => {
      const { seen } = stubWorkspace(t, { publications, marks: { ...marks } });
      const { approved } = await load(t).readFirstSession("owner");
      assert.deepEqual(approved, {
        id: "old", campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", at: null, status: "published",
        sentAt: null, by: "person",
      });
      assert.ok(!seen.writes.some(([, mark]) => mark === "first-approval"));
    });
  }
  await t.test("still on the page: fresh, so the card says what it is now", async (t) => {
    stubWorkspace(t, { publications: [reply("old", { status: "approved", scheduledAt: "2035-01-02T09:00:00Z", approval: byPerson("2035-01-01T09:00:00Z") })], marks: { ...marks } });
    const { approved } = await load(t).readFirstSession("owner");
    assert.equal(approved?.status, "approved");
    assert.equal(approved?.at, "2035-01-02T09:00:00Z");
  });
  await t.test("a broken mark is ignored", async (t) => {
    stubWorkspace(t, { publications: [], marks: { "first-approval": "{not json" } });
    assert.equal((await load(t).readFirstSession("owner")).approved, null);
  });
});

test("campaigns are read after their tools refresh, so Start names the revision the workspace has now", async (t) => {
  const { seen } = stubWorkspace(t, { later: "rev-2" });
  const state = await load(t).readFirstSession("owner");
  assert.equal(state.campaigns[0].revision, "rev-2");
  assert.ok(seen.calls.indexOf("workspace") > seen.calls.indexOf("refresh"));
});

test("an empty page's quick read skips the tool refresh and the second workspace read", async (t) => {
  const { seen } = stubWorkspace(t, { later: "rev-2" });
  const state = await load(t).readFirstSession("owner", { refresh: false });
  assert.deepEqual(seen.calls.filter((call) => call !== "onboarding"), ["read tools"]);
  assert.equal(state.campaigns[0].revision, "rev-1");
});

type ModeCall = { id: string; fields: Record<string, string> };

/** Stubs what saving the ground rules touches; says which campaigns the mode action was called for, and what was marked. */
function stubRules(t: TestContext, { fails = {} as Record<string, string>, down = false } = {}) {
  const calls: ModeCall[] = [];
  const marks: string[][] = [];
  const campaign = (id: string, name: string, mode: string, replies = "approve") => ({
    id, name, configuration: { revision: `${id}-rev`, mode, replies },
  });
  stub(t, "../lib/dal.ts", { requireUser: async () => ({ id: "owner" }) });
  stub(t, "../lib/server/agent-setup.ts", { requireAgentSetup: () => {} });
  stub(t, "next/cache", { revalidatePath: () => {} });
  stub(t, "../lib/server/onboarding-progress.ts", {
    readOnboarding: async () => {
      if (down) throw new real.workspace.WorkspaceRequestError(503, "oma-agent is offline.");
      return {
        progress: { campaignIds: ["pulse", "listening"] },
        records: { campaigns: [
          campaign("pulse", "Presentation Pulse", "approve"), campaign("listening", "Buying-Intent Listening", "approve", "auto"),
          // Not in the plan: set to post on its own on purpose, and left alone.
          campaign("older", "Older campaign", "yolo"),
        ] },
      };
    },
  });
  stub(t, "../app/actions/workspace.ts", {
    saveCampaignModeAction: async (id: string, _previous: object, form: FormData) => {
      calls.push({ id, fields: Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)])) });
      return fails[id] ? { error: fails[id] } : { saved: true };
    },
  });
  stub(t, "../lib/server/user-marks.ts", { setUserMark: (userId: string, mark: string, value = "1") => { marks.push([userId, mark, value]); } });
  const { saveGroundRules } = fresh<typeof import("../app/actions/home")>(t, "../app/actions/home.ts");
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };
  return { calls, marks, save: (fields: Record<string, string>) => saveGroundRules({}, form(fields)) };
}

test("the ground rules change only the plan's campaigns that differ, through the campaign page's mode action", async (t) => {
  const { calls, marks, save } = stubRules(t);
  assert.deepEqual(await save({ approvals: "all" }), { saved: "Saved. Everything waits for your OK." });
  // Pulse already waits for everything; the older campaign isn't in the plan.
  assert.deepEqual(calls, [{
    id: "listening",
    fields: { revision: "listening-rev", mode: "approve", replies: "approve", captchas: "skip", savedCaptchas: "skip" },
  }]);
  assert.deepEqual(marks, [["owner", "rules", "saved"]]);
});

test("a campaign that couldn't change says why, by name, and the rules stay unsaved", async (t) => {
  const { calls, marks, save } = stubRules(t, { fails: { pulse: "Campaign stopped while saving. Start it again from its page." } });
  const result = await save({ approvals: "none" });
  assert.deepEqual(calls.map(({ id, fields }) => [id, fields.mode]), [["pulse", "yolo"], ["listening", "yolo"]]);
  assert.deepEqual(result, { error: "Presentation Pulse: Campaign stopped while saving. Start it again from its page." });
  assert.deepEqual(marks, []);
});

test("a rules block without the approvals choice changes no campaign, and a bad choice or a down workspace says so", async (t) => {
  await t.test("no approvals choice", async (t) => {
    const { calls, marks, save } = stubRules(t);
    assert.deepEqual(await save({}), { saved: "Saved. Everything waits for your OK." });
    assert.deepEqual(calls, []);
    assert.deepEqual(marks, [["owner", "rules", "saved"]]);
  });
  await t.test("a value no choice has", async (t) => {
    const { calls, save } = stubRules(t);
    assert.deepEqual(await save({ approvals: "some" }), { error: "Choose what needs your OK." });
    assert.deepEqual(calls, []);
  });
  await t.test("the workspace is down", async (t) => {
    const { calls, save } = stubRules(t, { down: true });
    assert.deepEqual(await save({ approvals: "all" }), { error: "Couldn’t reach your workspace. Try again." });
    assert.deepEqual(calls, []);
  });
});
