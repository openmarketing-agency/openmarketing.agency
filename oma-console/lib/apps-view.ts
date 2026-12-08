import { appId, campaignId, type AppAction } from "./apps";

export function readAppsSelection(query: Record<string, string | string[] | undefined>) {
  const app = appId.safeParse(query.app).data;
  const campaign = campaignId.safeParse(query.campaign).data;
  const intent = app && (query.intent === "install" || query.intent === "start") ? query.intent : undefined;
  return {
    appId: app,
    intent,
    backHref: campaign ? `/campaigns/${campaign}?view=tools` : undefined,
    invalid: (query.app !== undefined && !app) || (query.campaign !== undefined && !campaign) || (query.intent !== undefined && !intent),
  };
}

export type AppsSelection = ReturnType<typeof readAppsSelection>;

export function appState(state: string) {
  switch (state) {
    case "healthy": return { label: "Healthy", tone: "healthy", open: true };
    case "running": return { label: "Running", tone: "healthy", open: true };
    case "degraded": return { label: "Degraded", tone: "warning", open: false };
    case "unhealthy": return { label: "Unhealthy", tone: "warning", open: false };
    case "failed": return { label: "Failed", tone: "warning", open: false };
    case "needs_human": return { label: "Needs attention", tone: "warning", open: false };
    case "starting": return { label: "Starting", tone: "warning", open: false };
    case "stopping": return { label: "Stopping", tone: "warning", open: false };
    case "stopped": return { label: "Stopped", tone: "neutral", open: false };
    default: return { label: "Status unknown", tone: "neutral", open: false };
  }
}

export function appCardActions(state: string): AppAction[] {
  if (["starting", "stopping"].includes(state)) return [];
  if (state === "stopped") return ["start", "remove"];
  if (["healthy", "running", "degraded", "unhealthy", "failed", "needs_human"].includes(state)) {
    return ["stop", "restart", "remove"];
  }
  return ["remove"];
}

/** The campaigns that use each app, by app id: those whose tools name it. An app no campaign names is missing. */
export function appUsage(campaigns: { name: string; requiredIntegrations?: { id: string }[] }[]) {
  const usage: Record<string, string[]> = {};
  for (const { name, requiredIntegrations } of campaigns) {
    for (const { id } of requiredIntegrations ?? []) (usage[id] ??= []).push(name);
  }
  return usage;
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** Who uses an app: the campaigns whose tools name it. */
export function usedBy(campaigns: string[]) {
  return campaigns.length ? `Used by ${list.format(campaigns)}` : "Not used by a campaign yet";
}
