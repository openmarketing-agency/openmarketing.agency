"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/dal";
import { maxTaskComment, taskComment, taskStatusLabel, type TaskActionResult } from "@/lib/tasks";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import {
  answerWorkspaceTask, operateWorkspaceTask, postTaskComment, unblockWorkspaceTask, type BlockedTaskAnswer, type TaskOperation,
} from "@/lib/server/workspace-tasks";

const uncertainUpdate = "Couldn’t confirm the task update. Refresh the list before retrying.";

/** Every screen that lists tasks or what waits on a person. */
function revalidateTasks() {
  revalidatePath("/tasks");
  revalidatePath("/approvals");
  revalidatePath("/dashboard");
  revalidatePath("/campaigns/[id]", "page");
}

export async function commentOnTask(board: string, id: string, _previous: TaskActionResult, form: FormData): Promise<TaskActionResult> {
  const user = await requireUser();
  const body = taskComment.safeParse(form.get("comment"));
  if (!body.success) return { error: "Enter a comment of 1–4,000 characters." };
  try {
    await postTaskComment(board, id, body.data, user.email);
    revalidatePath("/tasks");
    return { message: "Comment posted." };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError && error.status < 500 ? error.message : uncertainUpdate };
  }
}

/** Continue a blocked task without an answer. */
export async function unblockTask(board: string, id: string): Promise<TaskActionResult> {
  await requireUser();
  try {
    const { status } = await unblockWorkspaceTask(board, id);
    revalidateTasks();
    return { message: status ? `The task continues. Status: ${taskStatusLabel(status)}.` : "The task continues." };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError && error.status < 500 ? error.message : uncertainUpdate };
  }
}

function validAnswer(answer: BlockedTaskAnswer): BlockedTaskAnswer | null {
  if ("option" in answer) return Number.isInteger(answer.option) && answer.option >= 0 && answer.option < 5 ? answer : null;
  const body = typeof answer.body === "string" ? answer.body.trim() : "";
  return body && body.length <= maxTaskComment ? { body } : null;
}

/** Answer a blocked task with an offered option or the person's own instructions; the task then continues. */
export async function answerBlockedTask(board: string, id: string, blockEvent: number, answer: BlockedTaskAnswer): Promise<TaskActionResult> {
  const user = await requireUser();
  const valid = validAnswer(answer);
  if (!valid || !Number.isInteger(blockEvent)) return { error: "Pick an answer, or write instructions of 1–4,000 characters." };
  try {
    const { status } = await answerWorkspaceTask(board, id, blockEvent, valid, user.email);
    revalidateTasks();
    return { message: `Sent. The task continues${status ? ` (${taskStatusLabel(status)})` : ""}.` };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError && error.status < 500 ? error.message : uncertainUpdate };
  }
}

const operated: Record<TaskOperation, string> = {
  stop: "Task stopped. It waits in Approvals until you continue it.", complete: "Task marked done.", archive: "Task archived.",
};

export async function operateTask(board: string, id: string, action: TaskOperation): Promise<TaskActionResult> {
  const user = await requireUser();
  if (!(action in operated)) return { error: "Unknown task action." };
  try {
    await operateWorkspaceTask(board, id, action, user.email);
    revalidateTasks();
    return { message: operated[action] };
  } catch (error) {
    return { error: error instanceof WorkspaceRequestError && error.status < 500 ? error.message : uncertainUpdate };
  }
}
