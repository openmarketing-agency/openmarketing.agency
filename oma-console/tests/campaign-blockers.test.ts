/** Verifies the campaign's blocked tasks: only its own board, the agent's reason, and a capped, counted list. */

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
    { board: "campaign-launch", id: "t1", title: "Task t1", assignee: "launch__writer", reason: "Which pricing page should I compare?" },
    { board: "campaign-launch", id: "t3", title: "Task t3", assignee: "launch__writer", reason: "Worker exited with code 1" },
  ] }, "a task whose detail can't be read falls back to its failure");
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
  assert.equal(items[0].latest, "Now 429: rate limited.");
});
