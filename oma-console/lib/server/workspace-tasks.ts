import { z } from "zod";
import { maintenanceBoard } from "../incidents";
import { selectTaskBoard, taskDetail, taskKey, workspaceTasks, type TaskBoard } from "../tasks";
import { WorkspaceRequestError, workspaceRequest } from "./agent-workspace";

const tasksPath = "/workspace/tasks";

function taskPath(board: string, id: string) {
  if (!taskKey.safeParse(board).success || !taskKey.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Task not found on this board.");
  }
  return `${tasksPath}/${board}/${id}`;
}

export async function listWorkspaceTasks() {
  return workspaceTasks.parse(await workspaceRequest(tasksPath)).boards;
}

export type MaintenanceTasks = { state: "ready"; board: TaskBoard } | { state: "unavailable" } | { state: "missing" };

export async function maintenanceTasks(load = listWorkspaceTasks): Promise<MaintenanceTasks> {
  try {
    const board = selectTaskBoard(await load(), maintenanceBoard);
    if (!board) return { state: "missing" };
    return board.unavailable ? { state: "unavailable" } : { state: "ready", board };
  } catch {
    return { state: "unavailable" };
  }
}

export async function readWorkspaceTask(board: string, id: string) {
  const detail = taskDetail.parse(await workspaceRequest(taskPath(board, id)));
  if (detail.task.id !== id) throw new WorkspaceRequestError(404, "Task not found on this board.");
  return detail;
}

export async function postTaskComment(board: string, id: string, body: string, author: string) {
  z.object({ ok: z.literal(true) }).parse(await workspaceRequest(taskPath(board, id), { action: "comment", body, author }, "POST"));
}

export type TaskOperation = "stop" | "complete" | "archive";

/** The owner's Stop, Mark done and Archive buttons. */
export async function operateWorkspaceTask(board: string, id: string, action: TaskOperation, author: string) {
  return z.object({ status: z.string() }).parse(await workspaceRequest(taskPath(board, id), { action, author }, "POST"));
}

export async function unblockWorkspaceTask(board: string, id: string) {
  return z.object({ status: z.string() }).parse(await workspaceRequest(taskPath(board, id), { action: "unblock" }, "POST"));
}

/** A person's answer to a blocked task, a picked option or their own instructions, then the task carries on. */
export type BlockedTaskAnswer = { option: number } | { body: string };

export async function answerWorkspaceTask(board: string, id: string, blockEvent: number, answer: BlockedTaskAnswer, author: string) {
  const request = "option" in answer ? { action: "choose", option: answer.option } : { action: "answer", body: answer.body };
  return z.object({ status: z.string(), answer: z.string() })
    .parse(await workspaceRequest(taskPath(board, id), { ...request, author, blockEvent }, "POST"));
}

const traceStep = z.object({
  kind: z.enum(["thinking", "message", "tool", "result"]), name: z.string().max(80).optional(),
  text: z.string().max(8000), at: z.number().nullable().optional(),
});
const taskTrace = z.object({
  runs: z.array(z.object({
    id: z.number().int(), profile: z.string().max(100), status: z.string().max(40), outcome: z.string().max(40),
    startedAt: z.number().nullable(), endedAt: z.number().nullable(), found: z.boolean(), steps: z.array(traceStep).max(300),
  })).max(10),
});
export type TaskTrace = z.infer<typeof taskTrace>;
export type TaskRun = TaskTrace["runs"][number];

/** A task's runs, newest first, without their steps. */
export async function readTaskRuns(board: string, id: string) {
  return taskTrace.parse(await workspaceRequest(`${taskPath(board, id)}/runs`)).runs;
}

/** One run of a task with what it thought and did, from its worker session. */
export async function readTaskRun(board: string, id: string, run: number) {
  if (!Number.isInteger(run) || run < 1) throw new WorkspaceRequestError(404, "This run was not found.");
  const [found] = taskTrace.parse(await workspaceRequest(`${taskPath(board, id)}/runs/${run}`)).runs;
  if (!found || found.id !== run) throw new WorkspaceRequestError(404, "This run was not found.");
  return found;
}
