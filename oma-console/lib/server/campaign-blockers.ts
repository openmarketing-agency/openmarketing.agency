/** The tasks on a campaign's board that stopped and wait for someone, each with the reason its agent gave. */

import { isPlain, isRunFailure, type CampaignBlocker } from "../campaign-overview";
import { blockedReason, type TaskBoard, type TaskDetail } from "../tasks";
import { listWorkspaceTasks, readWorkspaceTask } from "./workspace-tasks";

/** At most this many are read in full; the rest are counted and open from Tasks. */
const shown = 8;

export type CampaignBlockers = { items: CampaignBlocker[]; more: number; error?: string };

/**
 * The campaign's board. A campaign saves its board by name, such as "Social & Community", the way the agent matches
 * it; the board's own key is `campaign-<id>`. The name decides when exactly one board has it, else the key.
 */
export function campaignBoard(boards: TaskBoard[], campaign: { id: string; board: string }) {
  const name = campaign.board.trim();
  const named = name ? boards.filter((board) => board.name === name || board.slug === name) : [];
  return named.length === 1 ? named[0] : boards.find((board) => board.slug === `campaign-${campaign.id}`);
}

function firstParagraph(body: string | undefined) {
  return body?.trim().split(/\n\s*\n/)[0]?.trim() ?? "";
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** Why OMA stopped a task that has no stop summary of its own, from its last run's error. */
function stoppedSummary(reason: string) {
  return /exited with code 1(?:30|43)\b|interrupted/i.test(reason)
    ? "Its run was stopped before it finished, for example by a restart, so OMA paused the task."
    : "Its runs kept failing, so OMA paused the task.";
}

/**
 * What a blocked task shows the reviewer. The plain words come first: the agent's summary of its question, or why
 * OMA stopped it. Worker errors, task ids and timestamps go to the technical details, never to the card's text.
 */
export function blockerText(detail: TaskDetail | undefined, reason: string, failure = "") {
  const stopped = Boolean(detail?.stopSummary?.trim()) || (!detail?.block?.options.length && isRunFailure(reason));
  // A stopped task's question, if any, is an old one that was answered: its last error says why it stopped.
  const error = stopped ? failure.trim() || reason : reason;
  const comments = detail?.comments ?? [];
  // kanban_block saves the question as a comment, with the agent's plain summary of it.
  const asked = stopped ? undefined : comments.findLast(({ body }) => squash(body).startsWith(squash(reason).slice(0, 200)));
  const summary = stopped ? detail?.stopSummary?.trim() || stoppedSummary(error)
    : [asked?.userSummary, reason, detail?.userSummary].map((text) => text?.trim() ?? "").find(isPlain)
      ?? "The agent needs an answer before it can continue.";
  const last = comments.at(-1);
  const newer = last && last !== asked ? last : undefined;
  const plain = newer?.userSummary?.trim();
  const latest = plain && isPlain(plain) && squash(plain) !== squash(summary) ? plain.slice(0, 600) : undefined;
  const technical = newer && !latest ? (plain || newer.body.trim()).slice(0, 600) : undefined;
  return { reason: error, summary, stopped, ...(latest && { latest }), ...(technical && { technical }) };
}

export async function readCampaignBlockers(campaign: { id: string; board: string }, load = listWorkspaceTasks,
  read = readWorkspaceTask): Promise<CampaignBlockers> {
  try {
    const found = campaignBoard(await load(), campaign);
    if (!found) return { items: [], more: 0 };
    if (found.unavailable) return { items: [], more: 0, error: "Couldn’t read the campaign’s board, so blocked tasks may be missing." };
    const blocked = found.tasks.filter(({ status }) => status === "blocked");
    const items = await Promise.all(blocked.slice(0, shown).map(async (task) => {
      const detail = await read(found.slug, task.id).catch(() => undefined);
      const reason = (detail && blockedReason({ blockReason: detail.blockReason, failure: task.failure }))
        || detail?.userSummary?.trim() || firstParagraph(detail?.body) || blockedReason({ blockReason: "", failure: task.failure });
      return { board: found.slug, id: task.id, title: task.title || "Untitled task", assignee: task.assignee,
        ...blockerText(detail, reason, task.failure), ...(detail?.block && { block: detail.block }) };
    }));
    return { items, more: Math.max(0, blocked.length - shown) };
  } catch {
    return { items: [], more: 0, error: "Couldn’t load the blocked tasks. Refresh to try again." };
  }
}
