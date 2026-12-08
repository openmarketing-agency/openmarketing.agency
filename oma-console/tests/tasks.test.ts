import assert from "node:assert/strict";
import test from "node:test";
import { blockedReason, groupTasks, selectTaskBoard, selectTaskCard, type TaskBoard } from "../lib/tasks";
import { maintenanceTasks } from "../lib/server/workspace-tasks";

function board(slug: string, ...tasks: { id: string; status: string }[]): TaskBoard {
  return { slug, name: slug, unavailable: false, tasks: tasks.map((task) => ({
    ...task, title: task.id, assignee: "", createdAt: null, summary: "", failure: "", commentCount: 0,
  })) };
}

test("groups tasks across boards with Blocked first and retains board identity", () => {
  const groups = groupTasks([
    board("default", { id: "same-id", status: "blocked" }, { id: "task-2", status: "running" }),
    board("campaign", { id: "same-id", status: "blocked" }, { id: "task-4", status: "done" }),
  ]);
  assert.deepEqual(groups.map(({ status }) => status), ["blocked", "running", "done"]);
  assert.deepEqual(groups[0].rows.map(({ board, task }) => [board.slug, task.id]), [
    ["default", "same-id"], ["campaign", "same-id"],
  ]);
});

test("the Maintenance view includes manual cards only from the exact board and never falls back", async () => {
  const manual = { id: "t_manual", status: "done" };
  const linked = { id: "t_linked", status: "ready" };
  const maintenance = board("maintenance", manual, linked);
  const defaultBoard = board("default", linked);
  const boards = [defaultBoard, maintenance];
  assert.deepEqual(await maintenanceTasks(async () => boards), { state: "ready", board: maintenance });
  assert.deepEqual(await maintenanceTasks(async () => [defaultBoard]), { state: "missing" });
  assert.deepEqual(await maintenanceTasks(async () => [{ ...maintenance, unavailable: true }]), { state: "unavailable" });
  assert.deepEqual(await maintenanceTasks(async () => { throw new Error("offline"); }), { state: "unavailable" });
  assert.equal(selectTaskBoard(boards, "missing"), undefined);
  assert.equal(selectTaskCard(boards, "default/t_linked", "maintenance"), null);
  assert.equal(selectTaskCard(boards, "unlisted/t_linked"), null);
  assert.deepEqual(selectTaskCard(boards, "maintenance/t_linked", "maintenance"), { board: "maintenance", id: "t_linked" });
});

test("a block recorded as a code reads as no reason, so people never see initial_status", () => {
  assert.equal(blockedReason({ blockReason: "initial_status", failure: "" }), "");
  assert.equal(blockedReason({ blockReason: "initial_status", failure: "Worker exited with code 1" }), "Worker exited with code 1");
  assert.equal(blockedReason({ blockReason: "Which pricing page should I compare?", failure: "" }), "Which pricing page should I compare?");
});
