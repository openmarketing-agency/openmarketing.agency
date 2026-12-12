/**
 * Reads what the team lead's OMA blocks show in the chat: the campaigns, the publications a week either side, and the
 * tasks that wait for the person.
 */

import { replyWindowDays, type ReplyData, type ReplyTask } from "@/lib/reply-blocks";
import { taskGroup } from "@/lib/campaign-task-groups";
import { AgentChatError } from "@/lib/server/agent-chat";
import { loadPublicationCalendar } from "@/lib/server/agent-publications";
import { loadAgentWorkspace } from "@/lib/server/agent-workspace";
import { campaignBoard } from "@/lib/server/campaign-blockers";
import { campaignState } from "@/lib/server/first-session";
import { listWorkspaceTasks } from "@/lib/server/workspace-tasks";
import { maintenanceBoard } from "@/lib/incidents";

const day = 86_400_000;

export async function readReplyData(now = Date.now()): Promise<ReplyData> {
  const span = replyWindowDays * day;
  const [workspace, calendar, boards] = await Promise.all([
    loadAgentWorkspace(),
    loadPublicationCalendar({ start: new Date(now - span).toISOString(), end: new Date(now + span).toISOString() }).catch(() => null),
    listWorkspaceTasks().catch(() => null),
  ]);
  if (!workspace.records || !calendar) throw new AgentChatError(502, "Couldn’t read your campaigns. Try again.");
  const campaigns = workspace.records.campaigns;
  const owners = new Map(campaigns.flatMap((campaign) => {
    const board = boards && campaignBoard(boards, campaign);
    return board ? [[board.slug, campaign] as const] : [];
  }));
  const tasks: ReplyTask[] | null = boards && boards.filter(({ slug }) => slug !== maintenanceBoard).flatMap((board) => board.tasks
    .filter((task) => taskGroup(task.status) === "attention")
    .map((task) => {
      const owner = owners.get(board.slug);
      return {
        board: board.slug, id: task.id, title: task.title, campaignId: owner?.id ?? null, campaignName: owner?.name ?? board.name,
        blocked: task.status === "blocked",
      };
    }));
  return {
    campaigns: campaigns.map((campaign) => ({ id: campaign.id, name: campaign.name, state: campaignState(campaign, false) })),
    publications: calendar.publications.map((item) => ({
      id: item.id, campaignId: item.campaignId, campaignName: item.campaignName, status: item.status, platform: item.platform,
      title: item.title || item.excerpt.slice(0, 120), at: item.at, url: item.url || null,
    })),
    tasks,
    unreadCampaigns: calendar.unavailableCampaigns,
    incomplete: calendar.truncated || calendar.skipped > 0,
  };
}
