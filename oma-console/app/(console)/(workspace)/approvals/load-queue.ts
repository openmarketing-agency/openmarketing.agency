/** Loads the approvals queue for every accessible campaign, or one, and optionally one exact publication in it. */

import { listCampaignPublications, readCampaignPublication, type CampaignPublicationGroup } from "@/lib/server/agent-publications";
import { loadAgentWorkspace, WorkspaceRequestError } from "@/lib/server/agent-workspace";

export async function loadApprovalQueue({ campaign, before, publication }: {
  campaign?: string; before?: number; publication?: string;
}) {
  const { records, error } = await loadAgentWorkspace();
  const campaigns = records?.campaigns.filter(({ id }) => !campaign || id === campaign) ?? [];
  let missing = false;
  const groups = await Promise.all(campaigns.map(async ({ id, name }): Promise<CampaignPublicationGroup> => {
    try {
      const [{ publications, skipped, nextCursor }, exact] = await Promise.all([
        listCampaignPublications(id, before),
        publication ? readCampaignPublication(id, publication) : null,
      ]);
      // A linked publication older than the first page still opens, at the top of its campaign's list.
      const items = exact && !publications.some((item) => item.id === exact.id) ? [exact, ...publications] : publications;
      if (publication && !exact) missing = true;
      return { id, name, items, skipped, nextCursor };
    } catch (cause) {
      const unavailable = cause instanceof WorkspaceRequestError && cause.status === 404
        && cause.message === "Unknown workspace request.";
      return {
        id, name, items: [], skipped: 0,
        error: unavailable ? "Publication reviews require oma-agent 20." : "Couldn’t load publications for this campaign.",
      };
    }
  }));
  const notFound = !campaigns.length && campaign ? "Campaign not found."
    : missing ? "This approval link doesn’t match a publication in the campaign anymore." : undefined;
  return { groups, error: error ?? notFound };
}
