/** Verifies the campaign's blocked tasks: only its own board, the agent's reason, and a capped, counted list. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { readCampaignBlockers } from "../lib/server/campaign-blockers";
import type { TaskBoard, TaskDetail } from "../lib/tasks";

const task = (id: string, status: string, failure = "") => ({
  id, title: `Task ${id}`, status, assignee: "launch__writer", createdAt: 1, summary: "", failure, commentCount: 0,
});
const board = (slug: string, tasks: TaskBoard["tasks"], unavailable = false): TaskBoard => ({ slug, name: slug, unavailable, tasks });
const detail = (id: string, blockReason: string) => ({ task: task(id, "blocked"), body: "", blockReason, comments: [], commentsOmitted: 0 }) as TaskDetail;

test("reads the reason for each blocked task on the campaign's own board", async () => {
  const boards = [board("campaign-other", [task("o1", "blocked")]),
    board("campaign-launch", [task("t1", "blocked"), task("t2", "running"), task("t3", "blocked", "Worker exited with code 1")])];
  const read = async (_board: string, id: string) => {
    if (id === "t3") throw new Error("unreadable");
    return detail(id, "  Which pricing page should I compare?  ");
  };
  const result = await readCampaignBlockers("campaign-launch", async () => boards, read);
  assert.deepEqual(result, { more: 0, items: [
    { board: "campaign-launch", id: "t1", title: "Task t1", assignee: "launch__writer", reason: "Which pricing page should I compare?" },
    { board: "campaign-launch", id: "t3", title: "Task t3", assignee: "launch__writer", reason: "Worker exited with code 1" },
  ] }, "a task whose detail can't be read falls back to its failure");
});

test("shows eight and counts the rest, and says when the board can't be read", async () => {
  const many = board("campaign-launch", Array.from({ length: 11 }, (_, index) => task(`t${index}`, "blocked")));
  const read = async (_board: string, id: string) => detail(id, "");
  const shown = await readCampaignBlockers("campaign-launch", async () => [many], read);
  assert.equal(shown.items.length, 8);
  assert.equal(shown.more, 3);
  assert.equal(shown.items[0].reason, "");

  const unreadable = await readCampaignBlockers("campaign-launch", async () => [board("campaign-launch", [], true)], read);
  assert.match(unreadable.error ?? "", /Couldn’t read the campaign’s board/);
  const failed = await readCampaignBlockers("campaign-launch", async () => { throw new Error("down"); }, read);
  assert.match(failed.error ?? "", /Couldn’t load the blocked tasks/);
  assert.deepEqual(await readCampaignBlockers("", async () => [many], read), { items: [], more: 0 }, "no board, nothing blocked");
  assert.deepEqual(await readCampaignBlockers("campaign-missing", async () => [many], read), { items: [], more: 0 });
});
