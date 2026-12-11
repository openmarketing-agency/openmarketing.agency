/**
 * Every board's blocked tasks for Approvals, each with what it offers to answer and its campaign. The card leads with
 * plain words, the agent's summary of its question or why OMA stopped it, as the campaign's Overview does.
 */

import { blockedReason, type TaskBoard } from "../tasks";
import { blockerText, campaignBoard } from "./campaign-blockers";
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
  /** What the reviewer reads first: the agent's plain words for its question, or why OMA stopped the task. */
  summary: string;
  /** OMA stopped the task after failed runs: nobody asked a question, so the reviewer tries again or closes it. */
  stopped: boolean;
  /** Why it stopped in the agent's or the worker's own words, for the technical details. */
  reason: string;
  /** The newest comment's plain words, when they say something new. */
  latest?: string;
  /** Raw text kept out of the card: the newest comment when it isn't plain, for the technical details. */
  technical?: string;
  /** The open blocker an answer must still match, and when it started; absent when the task's detail couldn't be read. */
  block?: { event: number; options: string[]; at?: number | null };
  createdAt: number | null;
};

export type BlockedTasks = { items: BlockedTask[]; more: number; error?: string };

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
      createdAt: task.createdAt, ...blockerText(detail, reason, task.failure),
      ...(campaign && { campaign }), ...(detail?.block && { block: detail.block }),
    };
  }));
  const unread = boards.filter(({ unavailable }) => unavailable).map(({ name }) => name);
  return {
    items, more: Math.max(0, blocked.length - shown),
    ...(unread.length && { error: `Couldn’t read ${unread.join(", ")}, so blocked tasks may be missing.` }),
  };
}
