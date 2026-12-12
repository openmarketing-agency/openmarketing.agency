/** Verifies the blocked tasks Approvals answers: every board, labelled with its campaign, with the answers offered. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { readBlockedTask, readBlockedTasks } from "../lib/server/blocked-tasks";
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
  assert.equal(items[0].stopped, true, "a worker's exit record is OMA pausing the task, not a question");
  assert.equal(items[0].summary, "Its runs kept failing, so OMA paused the task.");
  assert.equal(items[0].block, undefined, "without its detail the task can only be continued, not answered");
  assert.equal(items[0].campaign, undefined, "a board no campaign owns has no campaign label");
  assert.deepEqual(items[1].campaign, { id: "launch", name: "Product Launch" });
  assert.deepEqual(items[1].block, { event: 7, options: ["Blue", "Green"] });
  assert.equal(items[1].summary, "Which logo should the launch post use?");
  assert.equal(items[1].stopped, false);
  assert.equal(items[1].latest, undefined, "a comment without a plain summary stays off the card");
  assert.equal(items[1].technical, "note 4", "and goes to the technical details");
});

test("leads a task a restart interrupted with plain words, and keeps the worker's output for the details", async () => {
  const output = "pid 29627 exited with code 130 [owner admission settled interrupted] Worker's last output: 'Session: local-8dbd573ac697 "
    + "Operation interrupted: waiting for model response (314.6s elapsed).'";
  const read = async (_board: string, id: string) => detail(id, { blockReason: output });
  const { items: [paused] } = await readBlockedTasks(campaigns, async () => [board("maintenance", [task("t9", "blocked", 1, output)])], read);
  assert.equal(paused.stopped, true);
  assert.equal(paused.summary, "Its run was stopped before it finished, for example by a restart, so OMA paused the task.");
  assert.equal(paused.reason, output);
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

test("a person step shows the agent's instructions and the previews it links, read whole", async () => {
  const reason = "Update Precertly's profiles on Instagram and X with the profile kit: http://localhost:3000/previews/social/profile-kit?version=2";
  const read = async (_board: string, id: string) => detail(id, { blockReason: reason, block: { event: 3, options: [] },
    comments: [{ id: 1, author: "social__writer", body: reason, userSummary: "Update the profiles on Instagram and X", at: 1 }] });
  const asked: string[][] = [];
  const kit = [{ campaign: "social", name: "profile-kit", title: "Profile kit", version: 2, open: "/previews/social/profile-kit?version=2",
    pictures: [], files: [], kit: [] }];
  const { items: [step] } = await readBlockedTasks(campaigns, async () => [board("campaign-launch", [task("t4", "blocked")])], read,
    async (texts) => { asked.push(texts.filter((text): text is string => Boolean(text))); return kit; });
  assert.equal(step.summary, "Update the profiles on Instagram and X");
  assert.equal(step.details, reason, "the instructions the summary shortens stay on the card");
  assert.deepEqual(step.previews, kit);
  assert.ok(asked[0].includes(reason), "the block reason and comments are searched for preview links");
});

test("reads one task for the chat's card while it is still blocked", async () => {
  const boards = [board("campaign-launch", [task("t2", "blocked", 20), task("t3", "running")], false, "Launch week")];
  const read = async (_board: string, id: string) => detail(id, { block: { event: 7, options: ["Blue", "Green"] } });
  const one = await readBlockedTask(campaigns, "campaign-launch", "t2", async () => boards, read, async () => []);
  assert.deepEqual([one?.id, one?.campaign?.name, one?.block?.options], ["t2", "Product Launch", ["Blue", "Green"]]);
  assert.equal(await readBlockedTask(campaigns, "campaign-launch", "t3", async () => boards, read), null, "a running task has no card");
  assert.equal(await readBlockedTask(campaigns, "elsewhere", "t2", async () => boards, read), null);
});
