/** Loads native publication previews and approves the reviewed revision through the private agent socket. */

import { z } from "zod";
import {
  approveWorkspacePublication, campaignMode, mutateWorkspacePublication, nativeCampaignPublication, publicationId, publicationRevision,
  publicationScheduleTimestamp, publicationScheduleVersion,
  workspaceId, workspaceRequest, WorkspaceRequestError,
} from "./agent-workspace";
import { previewToken } from "./previews";

function httpsLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? value ?? "" : "";
}

function cmsLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
}

function reviewAccount(account: { id: string; name?: string; handle?: string; avatar_url?: string }) {
  return { id: account.id, displayName: account.name ?? "", handle: account.handle ?? "", avatar: httpsLink(account.avatar_url) };
}

const publication = nativeCampaignPublication
  .refine((value) => (value.content.text.trim() || value.content.media?.length) && (value.kind !== "reply" || value.target)
    && (value.account || (value.account_choice === "choose" && value.account_options?.length)))
  .transform(({ account, account_options, account_choice, content, target, approval, result, preview, ...value }) => ({
    preview: preview ? { name: preview.name, version: preview.version, src: "" } : null,
    id: value.id, revision: value.revision, status: value.status, platform: value.platform, kind: value.kind,
    ...(value.directory_state && { directoryState: value.directory_state }),
    ...(value.directory_terms_url && { directoryTermsUrl: value.directory_terms_url }),
    ...(value.kind === "directory-listing" && result && "error" in result && { directoryIssue: result.error }),
    awaitingPublisher: value.status === "approved" && value.task_id === null,
    scheduledAt: value.scheduled_at ?? null, scheduleVersion: value.schedule_version ?? 0,
    scheduleEditable: value.schedule_editable ?? false, scheduledHold: value.scheduled_hold ?? false,
    canPostNow: value.can_post_now ?? false,
    account: account ? reviewAccount(account) : { id: "", displayName: "", handle: "", avatar: "" },
    accountChoice: account_choice ?? null,
    accountOptions: (account_options ?? []).map(reviewAccount),
    ...(value.delivery_waits && { platformWait: { waits: value.delivery_waits, reason: value.wait_reason ?? "" } }),
    ...(value.kind !== "directory-listing" && result && "error" in result && {
      deliveryIssue: { error: result.error, nextStep: result.next_step ?? null } }),
    content: { text: content.text, ...(content.title && { title: content.title }), media: (content.media ?? []).map(({ asset_id, kind, url, alt_text }) => ({
      assetId: asset_id, kind, url: httpsLink(url), alt: alt_text ?? "",
    })) },
    target: target ? { providerId: target.id, url: value.platform === "wordpress" ? cmsLink(target.url) : httpsLink(target.url),
      text: target.text ?? "", author: target.name || target.author_name || target.author_handle || "" } : null,
    approval: approval ? { approvedBy: approval.by ?? "", approvedAt: approval.at, source: approval.source } : null,
    result: result && "provider_id" in result ? { providerId: result.provider_id,
      url: ["wordpress", "ghost", "listmonk"].includes(value.platform) ? cmsLink(result.url) : httpsLink(result.url) } : null,
  }));

const cursor = z.number().int().positive();
const publicationList = z.object({
  campaign_id: workspaceId, mode: campaignMode.optional(), publications: z.array(z.unknown()), next_cursor: cursor.nullish(),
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

/** The rendered asset beside the copy: a signed frame link to the exact version the draft names. */
function withPreview(item: CampaignPublication, campaignId: string) {
  if (item.preview) item.preview.src = `/preview-files/${previewToken(campaignId, item.preview.name, item.preview.version)}/`;
  return item;
}

/** A reviewer may post a pending publication at once only where its campaign waits for human approval. */
function withPostNow(item: CampaignPublication, mode: z.infer<typeof campaignMode> | undefined) {
  if (item.status === "pending_approval") item.canPostNow = item.scheduleEditable && (mode === "approve" || mode === "control")
    && item.accountChoice !== "choose";
  return item;
}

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
    if (parsed.success) publications.push(withPreview(withPostNow(parsed.data, result.data.mode), campaignId));
    else skipped++;
  }
  return { publications, skipped, nextCursor: result.data.next_cursor ?? undefined };
}

/** One publication with the same review details as the list, or null when the campaign has no such publication. */
export async function readCampaignPublication(campaignId: string, id: string) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) return null;
  const path = "/workspace/campaigns/" + campaignId + "/publications?" + new URLSearchParams({ id });
  const result = publicationList.safeParse(await workspaceRequest(path));
  if (!result.success || result.data.campaign_id !== campaignId) {
    throw new WorkspaceRequestError(502, "Couldn’t read the campaign’s publication previews.");
  }
  const parsed = result.data.publications.map((item) => publication.safeParse(item));
  const found = parsed.find((item) => item.success && item.data.id === id);
  if (!found?.success) return null;
  return withPreview(withPostNow(found.data, result.data.mode), campaignId);
}

export async function approveCampaignPublication(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const reviewed = z.object({ revision: publicationRevision, schedule_version: publicationScheduleVersion.optional(),
    approver: z.string().min(1).max(128), account_id: z.string().min(1).max(256).optional() }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Review the current publication before approving.");
  return approveWorkspacePublication(campaignId, id, reviewed.data.revision, reviewed.data.approver,
    reviewed.data.schedule_version, reviewed.data.account_id);
}

const reviewedSchedule = z.object({ revision: publicationRevision, schedule_version: publicationScheduleVersion,
  status: z.enum(["pending_approval", "approved"]) });

export async function changeCampaignPublicationSchedule(campaignId: string, id: string, input: unknown) {
  const reviewed = reviewedSchedule.extend({ scheduled_at: publicationScheduleTimestamp }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Choose a valid release time and try again.");
  return mutateWorkspacePublication(campaignId, id, "schedule", reviewed.data);
}

export async function postCampaignPublicationNow(campaignId: string, id: string, input: unknown) {
  const reviewed = reviewedSchedule.extend({ approver: z.string().min(1).max(128) }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Refresh and review the publication before posting now.");
  return mutateWorkspacePublication(campaignId, id, "post-now", reviewed.data);
}
