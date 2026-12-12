/** Reads what the team lead's OMA blocks show in the chat: the campaigns, and the publications a week either side. */

import { replyWindowDays, type ReplyData } from "@/lib/reply-blocks";
import { AgentChatError } from "@/lib/server/agent-chat";
import { loadPublicationCalendar } from "@/lib/server/agent-publications";
import { loadAgentWorkspace } from "@/lib/server/agent-workspace";
import { campaignState } from "@/lib/server/first-session";

const day = 86_400_000;

export async function readReplyData(now = Date.now()): Promise<ReplyData> {
  const span = replyWindowDays * day;
  const [workspace, calendar] = await Promise.all([
    loadAgentWorkspace(),
    loadPublicationCalendar({ start: new Date(now - span).toISOString(), end: new Date(now + span).toISOString() }).catch(() => null),
  ]);
  if (!workspace.records || !calendar) throw new AgentChatError(502, "Couldn’t read your campaigns. Try again.");
  return {
    campaigns: workspace.records.campaigns.map((campaign) => ({ id: campaign.id, name: campaign.name, state: campaignState(campaign, false) })),
    publications: calendar.publications.map((item) => ({
      id: item.id, campaignId: item.campaignId, campaignName: item.campaignName, status: item.status, platform: item.platform,
      title: item.title || item.excerpt.slice(0, 120), at: item.at, url: item.url || null,
    })),
    unreadCampaigns: calendar.unavailableCampaigns,
    incomplete: calendar.truncated || calendar.skipped > 0,
  };
}
