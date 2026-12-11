/** Reads oma-agent's onboarding board with the workspace records it fills, and confirms the first stage. */

import { z } from "zod";

import {
  brandFinding, marketFinding, playbookFinding, postsFinding, searchFinding,
  type CampaignPreview, type Finding, type FindingStep, type PostPreview, type SearchFoundation,
} from "@/lib/onboarding-findings";
import { agentRole, onboardingView, phaseHome, siteLabel, type OnboardingView, type ResearchActivity } from "@/lib/onboarding-progress";
import { AgentChatError, getAgentRunProgress } from "./agent-chat";
import {
  loadAgentWorkspace, loadBrandDocument, workspaceId, workspaceRequest, WorkspaceRequestError, type AgentWorkspace,
} from "./agent-workspace";
import { readProjectSetup } from "./project-setup";

const card = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  status: z.string().max(40),
  startedAt: z.number().int().positive().nullable(),
  completedAt: z.number().int().positive().nullable(),
  failure: z.string().max(500),
  blockReason: z.string().max(1000),
});
const activity = z.object({
  items: z.array(z.object({
    id: z.string().max(80), at: z.number().positive(), card: z.string().max(64),
    kind: z.enum(["page", "search", "file", "image", "step"]), text: z.string().max(200),
  })).max(100),
  totals: z.object({ pages: z.number().int().nonnegative(), searches: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(), images: z.number().int().nonnegative() }),
});
const posts = z.object({
  posts: z.array(z.object({
    platform: z.string().regex(/^[a-z]{1,20}$/), id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    url: z.string().max(500), title: z.string().max(200),
    likes: z.number().int().nonnegative().nullable(), comments: z.number().int().nonnegative().nullable(),
    views: z.number().int().nonnegative().nullable(), winner: z.boolean(),
    media: z.string().regex(/^media-\d{1,2}\.(?:jpe?g|png|webp)$/).nullable(),
  })).max(24),
});
const searchRecord = z.object({
  foundation: z.object({
    asOf: z.string().max(20),
    maturity: z.enum(["new", "growing", "established", ""]),
    hosts: z.array(z.object({ host: z.string().max(253), searchConsole: z.string().max(20) })).max(12),
    pages: z.array(z.object({ type: z.string().max(20), count: z.number().int().nonnegative().nullable() })).max(24),
    keywordSource: z.string().max(20),
    keywords: z.array(z.object({ name: z.string().max(160), intent: z.string().max(20), seeds: z.array(z.string().max(80)).max(3) })).max(12),
    competitors: z.array(z.string().max(253)).max(12),
    gaps: z.array(z.string().max(300)).max(6),
  }).nullable(),
});
const board = z.object({
  state: z.enum(["missing", "ready"]), cards: z.array(card).max(200), campaignIds: z.array(workspaceId).max(5),
  confirmed: z.boolean(), provisioningComplete: z.boolean(), provisioningFailed: z.boolean(),
});
const pausedConfirmation = board.extend({ confirmed: z.literal(true), startCampaigns: z.literal(false) });

/**
 * While the board is missing, the run that received the link tells why:
 * still starting, asking the user something, stopped, or finished without starting the board.
 */
export type SetupRun = "active" | "question" | "stopped" | "finished";

export type OnboardingProgress = OnboardingView & {
  site: string; brandName: string | null; setupRun: SetupRun;
  /** Previews of what the finished steps saved, through the playbook and campaign drafts. Only the progress screen reads them. */
  findings?: Finding[];
  /** The research workers' recent actions and running totals. Only the progress screen reads them. */
  activity?: ResearchActivity;
};

const setupRunStates: Record<string, SetupRun> = {
  waiting_for_answer: "question", waiting_for_approval: "question",
  failed: "stopped", cancelled: "stopped", unavailable: "stopped", completed: "finished",
};

async function setupRunState(userId: string): Promise<SetupRun> {
  const delivery = readProjectSetup(userId)?.delivery;
  const handle = delivery?.runHandle;
  if (!handle || delivery.boardStarted) return "stopped";
  try {
    return setupRunStates[(await getAgentRunProgress(userId, handle, "default")).status] ?? "active";
  } catch (error) {
    if (error instanceof AgentChatError) return error.status === 404 ? "stopped" : "active";
    throw error;
  }
}

/** The submitted link, as the screens name it; a description stands for the business itself. */
export function onboardingSite(userId: string) {
  const setup = readProjectSetup(userId)?.setup;
  const link = setup?.status === "done" ? setup.websiteUrl ?? setup.githubUrl : null;
  return !link && setup?.status === "done" && (setup.description || setup.files?.length) ? "your business" : siteLabel(link);
}

/** The progress, with the workspace records it was read from for screens that show them. */
export async function readOnboarding(userId: string): Promise<{
  progress: OnboardingProgress; records: AgentWorkspace; campaignIds: string[];
}> {
  const [reply, workspace] = await Promise.all([workspaceRequest("/workspace/onboarding"), loadAgentWorkspace()]);
  const parsed = board.safeParse(reply);
  if (!parsed.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid onboarding board.");
  if (workspace.error || !workspace.records) {
    throw new WorkspaceRequestError(503, workspace.error ?? "Connect oma-agent to follow onboarding.");
  }
  const { state, ...snapshot } = parsed.data;
  const site = onboardingSite(userId);
  const setupRun = state === "missing" ? await setupRunState(userId) : "active";
  const brandName = snapshot.cards.some(({ key, status }) => key === "brand-core" && status === "done")
    ? workspace.records.brands[0]?.name.trim() || null : null;
  return { progress: { ...onboardingView({ board: state, ...snapshot }, site), site, brandName, setupRun },
    records: workspace.records, campaignIds: snapshot.campaignIds };
}

export async function readOnboardingProgress(userId: string): Promise<OnboardingProgress> {
  const { progress, records, campaignIds } = await readOnboarding(userId);
  if (progress.phase !== "researching" && progress.phase !== "review") return progress;
  const [findings, recent] = await Promise.all([researchFindings(userId, progress, records, campaignIds), researchActivity()]);
  return { ...progress, findings, activity: recent };
}

/** An agent without the activity route, or a failed read, leaves the screen with the board's milestones. */
async function researchActivity(): Promise<ResearchActivity | undefined> {
  try {
    const parsed = activity.safeParse(await workspaceRequest("/workspace/onboarding/activity"));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if (error instanceof WorkspaceRequestError) return undefined;
    throw error;
  }
}

/** Parsed documents by account, brand, document, and the step's start time, so polling reads each report once per attempt. */
const documentFindings = new Map<string, Promise<Finding | null>>();

function documentFinding(userId: string, brandId: string, docId: string, attempt: number | null, parse: (markdown: string) => Finding | null) {
  const key = `${userId}:${brandId}:${docId}:${attempt ?? ""}`;
  let finding = documentFindings.get(key);
  if (!finding) {
    finding = loadBrandDocument(brandId, docId).then(({ document }) => document ? parse(document.content) : null);
    // A failed read is tried again on the next poll.
    finding.then((value) => { if (!value) documentFindings.delete(key); }, () => documentFindings.delete(key));
    documentFindings.set(key, finding);
    if (documentFindings.size > 32) documentFindings.delete(documentFindings.keys().next().value!);
  }
  return finding;
}

/** The brand's collected posts, read once per attempt of the posts step. */
const postPreviews = new Map<string, Promise<PostPreview[]>>();

function readPostPreviews(userId: string, attempt: number | null) {
  const key = `${userId}:${attempt ?? ""}`;
  let previews = postPreviews.get(key);
  if (!previews) {
    previews = workspaceRequest("/workspace/onboarding/posts").then((reply) => {
      const parsed = posts.safeParse(reply);
      return parsed.success ? parsed.data.posts.map(({ platform, id, media, ...post }) => ({
        ...post, key: `${platform}/${id}`, platform,
        media: media ? `/api/onboarding/media/${platform}/${encodeURIComponent(id)}/${media}` : null,
      })) : [];
    });
    previews.then((value) => { if (!value.length) postPreviews.delete(key); }, () => postPreviews.delete(key));
    postPreviews.set(key, previews);
    if (postPreviews.size > 16) postPreviews.delete(postPreviews.keys().next().value!);
  }
  return previews;
}

const settle = <T,>(value: Promise<T> | T, fallback: T) => Promise.resolve(value).catch(() => fallback);

/** The search foundation's structured record, read once per attempt of the search step. */
const searchRecords = new Map<string, Promise<SearchFoundation | null>>();

function readSearchFoundation(userId: string, attempt: number | null) {
  const key = `${userId}:${attempt ?? ""}`;
  let record = searchRecords.get(key);
  if (!record) {
    record = workspaceRequest("/workspace/onboarding/search").then((reply) => searchRecord.safeParse(reply).data?.foundation ?? null);
    // A missing record, or an agent without the route, is asked again on the next poll.
    record.then((value) => { if (!value) searchRecords.delete(key); }, () => searchRecords.delete(key));
    searchRecords.set(key, record);
    if (searchRecords.size > 16) searchRecords.delete(searchRecords.keys().next().value!);
  }
  return record;
}

async function researchFindings(userId: string, progress: OnboardingProgress, records: AgentWorkspace, campaignIds: string[]): Promise<Finding[]> {
  const done = new Map(progress.steps.filter(({ state }) => state === "done").map((step) => [step.id, step]));
  const brand = records.brands[0];
  if (!brand) return [];
  const market = done.has("market") ? reportDocument(brand, "market") : undefined;
  const social = done.has("posts") ? reportDocument(brand, "posts") : undefined;
  const postsAttempt = done.get("posts")?.startedAt ?? null;
  const [marketFound, postsFound, previews, searchFound] = await Promise.all([
    settle(market ? documentFinding(userId, brand.id, market.id, done.get("market")!.startedAt, marketFinding) : null, null),
    settle(social ? documentFinding(userId, brand.id, social.id, postsAttempt, postsFinding) : null, null),
    settle(done.has("posts") ? readPostPreviews(userId, postsAttempt) : [], []),
    settle(done.has("search") ? readSearchFoundation(userId, done.get("search")!.startedAt) : null, null),
  ]);
  const postsCard = postsFound ?? (previews.length
    ? { step: "posts" as const, title: "Your social posts", summary: "", tags: [], groups: [] } : null);
  return [
    done.has("brand") ? brandFinding(brand) : null,
    postsCard && { ...postsCard, posts: previews },
    marketFound,
    done.has("search") ? searchFinding(searchFound, Boolean(reportDocument(brand, "search"))) : null,
    done.has("playbook") ? playbookFinding(playbookOf(records), done.has("campaigns") ? campaignPreviews(records, campaignIds) : []) : null,
  ].filter((finding): finding is Finding => finding !== null);
}

type SavedBrand = AgentWorkspace["brands"][number];

function playbookOf(records: AgentWorkspace) {
  const brand = records.brands[0];
  return records.playbooks.find(({ brandId }) => brandId === brand?.id) ?? records.playbooks[0];
}

/** The campaigns onboarding drafted, in board order, each with its lead agent first. */
function campaignPreviews(records: AgentWorkspace, campaignIds: string[]): CampaignPreview[] {
  const byId = new Map(records.campaigns.map((campaign) => [campaign.id, campaign]));
  return campaignIds.flatMap((id) => {
    const campaign = byId.get(id);
    if (!campaign) return [];
    const ids = [...campaign.agentIds.filter((agent) => agent === campaign.orchestrator),
      ...campaign.agentIds.filter((agent) => agent !== campaign.orchestrator)];
    return [{ id, name: campaign.name, description: campaign.description,
      team: ids.map((agent) => ({ role: agentRole(agent), lead: agent === campaign.orchestrator })),
      tools: (campaign.requiredIntegrations ?? []).map(({ name }) => name) }];
  });
}

/** The saved document behind a step's full report. */
function reportDocument(brand: SavedBrand, step: "market" | "search" | "posts") {
  return brand.documents?.find(({ title, path }) => step === "market" ? title === "Market report"
    : step === "search" ? title === "Search foundation" || path === "research/search.md" : path === "research/own/creatives.md");
}

/** The full report a finished step saved, as Markdown, or null when it isn't there yet. */
export async function readOnboardingReport(step: FindingStep): Promise<string | null> {
  const workspace = await loadAgentWorkspace();
  if (workspace.error || !workspace.records) throw new WorkspaceRequestError(503, workspace.error ?? "Connect oma-agent to read the report.");
  if (step === "playbook") return playbookOf(workspace.records)?.strategy.trim() || null;
  const brand = workspace.records.brands[0];
  if (!brand) return null;
  if (step === "brand") return brand.knowledge.trim() || null;
  const document = reportDocument(brand, step);
  if (!document) return null;
  const loaded = await loadBrandDocument(brand.id, document.id);
  return loaded.document?.content.trim() || null;
}

/** One collected post image, as bytes and media type. */
export async function readOnboardingPostMedia(platform: string, post: string, file: string) {
  const reply = z.object({ mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]), content: z.base64().max(9 * 1024 * 1024) })
    .safeParse(await workspaceRequest(`/workspace/onboarding/posts/${platform}/${post}/${file}`));
  if (!reply.success) throw new WorkspaceRequestError(502, "oma-agent returned an invalid post image.");
  return reply.data;
}

/** The screen for a user whose link was delivered: progress until they confirm the plan, then the dashboard. */
export async function onboardingHome(userId: string) {
  try {
    return phaseHome[(await readOnboarding(userId)).progress.phase];
  } catch (error) {
    // The progress screen explains a lost connection and keeps checking.
    if (error instanceof WorkspaceRequestError) return phaseHome.starting;
    throw error;
  }
}

/** Starts onboarding setup without starting the campaigns. */
export async function confirmOnboarding() {
  // Do not send an empty request: older agents interpret it as permission to start.
  const reply = await workspaceRequest("/workspace/onboarding/confirm", { startCampaigns: false }, "POST");
  if (!pausedConfirmation.safeParse(reply).success) {
    throw new WorkspaceRequestError(502, "oma-agent did not confirm paused campaign setup. Update the Agent and try again.");
  }
}

/** Sends the user's requested changes to the plan. oma-agent revises it before it can be confirmed. */
export async function requestOnboardingChanges(text: string) {
  await workspaceRequest("/workspace/onboarding/changes", { text }, "POST");
}

/** Gives the plan revision that is running more guidance. Its worker takes it in at the next step. */
export async function steerOnboardingChanges(text: string) {
  const reply = await workspaceRequest("/workspace/onboarding/steer", { text }, "POST");
  if (!z.object({ steered: z.literal(true) }).safeParse(reply).success) {
    throw new WorkspaceRequestError(502, "oma-agent did not confirm your guidance. Update the Agent and try again.");
  }
}
