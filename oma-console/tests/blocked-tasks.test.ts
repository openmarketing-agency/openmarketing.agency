/** Verifies the blocked tasks Approvals answers: every board, labelled with its campaign, with the answers offered. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { readBlockedTasks } from "../lib/server/blocked-tasks";
import type { TaskBoard, TaskDetail } from "../lib/tasks";

const task = (id: string, status: string, createdAt = 1, failure = "") => ({
  id, title: `Task ${id}`, status, assignee: "launch__writer", createdAt, summary: "", failure, commentCount: 0,
});
const board = (slug: string, tasks: TaskBoard["tasks"], unavailable = false, name = slug): TaskBoard => ({ slug, name, unavailable, tasks });
const detail = (id: string, extra: Partial<TaskDetail> = {}) =>
  ({ task: task(id, "blocked"), body: "", blockReason: "", comments: [], commentsOmitted: 0, ...extra }) as TaskDetail;
const campaigns = [{ id: "launch", name: "Product Launch", board: "Launch week" }];

test("collects blocked tasks from every board, oldest first, with their campaign and offered answers", async () => {
  const boards = [
    board("campaign-launch", [task("t2", "blocked", 20), task("t3", "running")], false, "Launch week"),
    board("default", [task("t1", "blocked", 10, "Worker exited with code 1")]),
  ];
  const read = async (_board: string, id: string) => {
    if (id === "t1") throw new Error("unreadable");
    return detail(id, {
      blockReason: "Which logo should the launch post use?", block: { event: 7, options: ["Blue", "Green"] },
      comments: [1, 2, 3, 4].map((n) => ({ id: n, author: "launch__writer", body: `note ${n}`, at: n })),
    });
  };
  const { items, more, error } = await readBlockedTasks(campaigns, async () => boards, read);
  assert.equal(more, 0);
  assert.equal(error, undefined);
  assert.deepEqual(items.map(({ id }) => id), ["t1", "t2"], "oldest first, across boards");
  assert.equal(items[0].reason, "Worker exited with code 1", "an unreadable detail falls back to the task's failure");
  assert.equal(items[0].block, undefined, "without its detail the task can only be continued, not answered");
  assert.equal(items[0].campaign, undefined, "a board no campaign owns has no campaign label");
  assert.deepEqual(items[1].campaign, { id: "launch", name: "Product Launch" });
  assert.deepEqual(items[1].block, { event: 7, options: ["Blue", "Green"] });
  assert.deepEqual(items[1].comments.map(({ id }) => id), [2, 3, 4], "only the newest comments");
});

test("caps the list, counts the rest, and says when a board or the list can't be read", async () => {
  const many = board("campaign-launch", Array.from({ length: 23 }, (_, index) => task(`t${index}`, "blocked")));
  const read = async (_board: string, id: string) => detail(id);
  const shown = await readBlockedTasks(campaigns, async () => [many, board("broken", [], true, "Broken board")], read);
  assert.equal(shown.items.length, 20);
  assert.equal(shown.more, 3);
  assert.match(shown.error ?? "", /Couldn’t read Broken board/);
  const failed = await readBlockedTasks(campaigns, async () => { throw new Error("down"); }, read);
  assert.deepEqual(failed.items, []);
  assert.match(failed.error ?? "", /Couldn’t load blocked tasks/);
});
