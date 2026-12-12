/**
 * Loads the first session's real state for Home: the plan's campaigns, their tools and drafts, and the person's marks.
 * Also says which step is still open, for an empty page to point back to.
 */

import { draftLabels, waitingForYou } from "@/lib/campaign-overview";
import { unconnectedTools } from "@/lib/campaign-tools-view";
import {
  focusCampaign, openStep, reachApps, sessionDone, type FirstApproval, type FirstSessionState, type OpenStep, type ReachApp,
  type SessionCampaign, type ShortPublication,
} from "@/lib/first-session";
import { listCampaignPublications, loadPublicationCalendar, type CampaignPublication } from "@/lib/server/agent-publications";
import {
  loadAgentWorkspace, readCampaignToolConnections, refreshCampaignToolConnections, WorkspaceRequestError,
  type CampaignToolConnections, type SavedCampaign,
} from "@/lib/server/agent-workspace";
import { loadChannelSettings } from "@/lib/server/channels";
import { readOnboarding } from "@/lib/server/onboarding-progress";
import { readUserMarks, setUserMark } from "@/lib/server/user-marks";

const hour = 3_600_000;
const sent = new Set(["approved", "publishing", "published"]);
/** The mark that keeps the first session over once all five steps were done: `session` set to `done`. */
const sessionMark = "session";
const over = (marks: Record<string, string>) => marks[sessionMark] === "done";
/** Facts that don't reverse, kept the first time they're seen: a campaign has run, and the first approval. */
const startedMark = "started";
const approvalMark = "first-approval";

/** Where a campaign stands, as Home and the team lead's chat blocks show it. */
export function campaignState(campaign: SavedCampaign, settingUp: boolean): SessionCampaign["state"] {
  if (campaign.lifecycleState === "pausing") return "stopping";
  const installed = campaign.installationState === "installed";
  if (campaign.lifecycleState === "resumed" || (!campaign.lifecycleState && installed)) return "running";
  if (installed) return "ready";
  return campaign.installationState === "installing" || settingUp ? "setting-up" : "ready";
}

async function campaignTools(id: string, refresh: boolean): Promise<CampaignToolConnections | null> {
  const read = () => readCampaignToolConnections(id).catch(() => null);
  // Refreshing saves a toolkit that already works, as the campaign page does, so a connection made elsewhere shows.
  return refresh ? refreshCampaignToolConnections(id).catch(read) : read();
}

function shortPublication(campaignId: string, item: CampaignPublication): ShortPublication {
  return {
    id: item.id, campaignId, title: draftLabels(item).title, platform: item.platform, at: item.scheduledAt ?? null,
    status: item.status, sentAt: item.result?.publishedAt ?? null,
  };
}

/** The first approval as kept in its mark; it fell off the newest page of publications, so it went out long ago. */
function keptApproval(value: string | undefined): FirstApproval | null {
  if (!value) return null;
  try {
    const kept = JSON.parse(value) as Partial<FirstApproval>;
    if (typeof kept.id !== "string" || typeof kept.campaignId !== "string" || typeof kept.title !== "string") return null;
    return {
      id: kept.id, campaignId: kept.campaignId, title: kept.title, platform: String(kept.platform ?? ""), at: null,
      status: "published", sentAt: null, by: kept.by === "auto" ? "auto" : "person",
    };
  } catch {
    return null;
  }
}

/**
 * Reads the first session from the workspace. `refresh` also asks each campaign's tools for new connections, as Home
 * does; an empty page that only needs the open step skips that slower call.
 */
export async function readFirstSession(userId: string, { refresh = true } = {}): Promise<FirstSessionState> {
  const { progress, records: onboarding } = await readOnboarding(userId);
  const order = progress.campaignIds.length ? progress.campaignIds : onboarding.campaigns.map(({ id }) => id);
  const confirmed = progress.phase === "launching" || progress.phase === "saved";
  const settingUp = progress.phase === "launching";
  const now = Date.now();
  const [tools, lists, channels, calendar] = await Promise.all([
    Promise.all(order.map((id) => campaignTools(id, refresh))),
    // A list that can't be read is unknown, not empty: it shows no drafts, and kept facts stand.
    Promise.all(order.map((id) => listCampaignPublications(id).then(({ publications }) => publications).catch(() => null))),
    loadChannelSettings().catch(() => null),
    loadPublicationCalendar({ start: new Date(now - 24 * hour).toISOString(), end: new Date(now + 48 * hour).toISOString() })
      .catch(() => null),
  ]);
  // A tool refresh can save a connection, which gives its campaign a new revision. Read the campaigns after it, so
  // Start and the ground rules name the revision the workspace has now.
  const records = refresh ? (await loadAgentWorkspace()).records ?? onboarding : onboarding;
  const toolsOf = new Map(order.map((id, index) => [id, tools[index]]));
  const listOf = new Map(order.map((id, index) => [id, lists[index] ?? []]));
  const saved = order.flatMap((id) => records.campaigns.find((campaign) => campaign.id === id) ?? []);
  const campaigns = saved.map((campaign): SessionCampaign => {
    const status = toolsOf.get(campaign.id) ?? null;
    const missing = new Set(status ? unconnectedTools(status).map(({ id }) => id) : []);
    return {
      id: campaign.id, name: campaign.name, state: campaignState(campaign, settingUp),
      revision: campaign.configuration?.revision ?? null,
      mode: campaign.configuration?.mode ?? campaign.mode ?? "approve", replies: campaign.configuration?.replies ?? "approve",
      tools: status?.integrations?.map(({ id, name }) => ({ id, name, connected: !missing.has(id) })) ?? null,
    };
  });
  const marks = readUserMarks(userId);
  const waiting = saved.flatMap(({ id }) => waitingForYou(listOf.get(id) ?? []).map((item) => ({ campaignId: id, item })));
  const running = campaigns.some(({ state }) => state === "running" || state === "stopping");
  if (confirmed && running && !marks[startedMark]) setUserMark(userId, startedMark);
  // The campaign the person starts with, the one that can show a result fastest: its draft comes first.
  const focus = focusCampaign(campaigns)?.id;
  const first = [...waiting].sort((a, b) => Number(b.campaignId === focus) - Number(a.campaignId === focus));
  const apps = channels && Object.fromEntries(reachApps.map((app) => [app, channels.connections[app]?.state === "connected"])) as
    Record<ReachApp, boolean>;
  return {
    brand: progress.brandName ?? records.brands[0]?.name ?? null,
    confirmed,
    phase: progress.phase,
    finished: over(marks),
    setup: {
      steps: progress.launch.steps, running: settingUp && !progress.launch.problem, problem: progress.launch.problem,
    },
    campaigns,
    started: running || Boolean(marks[startedMark]),
    draft: first[0] ?? null,
    waiting: waiting.length,
    approved: firstApproval(userId, confirmed, marks, saved.map(({ id }) => ({ id, items: listOf.get(id) ?? [] }))),
    rules: { saved: marks.rules === "saved" },
    apps,
    tips: Object.keys(marks).flatMap((mark) => mark.startsWith("tip:") ? [mark.slice(4)] : []),
    today: (calendar?.publications ?? [])
      .filter((item): item is typeof item & { status: ShortPublication["status"] } => sent.has(item.status) && Boolean(item.at))
      .map((item) => ({
        id: item.id, campaignId: item.campaignId, title: item.title || item.excerpt.slice(0, 80), platform: item.platform, at: item.at,
        status: item.status, sentAt: item.status === "published" ? item.at : null,
      }))
      .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "")),
  };
}

/**
 * The first approval: the earliest the person gave, else the earliest that went out on its own because the ground
 * rules let it. Kept in a mark the first time it's seen, so it stays when it falls off the newest page of publications.
 */
function firstApproval(
  userId: string, confirmed: boolean, marks: Record<string, string>, lists: { id: string; items: CampaignPublication[] }[],
): FirstApproval | null {
  const out = lists.flatMap(({ id, items }) => items.filter(({ status }) => sent.has(status)).map((item) => ({ campaignId: id, item })));
  const kept = keptApproval(marks[approvalMark]);
  if (kept) {
    const fresh = out.find(({ campaignId, item }) => campaignId === kept.campaignId && item.id === kept.id);
    return fresh ? { ...shortPublication(fresh.campaignId, fresh.item), by: kept.by } : kept;
  }
  const when = ({ item }: (typeof out)[number]) => item.approval?.approvedAt ?? item.createdAt;
  const earliest = (items: typeof out) => [...items].sort((a, b) => when(a).localeCompare(when(b)))[0];
  const person = earliest(out.filter(({ item }) => item.approval && item.approval.source !== "automatic"));
  const found = person ?? earliest(out);
  if (!found) return null;
  const approval: FirstApproval = { ...shortPublication(found.campaignId, found.item), by: person ? "person" : "auto" };
  if (confirmed) {
    const { id, campaignId, title, platform, by } = approval;
    setUserMark(userId, approvalMark, JSON.stringify({ id, campaignId, title, platform, by }));
  }
  return approval;
}

/**
 * Keeps the first session over from the first time Home or an empty page sees all five steps done. From then on Home
 * keeps the day, and empty pages no longer load the session to find a step.
 */
export function markSessionDone(userId: string, state: FirstSessionState): FirstSessionState {
  if (state.finished || !sessionDone(state)) return state;
  setUserMark(userId, sessionMark, "done");
  return { ...state, finished: true };
}

/**
 * The first-session step an empty page points back to, or null when none is open. Past the first session this is one
 * small read; the session itself loads only while it is still open.
 */
export async function readOpenStep(userId: string): Promise<OpenStep | null> {
  if (over(readUserMarks(userId))) return null;
  let state: FirstSessionState;
  try {
    state = markSessionDone(userId, await readFirstSession(userId, { refresh: false }));
  } catch (problem) {
    // The step is only a pointer: when the workspace can't be read, the page shows without it.
    if (problem instanceof WorkspaceRequestError) return null;
    throw problem;
  }
  const step = openStep(state);
  return step && { key: step.key, label: step.label };
}
