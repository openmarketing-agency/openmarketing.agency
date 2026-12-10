/** Verifies the campaign's blocked tasks: only its own board, plain words first, and a capped, counted list. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { campaignBoard, readCampaignBlockers } from "../lib/server/campaign-blockers";
import type { TaskBoard, TaskDetail } from "../lib/tasks";

const task = (id: string, status: string, failure = "") => ({
  id, title: `Task ${id}`, status, assignee: "launch__writer", createdAt: 1, summary: "", failure, commentCount: 0,
});
const board = (slug: string, tasks: TaskBoard["tasks"], unavailable = false, name = slug): TaskBoard => ({ slug, name, unavailable, tasks });
const launch = { id: "launch", board: "Launch week" };
const detail = (id: string, blockReason: string) => ({ task: task(id, "blocked"), body: "", blockReason, comments: [], commentsOmitted: 0 }) as TaskDetail;

test("reads the reason for each blocked task on the campaign's own board", async () => {
  const boards = [board("campaign-other", [task("o1", "blocked")], false, "Other"),
    board("campaign-launch", [task("t1", "blocked"), task("t2", "running"), task("t3", "blocked", "Worker exited with code 1")], false, "Launch week")];
  const read = async (_board: string, id: string) => {
    if (id === "t3") throw new Error("unreadable");
    return detail(id, "  Which pricing page should I compare?  ");
  };
  const result = await readCampaignBlockers(launch, async () => boards, read);
  assert.deepEqual(result, { more: 0, items: [
    { board: "campaign-launch", id: "t1", title: "Task t1", assignee: "launch__writer", reason: "Which pricing page should I compare?",
      summary: "Which pricing page should I compare?", stopped: false },
    { board: "campaign-launch", id: "t3", title: "Task t3", assignee: "launch__writer", reason: "Worker exited with code 1",
      summary: "Its runs kept failing, so OMA paused the task.", stopped: true },
  ] }, "a task whose detail can't be read falls back to its failure, and an exit is OMA's stop, not a question");
});

test("shows eight and counts the rest, and says when the board can't be read", async () => {
  const many = board("campaign-launch", Array.from({ length: 11 }, (_, index) => task(`t${index}`, "blocked")));
  const read = async (_board: string, id: string) => detail(id, "");
  const shown = await readCampaignBlockers(launch, async () => [many], read);
  assert.equal(shown.items.length, 8);
  assert.equal(shown.more, 3);
  assert.equal(shown.items[0].reason, "");

  const unreadable = await readCampaignBlockers(launch, async () => [board("campaign-launch", [], true)], read);
  assert.match(unreadable.error ?? "", /Couldn’t read the campaign’s board/);
  const failed = await readCampaignBlockers(launch, async () => { throw new Error("down"); }, read);
  assert.match(failed.error ?? "", /Couldn’t load the blocked tasks/);
  assert.deepEqual(await readCampaignBlockers({ id: "missing", board: "Nowhere" }, async () => [many], read), { items: [], more: 0 },
    "no board of its own, nothing blocked");
});

test("finds the campaign's board by the name it saved, or by its key when the name doesn't pick one", () => {
  const social = board("campaign-social-community", [], false, "Social & Community");
  const twin = board("campaign-other", [], false, "Social & Community");
  assert.equal(campaignBoard([board("default", []), social], { id: "social-community", board: "Social & Community" }), social,
    "a campaign saves its board by name");
  assert.equal(campaignBoard([social, twin], { id: "social-community", board: "Social & Community" }), social,
    "two boards with the name: its own key decides");
  assert.equal(campaignBoard([social], { id: "social-community", board: "" }), social);
  assert.equal(campaignBoard([twin], { id: "social-community", board: "Renamed" }), undefined);
});

test("reads a block recorded as a code from the task's own summary, and adds the agent's newest word", async () => {
  const social = board("campaign-social-community", [task("t1", "blocked")], false, "Social & Community");
  const read = async () => ({
    ...detail("t1", "initial_status"),
    userSummary: "The Reddit connector can't read @precertly's comments (403), so a person must grant read access.",
    comments: [
      { id: 1, author: "social__lead", body: "Rechecked.", userSummary: "Still 403.", at: 1 },
      { id: 2, author: "social__lead", body: "Rechecked again with REDDIT_LIST_USER_ACTIVITY.", userSummary: "Now 429: rate limited.", at: 2 },
    ],
  }) as TaskDetail;
  const { items } = await readCampaignBlockers({ id: "social-community", board: "Social & Community" }, async () => [social], read);
  assert.equal(items[0].reason, "The Reddit connector can't read @precertly's comments (403), so a person must grant read access.");
  assert.equal(items[0].summary, items[0].reason);
  assert.equal(items[0].latest, "Now 429: rate limited.");
});

const blockedAt = (id: string, failure: string) => board("campaign-launch", [task(id, "blocked", failure)], false, "Launch week");

test("leads with the agent's plain words and keeps ids, codes and timestamps in the technical details", async () => {
  const question = "Blocked on t_2b9c: need the G2 vendor login (see /tmp/oma/g2.json) before 2026-12-10T09:00Z.";
  const read = async () => ({
    ...detail("t1", question),
    block: { event: 4, options: [], at: 1 },
    comments: [
      { id: 1, author: "launch__writer", body: question, userSummary: "The writer needs the G2 vendor login to go on.", at: 1 },
      { id: 2, author: "launch__lead", body: "superseded duplicate", userSummary: "Superseded by t_5ef3a6a8 at 2026-12-10T09:12:00Z; recommend closing.", at: 2 },
    ],
  }) as TaskDetail;
  const [item] = (await readCampaignBlockers(launch, async () => [blockedAt("t1", "")], read)).items;
  assert.equal(item.summary, "The writer needs the G2 vendor login to go on.", "the question's plain summary, not its raw words");
  assert.equal(item.reason, question, "the raw question stays for the technical details");
  assert.equal(item.stopped, false);
  assert.equal(item.latest, undefined, "a newer comment with ids and timestamps is not Latest");
  assert.equal(item.technical, "Superseded by t_5ef3a6a8 at 2026-12-10T09:12:00Z; recommend closing.");
});

test("says in plain words why OMA stopped a task, from its stop summary or its last error", async () => {
  const crash = "pid 32586 exited with code 130 [owner admission settled interrupted] Worker's last output: 'Session: local-df17'";
  const stopped = async () => ({
    ...detail("t1", "Which pricing page should I compare?"),
    block: { event: 9, options: [], at: null },
    stopSummary: "The run failed twice in a row, so OMA paused the task.",
    comments: [{ id: 1, author: "launch__writer", body: "Which pricing page should I compare?", userSummary: "Which pricing page?", at: 1 }],
  }) as TaskDetail;
  const [item] = (await readCampaignBlockers(launch, async () => [blockedAt("t1", crash)], stopped)).items;
  assert.deepEqual({ summary: item.summary, stopped: item.stopped, reason: item.reason },
    { summary: "The run failed twice in a row, so OMA paused the task.", stopped: true, reason: crash },
    "OMA's own words, and the last error rather than an old, answered question");

  const older = async () => ({ ...detail("t1", ""), block: { event: 9, options: [], at: null }, comments: [] }) as TaskDetail;
  const [interrupted] = (await readCampaignBlockers(launch, async () => [blockedAt("t1", crash)], older)).items;
  assert.equal(interrupted.summary, "Its run was stopped before it finished, for example by a restart, so OMA paused the task.",
    "an agent without stop summaries: read from the exit");
  assert.equal(interrupted.stopped, true);
});
