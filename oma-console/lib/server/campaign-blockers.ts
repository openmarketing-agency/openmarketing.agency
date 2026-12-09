/** The tasks on a campaign's board that stopped and wait for someone, each with the reason its agent gave. */

import type { CampaignBlocker } from "../campaign-overview";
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

/** The newest comment's plain-language summary, or its words when it has none. */
function latestWord({ comments }: TaskDetail) {
  const last = comments.at(-1);
  return (last?.userSummary?.trim() || last?.body.trim() || "").slice(0, 600);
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
      const latest = detail && latestWord(detail);
      return { board: found.slug, id: task.id, title: task.title || "Untitled task", assignee: task.assignee, reason,
        ...(latest && latest !== reason && { latest }), ...(detail?.block && { block: detail.block }) };
    }));
    return { items, more: Math.max(0, blocked.length - shown) };
  } catch {
    return { items: [], more: 0, error: "Couldn’t load the blocked tasks. Refresh to try again." };
  }
}
