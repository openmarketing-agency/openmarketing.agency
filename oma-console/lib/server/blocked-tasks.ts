/** Every board's blocked tasks for Approvals, each with why it stopped, what it offers to answer, and its campaign. */

import { blockedReason, type TaskBoard, type TaskDetail } from "../tasks";
import { campaignBoard } from "./campaign-blockers";
import { listWorkspaceTasks, readWorkspaceTask } from "./workspace-tasks";

/** At most this many are read in full; the rest are counted. */
const shown = 20;

export type BlockedTask = {
  board: string;
  boardName: string;
  id: string;
  title: string;
  assignee: string;
  /** The campaign whose board the task is on, when one is. */
  campaign?: { id: string; name: string };
  reason: string;
  /** The open blocker an answer must still match; absent when the task's detail couldn't be read. */
  block?: { event: number; options: string[] };
  comments: TaskDetail["comments"];
  createdAt: number | null;
};

export type BlockedTasks = { items: BlockedTask[]; more: number; error?: string };

/** The newest comments, so the person sees what was already said before answering. */
const recentComments = 3;

export async function readBlockedTasks(campaigns: { id: string; name: string; board: string }[], load = listWorkspaceTasks,
  read = readWorkspaceTask): Promise<BlockedTasks> {
  let boards: TaskBoard[];
  try {
    boards = await load();
  } catch {
    return { items: [], more: 0, error: "Couldn’t load blocked tasks. Refresh to try again." };
  }
  const owner = new Map<string, { id: string; name: string }>();
  for (const campaign of campaigns) {
    const found = campaignBoard(boards, campaign);
    if (found && !owner.has(found.slug)) owner.set(found.slug, { id: campaign.id, name: campaign.name });
  }
  const blocked = boards.flatMap((board) => board.tasks.filter(({ status }) => status === "blocked").map((task) => ({ board, task })))
    .sort((a, b) => (a.task.createdAt ?? 0) - (b.task.createdAt ?? 0));
  const items = await Promise.all(blocked.slice(0, shown).map(async ({ board, task }): Promise<BlockedTask> => {
    const detail = await read(board.slug, task.id).catch(() => undefined);
    const reason = (detail && blockedReason({ blockReason: detail.blockReason, failure: task.failure }))
      || detail?.userSummary?.trim() || blockedReason({ blockReason: "", failure: task.failure });
    const campaign = owner.get(board.slug);
    return {
      board: board.slug, boardName: board.name, id: task.id, title: task.title || "Untitled task", assignee: task.assignee,
      reason, comments: detail?.comments.slice(-recentComments) ?? [], createdAt: task.createdAt,
      ...(campaign && { campaign }), ...(detail?.block && { block: detail.block }),
    };
  }));
  const unread = boards.filter(({ unavailable }) => unavailable).map(({ name }) => name);
  return {
    items, more: Math.max(0, blocked.length - shown),
    ...(unread.length && { error: `Couldn’t read ${unread.join(", ")}, so blocked tasks may be missing.` }),
  };
}
