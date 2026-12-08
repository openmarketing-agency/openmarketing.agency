/** The tasks on a campaign's board that stopped and wait for someone, each with the reason its agent gave. */

import type { CampaignBlocker } from "../campaign-overview";
import { selectTaskBoard, taskKey } from "../tasks";
import { listWorkspaceTasks, readWorkspaceTask } from "./workspace-tasks";

/** At most this many are read in full; the rest are counted and open from Tasks. */
const shown = 8;

export type CampaignBlockers = { items: CampaignBlocker[]; more: number; error?: string };

export async function readCampaignBlockers(board: string, load = listWorkspaceTasks, read = readWorkspaceTask): Promise<CampaignBlockers> {
  if (!taskKey.safeParse(board).success) return { items: [], more: 0 };
  try {
    const found = selectTaskBoard(await load(), board);
    if (!found) return { items: [], more: 0 };
    if (found.unavailable) return { items: [], more: 0, error: "Couldn’t read the campaign’s board, so blocked tasks may be missing." };
    const blocked = found.tasks.filter(({ status }) => status === "blocked");
    const items = await Promise.all(blocked.slice(0, shown).map(async (task) => {
      const detail = await read(board, task.id).catch(() => undefined);
      return { board, id: task.id, title: task.title || "Untitled task", assignee: task.assignee,
        reason: (detail?.blockReason || task.failure || "").trim() };
    }));
    return { items, more: Math.max(0, blocked.length - shown) };
  } catch {
    return { items: [], more: 0, error: "Couldn’t load the blocked tasks. Refresh to try again." };
  }
}
