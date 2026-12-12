/**
 * The first session: what Home shows right after the plan is confirmed. The team lead walks the person through what
 * only they can do (connect accounts, set the ground rules, approve the first draft) while the campaigns are set up.
 * Everything here reads real workspace state; the server loads it in `lib/server/first-session.ts`.
 */

import type { CampaignPublication } from "@/lib/server/agent-publications";
import type { OnboardingPhase, StepState } from "@/lib/onboarding-progress";

export type SessionTool = { id: string; name: string; connected: boolean };

export type SessionCampaign = {
  id: string;
  name: string;
  /** setting-up: the second stage hasn't set it up yet. ready: set up and paused. */
  state: "setting-up" | "ready" | "running" | "stopping";
  /** The configuration revision a start or a mode change must name; null while the campaign has none yet. */
  revision: string | null;
  mode: "approve" | "control" | "yolo";
  replies: "approve" | "auto";
  /** Null when the console couldn't read its tools. */
  tools: SessionTool[] | null;
};

export type SetupStep = { key: string; label: string; state: StepState; campaignId?: string };

/** The chat apps where the person can also talk to their team lead, once connected to OMA. */
export const reachApps = ["telegram", "slack", "whatsapp", "discord"] as const;
export type ReachApp = (typeof reachApps)[number];
export const reachNames: Record<ReachApp, string> = { telegram: "Telegram", slack: "Slack", whatsapp: "WhatsApp", discord: "Discord" };

/** A publication as Home names it, with when it goes or went out. */
export type ShortPublication = {
  id: string;
  campaignId: string;
  title: string;
  platform: string;
  /** When it is planned to go out; null for as soon as it is approved. */
  at: string | null;
  status: CampaignPublication["status"];
  /** When it went out, once it has. */
  sentAt: string | null;
};

/** The first publication approved: by the person, or on its own because the ground rules let it go out unasked. */
export type FirstApproval = ShortPublication & { by: "person" | "auto" };

export type FirstSessionState = {
  /** What the person's brand is called, for "Your plan for Presenton". */
  brand: string | null;
  /** The plan was confirmed: the session has started. */
  confirmed: boolean;
  /** Where onboarding stands, so Home can send someone who hasn't confirmed a plan back to their step. */
  phase: OnboardingPhase;
  /**
   * All five steps were done once. Home keeps the day from then on, even if a step opens again, such as when every
   * campaign is paused, and empty pages stop pointing back to it.
   */
  finished: boolean;
  /** The second stage: its steps while it sets the campaigns up, and what stopped it. */
  setup: { steps: SetupStep[]; running: boolean; problem: string };
  campaigns: SessionCampaign[];
  /** A campaign has run at least once. Pausing it later doesn't undo the Connect step. */
  started: boolean;
  /** The draft waiting first for the person, in the campaign they're starting with when it has one. */
  draft: { campaignId: string; item: CampaignPublication } | null;
  /** How many drafts wait for the person in all. */
  waiting: number;
  /**
   * The first publication approved, or null until one is. Kept once seen, so a later failed read, or a history longer
   * than one page, can't undo the last step.
   */
  approved: FirstApproval | null;
  rules: { saved: boolean };
  /** Which chat apps are connected to OMA, where the person can talk to the team lead too; null when unreadable. */
  apps: Record<ReachApp, boolean> | null;
  /** Tips the person has closed or outgrown. Each shows once. */
  tips: string[];
  /** What goes out today, in time order. */
  today: ShortPublication[];
};

/** Each tip, by the name it's saved under once seen. */
export const tips = { approving: "approving" } as const;
export type TipName = keyof typeof tips;

export function unconnected(campaign: SessionCampaign) {
  return campaign.tools?.filter(({ connected }) => !connected) ?? [];
}

/** Every tool is connected, so nothing stops the campaign from starting. */
export function connected(campaign: SessionCampaign) {
  return campaign.tools !== null && unconnected(campaign).length === 0;
}

/**
 * The campaign that can show a result fastest, which the person starts with: one already running, else the one with
 * the fewest tools left to connect. The plan's order breaks ties, so the choice stays put while nothing changes.
 */
export function focusCampaign(campaigns: SessionCampaign[]): SessionCampaign | null {
  const running = campaigns.find(({ state }) => state === "running");
  if (running) return running;
  const missing = (campaign: SessionCampaign) => campaign.tools === null ? Infinity : unconnected(campaign).length;
  return campaigns.reduce<SessionCampaign | null>((best, campaign) => !best || missing(campaign) < missing(best) ? campaign : best, null);
}

/** What needs the person's OK. Control mode holds everything for the person too, so it reads as "all". */
export type ApprovalLevel = "all" | "big" | "none";
export const approvalModes: Record<ApprovalLevel, { mode: SessionCampaign["mode"]; replies?: SessionCampaign["replies"] }> = {
  all: { mode: "approve", replies: "approve" },
  big: { mode: "approve", replies: "auto" },
  none: { mode: "yolo" },
};

export function approvalLevel(campaign: Pick<SessionCampaign, "mode" | "replies">): ApprovalLevel {
  if (campaign.mode === "yolo") return "none";
  return campaign.mode === "approve" && campaign.replies === "auto" ? "big" : "all";
}

/** The level every campaign shares, or "all", the careful choice, when they differ. */
export function sharedApprovalLevel(campaigns: Pick<SessionCampaign, "mode" | "replies">[]): ApprovalLevel {
  const levels = new Set(campaigns.map(approvalLevel));
  return levels.size === 1 ? [...levels][0] : "all";
}

export type ChecklistKey = "plan" | "setup" | "connect" | "rules" | "draft";
export type ChecklistItem = { key: ChecklistKey; label: string; detail: string; state: "done" | "running" | "now" | "next" };

const plural = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;

/** The "Getting started" list: five things, each done only when the workspace says so. */
export function checklist(state: FirstSessionState): ChecklistItem[] {
  const { campaigns } = state;
  const focus = focusCampaign(campaigns);
  const ready = campaigns.filter(({ state: s }) => s !== "setting-up").length;
  const setupDone = state.confirmed && campaigns.length > 0 && ready === campaigns.length && !state.setup.running;
  const tools = campaigns.flatMap(({ tools }) => tools ?? []);
  const linked = tools.filter(({ connected: on }) => on).length;
  // Done once a campaign has run: connecting is how it gets there, and Start is the last move of this step.
  const connectDone = state.started || campaigns.some(({ state: s }) => s === "running" || s === "stopping");
  const done: Record<ChecklistKey, boolean> = {
    plan: state.confirmed, setup: setupDone, connect: connectDone, rules: state.rules.saved, draft: state.approved !== null,
  };
  const items: Omit<ChecklistItem, "state">[] = [
    { key: "plan", label: "Confirm your plan", detail: "" },
    {
      key: "setup", label: setupDone ? "Campaigns set up" : "Campaigns being set up",
      detail: setupDone ? `${plural(campaigns.length, "campaign")}, paused until you start ${campaigns.length === 1 ? "it" : "them"}`
        : state.setup.problem ? "Setup needs a look" : `${ready} of ${campaigns.length} ready`,
    },
    {
      key: "connect", label: "Connect accounts",
      detail: !connectDone && focus && connected(focus) ? "Connected. Start it when you’re ready"
        : !tools.length ? "" : `${linked} of ${tools.length} connected${connectDone && linked < tools.length ? ", enough to start" : ""}`,
    },
    { key: "rules", label: "Set the ground rules", detail: done.rules ? "Saved" : "What needs your OK" },
    {
      key: "draft", label: "Approve your first draft",
      detail: done.draft ? "" : state.draft ? "It’s in the chat now" : focus?.state === "running" ? "Arrives in a few minutes" : "",
    },
  ];
  // Setup runs on its own; of the rest, the first one not done is the one to do now.
  const now = items.find(({ key }) => key !== "setup" && !done[key])?.key;
  return items.map((item) => ({
    ...item,
    state: done[item.key] ? "done" : item.key === "setup" && state.confirmed ? "running" : item.key === now ? "now" : "next",
  }));
}

/** All five are done, or were once: Home shows the day instead of the list. */
export function sessionDone(state: FirstSessionState) {
  return state.confirmed && (state.finished || checklist(state).every(({ state: item }) => item === "done"));
}

/** A first-session step that waits for the person, as an empty page names it. */
export type OpenStep = Pick<ChecklistItem, "key" | "label">;

/** The step to come back to from an empty page, such as Approvals before the first draft; none once the session is over. */
export function openStep(state: FirstSessionState) {
  if (!state.confirmed || state.finished) return null;
  return checklist(state).find(({ state: item }) => item === "now") ?? null;
}

/** What each level means, as Home's choice and its saved line say it. */
export const approvalOptions: Record<ApprovalLevel, { label: string; text: string; line: string }> = {
  all: { label: "Everything", text: "Nothing goes out until you approve it.", line: "Everything waits for your OK" },
  big: {
    label: "Only the bigger things", text: "Replies go out on their own. Posts, emails and pages wait for you.",
    line: "Replies go out on their own, and everything else waits for your OK",
  },
  none: { label: "Nothing", text: "The agents post on their own. You see it all in Calendar.", line: "Everything goes out without your OK" },
};

/** The ground rules in one line, as the team lead confirms them. */
export function rulesLine(level: ApprovalLevel) {
  return `Saved. ${approvalOptions[level].line}.`;
}

export type ThreadMessage = {
  id: string;
  /** Who posts it: the name shown, and the role its face is drawn from. */
  from: { name: string; role: string };
  paragraphs: string[];
  /** The blocks under the words, as a chat-library program. */
  program?: string;
  /** The checklist step it belongs to; "done" once all five are. Finished steps fold away under "Earlier". */
  step: ChecklistKey | "done";
};

const lead = { name: "Team lead", role: "lead" };
const quote = (value: string) => JSON.stringify(value);
const blocks = (...items: string[]) => `root = Blocks([${items.join(", ")}])`;
const them = (count: number) => count === 1 ? "it" : "them";

/**
 * The team lead's first-session messages, in order, from where the workspace stands: setting up, then the campaign
 * that can show a result fastest, the ground rules, and the first draft with the tip on approving. Each block names
 * campaigns and drafts by ID only; Home draws them from the workspace.
 */
export function firstSessionThread(state: FirstSessionState): ThreadMessage[] {
  if (!state.confirmed) return [];
  const steps = Object.fromEntries(checklist(state).map((item) => [item.key, item.state])) as Record<ChecklistKey, ChecklistItem["state"]>;
  const focus = focusCampaign(state.campaigns);
  const count = state.campaigns.length;
  const messages: ThreadMessage[] = [{
    id: "setup", from: lead, step: "setup",
    paragraphs: [steps.setup === "done"
      ? `Your ${plural(count, "campaign")} ${count === 1 ? "is" : "are"} set up. Nothing runs until you start ${them(count)}.`
      : `Your plan is confirmed. I’m setting up your ${plural(count, "campaign")} now. Nothing runs until you start ${them(count)}.`],
    program: blocks("SetupProgress()"),
  }];
  if (!focus) return messages;
  messages.push({
    id: "connect", from: lead, step: "connect",
    paragraphs: [
      "There are 3 things only you can do: connect your accounts, set a few ground rules, and approve your first draft.",
      "Let’s start with the campaign that can show you a result fastest.",
    ],
    program: blocks(`ConnectAccounts(${quote(focus.id)})`),
  });
  const others = state.campaigns.filter(({ id }) => id !== focus.id);
  if (others.length) {
    messages.push({
      id: "others", from: lead, step: "connect",
      paragraphs: [others.length === 1 ? "The other campaign can wait until you have a minute." : `The other ${others.length} can wait until you have a minute.`],
      program: blocks(`CampaignsWaiting([${others.map(({ id }) => quote(id)).join(", ")}])`),
    });
  }
  if (steps.connect === "done" || steps.setup === "done") {
    messages.push({
      id: "rules", from: lead, step: "rules",
      paragraphs: [focus.state === "running"
        ? `${focus.name} is running. While we wait for its first draft, let’s set the ground rules. I picked the careful option.`
        : "Next, the ground rules. I picked the careful option."],
      program: blocks(`GroundRules([SettingChoice("approvals"), SettingChoice("budget"), SettingChoice("reach")])`),
    });
  }
  const shown = state.approved ?? (state.draft && { campaignId: state.draft.campaignId, id: state.draft.item.id });
  if (shown) {
    messages.push({
      id: "draft", from: lead, step: "draft",
      paragraphs: [!state.approved
        ? "Here’s your first draft. Every draft reaches you like this: shown the way it will look, before anything goes out."
        : state.approved.by === "person" ? "Your first draft:"
        : state.approved.status === "published" ? "Your first draft went out on its own, as your ground rules allow:"
        : "Your first draft goes out on its own, as your ground rules allow:"],
      program: blocks(`DraftPreview(${quote(shown.campaignId)}, ${quote(shown.id)})`,
        ...(state.approved || state.tips.includes(tips.approving) ? [] : [`Tip(${quote(tips.approving)})`])),
    });
  } else if (focus.state === "running") {
    messages.push({
      id: "drafting", from: lead, step: "draft",
      paragraphs: ["The agents are at work. Your first draft shows up here as soon as it’s ready."],
    });
  }
  if (state.approved) {
    messages.push({
      id: "loop", from: lead, step: "draft",
      paragraphs: ["That’s the whole loop. Two places are worth knowing now that something is on its way:"],
      program: blocks(`PlaceMap(["calendar", "results"])`),
    });
  }
  if (Object.values(steps).every((step) => step === "done")) {
    const open = state.campaigns.filter(({ state: s }) => s !== "running");
    if (open.length) {
      messages.push({
        id: "open", from: lead, step: "done",
        paragraphs: ["You’re set up. A few things are still open. No rush, they wait for you."],
        program: blocks(`CampaignsWaiting([${open.map(({ id }) => quote(id)).join(", ")}])`),
      });
    }
    messages.push({
      id: "map", from: lead, step: "done",
      paragraphs: [open.length ? "And this is where everything lives, for when you want to look around:"
        : "You’re set up. This is where everything lives, for when you want to look around:"],
      program: blocks(`PlaceMap(["approvals", "calendar", "assets", "brand"])`),
    });
  }
  return messages;
}

