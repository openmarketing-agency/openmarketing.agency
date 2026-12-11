/** Loads native publication previews and approves the reviewed revision through the private agent socket. */

import { z } from "zod";
import {
  answerWorkspacePublication, approveWorkspacePublication, campaignMode, deleteWorkspacePublication, editWorkspacePublication, mutateWorkspacePublication, nativeCampaignPublication, publicationId, publicationRevision,
  publicationScheduleTimestamp, publicationScheduleVersion,
  workspaceId, workspaceRequest, WorkspaceRequestError,
} from "./agent-workspace";
import { previewToken } from "./previews";

const skipReasons = { paid_only: "paid", sign_in_only: "sign_in", site_broken: "broken", captcha_only: "captcha" } as const;

function httpsLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? value ?? "" : "";
}

function cmsLink(value: string | undefined) {
  const url = URL.parse(value ?? "");
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
}

/** What a reply can answer. */
export const replyTargets = ["post", "comment", "message", "review"] as const;
export type ReplyTarget = (typeof replyTargets)[number];

/** A handle without its "@", as the platform's own page would print it after one. */
function handleOf(value: string | undefined) {
  return (value ?? "").trim().replace(/^@/, "");
}

/** A time the agent read off the platform, kept only when it is one. */
function instant(value: string | undefined) {
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

/** Directory listings and product launches share the directory delivery path and its Approvals states. */
export const submissionKinds = new Set(["directory-listing", "product-launch"]);

function reviewAccount(account: { id: string; name?: string; handle?: string; avatar_url?: string }) {
  return { id: account.id, displayName: account.name ?? "", handle: account.handle ?? "", avatar: httpsLink(account.avatar_url) };
}

const publication = nativeCampaignPublication
  .refine((value) => (value.content.text.trim() || value.content.media?.length) && (value.kind !== "reply" || value.target)
    && (value.account || (value.account_choice === "choose" && value.account_options?.length)))
  .transform(({ account, account_options, account_choice, content, target, approval, result, ...value }) => ({
    id: value.id, revision: value.revision, status: value.status, platform: value.platform, kind: value.kind,
    ...(value.directory_state && { directoryState: value.directory_state }),
    ...(value.directory_detail && { directoryDetail: value.directory_detail }),
    ...(value.directory_sent_at && { directorySentAt: value.directory_sent_at }),
    ...(value.directory_next_check_at && { directoryNextCheckAt: value.directory_next_check_at }),
    ...(value.directory_terms_url && { directoryTermsUrl: value.directory_terms_url }),
    ...(value.kind === "product-launch" && httpsLink(value.launch_url ?? (result && "url" in result ? result.url : undefined))
      && { launchUrl: httpsLink(value.launch_url ?? (result && "url" in result ? result.url : undefined)) }),
    ...(value.kind === "product-launch" && value.launch_date && { launchDate: value.launch_date }),
    ...(submissionKinds.has(value.kind) && result && "error" in result
      && !["already_listed", "needs_input", "account_password", "paid_only", "sign_in_only", "site_broken", "captcha_only"].includes(result.next_step ?? "")
      && { directoryIssue: result.error }),
    // OMA does not list here: a paid-only listing (asked about once the free ones are done), Google/GitHub sign-in only,
    // or a directory whose own form fails.
    ...(submissionKinds.has(value.kind) && result && "error" in result
      && result.next_step && result.next_step in skipReasons && {
      skipped: { reason: skipReasons[result.next_step as keyof typeof skipReasons], message: result.error } }),
    // The directory has an account OMA can't open: the reviewer enters its password or lets OMA reset it.
    ...(submissionKinds.has(value.kind) && value.status === "failed" && result && "error" in result
      && result.next_step === "account_password" && { needsPassword: { message: result.error } }),
    // The listing form asks for brand details nobody has given yet: the reviewer answers and OMA queues it again.
    ...(submissionKinds.has(value.kind) && value.status === "failed" && result && "error" in result
      && result.next_step === "needs_input" && result.questions?.length && {
      needsInput: { message: result.error, questions: result.questions } }),
    // The directory already holds this product: OMA skipped it, so show where instead of a failure.
    ...(submissionKinds.has(value.kind) && result && "error" in result && result.next_step === "already_listed" && {
      alreadyListed: { message: result.error, url: httpsLink(result.error.match(/https:\/\/\S+?(?=\.?(?:\s|$))/)?.[0]) } }),
    ...(value.directory_captcha && { directoryCaptcha: value.directory_captcha }),
    // The publisher keeps a tab open and waits for a person to solve a CAPTCHA in it.
    ...(value.status === "publishing" && value.person_step && !value.person_step.done_at && {
      personStep: { url: httpsLink(value.person_step.url) || value.person_step.url, reason: value.person_step.reason,
        askedAt: value.person_step.asked_at } }),
    awaitingPublisher: value.status === "approved" && value.task_id === null,
    createdAt: value.created_at,
    scheduledAt: value.scheduled_at ?? null, scheduleVersion: value.schedule_version ?? 0,
    scheduleEditable: value.schedule_editable ?? false, scheduledHold: value.scheduled_hold ?? false,
    canPostNow: value.can_post_now ?? false,
    account: account ? reviewAccount(account) : { id: "", displayName: "", handle: "", avatar: "" },
    accountChoice: account_choice ?? null,
    accountOptions: (account_options ?? []).map(reviewAccount),
    ...(value.delivery_waits && { platformWait: { waits: value.delivery_waits, reason: value.wait_reason ?? "" } }),
    ...(!submissionKinds.has(value.kind) && result && "error" in result && {
      deliveryIssue: { error: result.error, nextStep: result.next_step ?? null } }),
    content: { text: content.text, ...(content.title && { title: content.title }), media: (content.media ?? []).map(({ asset_id, kind, url, alt_text, preview }) => ({
      assetId: asset_id, kind, url: httpsLink(url), alt: alt_text ?? "", ...(preview && { preview }),
    })) },
    target: target ? { providerId: target.id, url: value.platform === "wordpress" ? cmsLink(target.url) : httpsLink(target.url),
      text: target.text ?? "", author: target.name || target.author_name || target.author_handle || "",
      authorName: target.author_name?.trim() ?? "", handle: handleOf(target.author_handle), avatar: httpsLink(target.author_avatar_url),
      title: target.title?.trim() ?? "", community: target.community?.trim() ?? "", postedAt: instant(target.posted_at),
      stats: target.stats ?? {},
      // For a reply to a comment: the post that the comment is under.
      parent: target.parent ? { providerId: target.parent.id ?? "", url: httpsLink(target.parent.url), title: target.parent.title?.trim() ?? "",
        authorName: target.parent.author_name?.trim() ?? "", handle: handleOf(target.parent.author_handle),
        text: target.parent.text ?? "", postedAt: instant(target.parent.posted_at), stats: target.parent.stats ?? {} } : null } : null,
    // What a reply answers (a post, a comment, a chat message or a review), as its writer said or OMA read from its link.
    answers: replyTargets.find((kind) => kind === (value.target_type ?? target?.type)) ?? null,
    /** Why the writer wrote it this way, and what they made sure of, for the reviewer. */
    rationale: value.rationale?.trim() ?? "",
    checks: (value.checks ?? []).map((check) => check.trim()).filter(Boolean).slice(0, 6),
    /** The campaign agent that wrote this revision, such as "demo__responder"; empty from an older oma-agent. */
    author: value.author ?? "",
    approval: approval ? { approvedBy: approval.by ?? "", approvedAt: approval.at, source: approval.source } : null,
    result: result && "provider_id" in result ? { providerId: result.provider_id,
      url: ["wordpress", "ghost", "listmonk"].includes(value.platform) ? cmsLink(result.url) : httpsLink(result.url),
      publishedAt: result.published_at } : null,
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

const previewSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Media saved as a campaign preview file shows through a short-lived signed preview link; nothing is public yet. */
function withPreviewMedia(item: CampaignPublication, campaignId: string): CampaignPublication {
  if (!item.content.media.some((media) => "preview" in media)) return item;
  const media = item.content.media.map(({ preview, ...media }) => {
    if (!preview || media.url || !previewSlug.test(preview.name) || preview.file.split("/").some((part) => !part || part === ".." || part === ".")) return media;
    const path = preview.file.split("/").map(encodeURIComponent).join("/");
    return { ...media, url: `/preview-files/${previewToken(campaignId, preview.name, preview.version)}/${path}` };
  });
  return { ...item, content: { ...item.content, media } };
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
    if (parsed.success) publications.push(withPostNow(withPreviewMedia(parsed.data, campaignId), result.data.mode));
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
  return withPostNow(withPreviewMedia(found.data, campaignId), result.data.mode);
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

/** The publication schema's limits: a post's text and its title. */
export const editLimits = { text: 16000, title: 256 } as const;

export async function editCampaignPublication(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const edited = z.object({ revision: publicationRevision, approver: z.string().min(1).max(128),
    text: z.string().trim().min(1).max(editLimits.text), title: z.string().trim().max(editLimits.title).optional() }).safeParse(input);
  if (!edited.success) {
    throw new WorkspaceRequestError(422, `Write the post in at most ${editLimits.text.toLocaleString("en")} characters, and a title in at most ${editLimits.title}.`);
  }
  return editWorkspacePublication(campaignId, id, edited.data);
}

export async function answerCampaignPublication(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const answered = z.object({ revision: publicationRevision, approver: z.string().min(1).max(128),
    answers: z.record(z.string().min(1).max(160), z.string().trim().min(1).max(1000)) }).safeParse(input);
  if (!answered.success || !Object.keys(answered.data.answers).length) {
    throw new WorkspaceRequestError(422, "Answer every question, in at most 1000 characters each.");
  }
  return answerWorkspacePublication(campaignId, id, answered.data);
}

const listingAccount = z.object({
  publication_id: publicationId, platform: z.string(), needs_password: z.boolean(),
  account: z.object({
    email: z.string(), password: z.string(), origin: z.enum(["oma", "you", "oma-reset"]),
    created_at: z.number().nullable().optional(), signed_in: z.boolean(), reset_pending: z.boolean(),
  }).nullable(),
});
export type ListingAccount = z.infer<typeof listingAccount>;

function accountPath(campaignId: string, id: string) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  return `/workspace/campaigns/${campaignId}/publications/${id}/account`;
}

/** The sign-in OMA keeps for a directory listing, password included, for the reviewer to save. */
export async function readListingAccount(campaignId: string, id: string) {
  const result = listingAccount.safeParse(await workspaceRequest(accountPath(campaignId, id)));
  if (!result.success || result.data.publication_id !== id) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid listing account.");
  }
  return result.data;
}

/** The reviewer's password for a directory account OMA can't open, or their choice to reset it through the inbox. */
export async function answerListingAccount(campaignId: string, id: string, input: unknown) {
  const answered = z.union([
    z.object({ revision: publicationRevision, approver: z.string().min(1).max(128),
      password: z.string().min(1).max(256).refine((value) => value === value.trim(), "No spaces at either end.") }).strict(),
    z.object({ revision: publicationRevision, approver: z.string().min(1).max(128), reset: z.literal(true) }).strict(),
  ]).safeParse(input);
  if (!answered.success) throw new WorkspaceRequestError(422, "Enter the password, or choose a reset.");
  const result = nativeCampaignPublication.safeParse(await workspaceRequest(accountPath(campaignId, id), answered.data, "POST"));
  if (!result.success) throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication.");
  return result.data;
}

export async function finishCampaignPersonStep(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const done = z.object({ revision: publicationRevision, approver: z.string().min(1).max(128) }).safeParse(input);
  if (!done.success) throw new WorkspaceRequestError(422, "Refresh and try again.");
  return mutateWorkspacePublication(campaignId, id, "person-done", done.data);
}

/** The reviewer's no: the publication is deleted, so it never goes out. Only before the publisher has claimed it. */
export async function deleteCampaignPublication(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const reviewed = z.object({ revision: publicationRevision, approver: z.string().min(1).max(128) }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Refresh and try again.");
  return deleteWorkspacePublication(campaignId, id, reviewed.data);
}

const reviewedSchedule = z.object({ revision: publicationRevision, schedule_version: publicationScheduleVersion,
  status: z.enum(["pending_approval", "approved"]) });
// A draft's release time can move too; it may not name its destination yet, so only its timing is checked.
const scheduleUpdate = z.object({ id: publicationId, revision: publicationRevision,
  status: z.enum(["draft", "pending_approval", "approved"]), scheduled_at: publicationScheduleTimestamp.nullish(),
  schedule_version: publicationScheduleVersion });

export async function changeCampaignPublicationSchedule(campaignId: string, id: string, input: unknown) {
  if (!workspaceId.safeParse(campaignId).success || !publicationId.safeParse(id).success) {
    throw new WorkspaceRequestError(404, "Publication not found.");
  }
  const reviewed = reviewedSchedule.extend({ status: z.enum(["draft", "pending_approval", "approved"]),
    scheduled_at: publicationScheduleTimestamp }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Choose a valid release time and try again.");
  const path = `/workspace/campaigns/${campaignId}/publications/${id}/schedule`;
  const result = scheduleUpdate.safeParse(await workspaceRequest(path, reviewed.data, "POST"));
  if (!result.success || result.data.id !== id || result.data.revision !== reviewed.data.revision
    || result.data.schedule_version !== reviewed.data.schedule_version + 1) {
    throw new WorkspaceRequestError(502, "The agent workspace returned an invalid publication update.");
  }
  return result.data;
}

export async function postCampaignPublicationNow(campaignId: string, id: string, input: unknown) {
  const reviewed = reviewedSchedule.extend({ approver: z.string().min(1).max(128) }).safeParse(input);
  if (!reviewed.success) throw new WorkspaceRequestError(422, "Refresh and review the publication before posting now.");
  return mutateWorkspacePublication(campaignId, id, "post-now", reviewed.data);
}

const calendarItem = z.object({
  campaign_id: workspaceId, campaign_name: z.string(), id: publicationId, revision: publicationRevision,
  status: z.enum(["draft", "pending_approval", "approved", "publishing", "published", "failed"]),
  kind: z.enum(["post", "reply", "directory-listing", "product-launch", "pull-request"]), platform: z.string().nullish(),
  account: z.object({ id: z.string(), name: z.string().optional(), handle: z.string().optional() }).nullish(),
  title: z.string().nullish(), excerpt: z.string(), media_count: z.number().int().nonnegative(),
  approval_source: z.enum(["human", "automatic"]).nullish(), url: z.string().nullish(), error: z.string().nullish(),
  scheduled_at: publicationScheduleTimestamp.nullish(), schedule_version: publicationScheduleVersion,
  schedule_editable: z.boolean(), calendar_at: z.iso.datetime({ offset: true }).nullable(),
  calendar_basis: z.enum(["scheduled", "published", "unscheduled"]),
}).transform((item) => ({
  campaignId: item.campaign_id, campaignName: item.campaign_name, id: item.id, revision: item.revision,
  status: item.status, kind: item.kind, platform: item.platform ?? "",
  account: item.account ? item.account.name || item.account.handle || item.account.id : "",
  title: item.title ?? "", excerpt: item.excerpt, mediaCount: item.media_count,
  approvalSource: item.approval_source ?? null, url: cmsLink(item.url ?? undefined), error: item.error ?? "",
  scheduledAt: item.scheduled_at ?? null, scheduleVersion: item.schedule_version, scheduleEditable: item.schedule_editable,
  at: item.calendar_at, basis: item.calendar_basis,
}));
const calendarPage = z.object({
  start: z.string(), end: z.string(), publications: z.array(z.unknown()), truncated: z.boolean(),
  unavailable_campaigns: z.array(z.string()),
});

export type CalendarPublication = z.infer<typeof calendarItem>;
export type PublicationCalendar = {
  publications: CalendarPublication[]; skipped: number; truncated: boolean; unavailableCampaigns: string[];
};

/** Every saved publication between start and end, by when it goes (or went) live, plus open ones with no time yet. */
export async function loadPublicationCalendar(range: { start: string; end: string; campaign?: string }): Promise<PublicationCalendar> {
  const query = z.object({ start: publicationScheduleTimestamp, end: publicationScheduleTimestamp,
    campaign: workspaceId.optional() }).safeParse(range);
  if (!query.success) throw new WorkspaceRequestError(422, "Choose a valid calendar range.");
  const params = new URLSearchParams({ start: query.data.start, end: query.data.end });
  if (query.data.campaign) params.set("campaign", query.data.campaign);
  const page = calendarPage.safeParse(await workspaceRequest("/workspace/calendar?" + params));
  if (!page.success) throw new WorkspaceRequestError(502, "Couldn’t read the publication calendar.");
  const publications: CalendarPublication[] = [];
  let skipped = 0;
  for (const item of page.data.publications) {
    const parsed = calendarItem.safeParse(item);
    if (parsed.success) publications.push(parsed.data);
    else skipped++;
  }
  return { publications, skipped, truncated: page.data.truncated, unavailableCampaigns: page.data.unavailable_campaigns };
}
