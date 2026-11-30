/** Loads native publication previews and approves the reviewed revision through the private agent socket. */

import { z } from "zod";
import {
  approveWorkspacePublication, nativeCampaignPublication, publicationId, publicationRevision,
  workspaceId, workspaceRequest, WorkspaceRequestError,
} from "./agent-workspace";

function httpsLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? value ?? "" : "";
}

function wordpressLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
}

const publication = nativeCampaignPublication
  .refine((value) => (value.content.text.trim() || value.content.media?.length) && (value.kind !== "reply" || value.target))
  .transform(({ account, content, target, approval, result, ...value }) => ({
    id: value.id, revision: value.revision, status: value.status, platform: value.platform, kind: value.kind,
    awaitingPublisher: value.status === "approved" && value.task_id === null,
    account: { id: account.id, displayName: account.name ?? "", handle: account.handle ?? "", avatar: httpsLink(account.avatar_url) },
    content: { text: content.text, ...(content.title && { title: content.title }), media: (content.media ?? []).map(({ asset_id, kind, url, alt_text }) => ({
      assetId: asset_id, kind, url: httpsLink(url), alt: alt_text ?? "",
    })) },
    target: target ? { providerId: target.id, url: value.platform === "wordpress" ? wordpressLink(target.url) : httpsLink(target.url),
      text: target.text ?? "", author: target.name || target.author_name || target.author_handle || "" } : null,
    approval: approval ? { approvedBy: approval.by ?? "", approvedAt: approval.at, source: approval.source } : null,
    result: result && "provider_id" in result ? { providerId: result.provider_id,
      url: value.platform === "wordpress" ? wordpressLink(result.url) : httpsLink(result.url) } : null,
  }));

const cursor = z.number().int().positive();
const publicationList = z.object({
  campaign_id: workspaceId, publications: z.array(z.unknown()), next_cursor: cursor.nullish(),
});

export type CampaignPublication = z.infer<typeof publication>;
export type CampaignPublicationGroup = {
  id: string;
  name: string;
  items: CampaignPublication[];
  skipped: number;
  nextCursor?: number;
  error?: string;
};

export async function listCampaignPublications(campaignId: string, before?: number, limit?: number) {
  if (!workspaceId.safeParse(campaignId).success) throw new WorkspaceRequestError(404, "Campaign not found.");
  const query = cursor.safeParse(before);
  const path = "/workspace/campaigns/" + campaignId + "/publications";
  const params = new URLSearchParams();
  if (query.success) params.set("before", String(query.data));
  if (limit !== undefined) params.set("limit", String(z.number().int().min(1).max(50).parse(limit)));
  const result = publicationList.safeParse(await workspaceRequest(path + (params.size ? "?" + params : "")));
  if (!result.success || result.data.campaign_id !== campaignId) {
    throw new WorkspaceRequestError(502, "Couldn’t read the campaign’s publication previews.");
  }
  const publications: CampaignPublication[] = [];
  let skipped = 0;
  for (const item of result.data.publications) {
    const parsed = publication.safeParse(item);
    if (parsed.success) publications.push(parsed.data);
    else skipped++;
  }
  return { publications, skipped, nextCursor: result.data.next_cursor ?? undefined };
}

export async function approveCampaignPublication(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const reviewed = z.object({ revision: publicationRevision, approver: z.string().min(1).max(128) }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Review the current publication before approving.");
  return approveWorkspacePublication(campaignId, id, reviewed.data.revision, reviewed.data.approver);
}
