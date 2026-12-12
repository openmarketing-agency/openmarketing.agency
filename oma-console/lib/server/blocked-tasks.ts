/**
 * Every board's blocked tasks for Approvals, each with what it offers to answer and its campaign. The card leads with
 * plain words, the agent's summary of its question or why OMA stopped it, as the campaign's Overview does.
 */

import { blockedReason, type TaskBoard } from "../tasks";
import { blockerText, campaignBoard } from "./campaign-blockers";
import { readTaskPreviews, type TaskPreview } from "./task-previews";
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
  /** The question or step in the agent's own words, when it says more than the summary: a person step's instructions. */
  details?: string;
  /** Campaign previews the task links, read whole: a profile kit's fields and pictures, or another preview's files. */
  previews?: TaskPreview[];
  /** The open blocker an answer must still match, and when it started; absent when the task's detail couldn't be read. */
  block?: { event: number; options: string[]; at?: number | null };
  createdAt: number | null;
};

export type BlockedTasks = { items: BlockedTask[]; more: number; error?: string };

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

type Campaigns = { id: string; name: string; board: string }[];

/** Which campaign owns each board, by the board's key. */
function owners(boards: TaskBoard[], campaigns: Campaigns) {
  const owner = new Map<string, { id: string; name: string }>();
  for (const campaign of campaigns) {
    const found = campaignBoard(boards, campaign);
    if (found && !owner.has(found.slug)) owner.set(found.slug, { id: campaign.id, name: campaign.name });
  }
  return owner;
}

/** One blocked task as the card shows it: its plain words, its answers, and the previews it links. */
async function blockedTask(board: TaskBoard, task: TaskBoard["tasks"][number], campaign: { id: string; name: string } | undefined,
  read: typeof readWorkspaceTask, previews: typeof readTaskPreviews): Promise<BlockedTask> {
  const detail = await read(board.slug, task.id).catch(() => undefined);
  const reason = (detail && blockedReason({ blockReason: detail.blockReason, failure: task.failure }))
    || detail?.userSummary?.trim() || blockedReason({ blockReason: "", failure: task.failure });
  const text = blockerText(detail, reason, task.failure);
  // A person step's instructions are the agent's reason, which the card otherwise folds into its technical details.
  const details = !text.stopped && reason && squash(reason) !== squash(text.summary) ? reason : undefined;
  const linked = detail ? await previews([detail.blockReason, ...detail.comments.map(({ body }) => body), detail.body])
    .catch(() => []) : [];
  return {
    board: board.slug, boardName: board.name, id: task.id, title: task.title || "Untitled task", assignee: task.assignee,
    createdAt: task.createdAt, ...text, ...(details && { details }), ...(linked.length && { previews: linked }),
    ...(campaign && { campaign }), ...(detail?.block && { block: detail.block }),
  };
}

/** One task, as Approvals shows it, while it is still blocked; null once it isn't, or when it isn't on the board. */
export async function readBlockedTask(campaigns: Campaigns, boardKey: string, id: string, load = listWorkspaceTasks,
  read = readWorkspaceTask, previews = readTaskPreviews): Promise<BlockedTask | null> {
  const boards = await load();
  const board = boards.find(({ slug }) => slug === boardKey);
  const task = board?.tasks.find((item) => item.id === id && item.status === "blocked");
  return board && task ? blockedTask(board, task, owners(boards, campaigns).get(board.slug), read, previews) : null;
}

export async function readBlockedTasks(campaigns: Campaigns, load = listWorkspaceTasks,
  read = readWorkspaceTask, previews = readTaskPreviews): Promise<BlockedTasks> {
  let boards: TaskBoard[];
  try {
    boards = await load();
  } catch {
    return { items: [], more: 0, error: "Couldn’t load blocked tasks. Refresh to try again." };
  }
  const owner = owners(boards, campaigns);
  const blocked = boards.flatMap((board) => board.tasks.filter(({ status }) => status === "blocked").map((task) => ({ board, task })))
    .sort((a, b) => (a.task.createdAt ?? 0) - (b.task.createdAt ?? 0));
  const items = await Promise.all(blocked.slice(0, shown).map(({ board, task }) =>
    blockedTask(board, task, owner.get(board.slug), read, previews)));
  const unread = boards.filter(({ unavailable }) => unavailable).map(({ name }) => name);
  return {
    items, more: Math.max(0, blocked.length - shown),
    ...(unread.length && { error: `Couldn’t read ${unread.join(", ")}, so blocked tasks may be missing.` }),
  };
}
