import type { AppInventory } from "./apps";
import type { CampaignToolConnections, IntegrationBinding, ToolIntegration } from "./server/agent-workspace";

type Source = IntegrationBinding["source"] | "none";
export type ToolSourceSelection = { source: "" | Exclude<Source, "external-mcp"> }
  | { source: "external-mcp"; endpointId?: string };

export const toolSourceLabels = {
  "oma-managed": "OMA-managed (Local)", composio: "Composio", "external-mcp": "External MCP", none: "No connection",
} as const;

export function toolSourceOptions(row: ToolIntegration): { source: Source; enabled: boolean }[] {
  return [
    { source: "oma-managed", enabled: row.local && row.local_status !== "unsupported" },
    { source: "composio", enabled: Boolean(row.composio) },
    { source: "external-mcp", enabled: true },
    { source: "none", enabled: !row.explicit || row.binding !== null },
  ];
}

/** Show the registered name, but identify the choice by its existing ID. */
export function externalMcpChoices(row: ToolIntegration) {
  return row.external_endpoints.map(({ id, name }) => ({
    value: `external-mcp:${id}`, label: name, selection: { source: "external-mcp", endpointId: id } as const,
  }));
}

export const localReadiness = {
  unsupported: "No local connector available",
  unavailable: "Couldn’t verify the local app. Refresh connections or check Apps.",
  uninitialized: "Set up the apps runtime in Apps",
  missing: "Not installed",
  stopped: "Stopped",
  starting: "Starting · Refresh in a moment",
  unhealthy: "Unhealthy · Check the app in Apps",
  "no-url": "No reachable site URL · Check the app in Apps",
  replaced: "Saved installation is missing or replaced",
  "needs-setup": "Connection setup required",
  ready: "Ready to connect",
  connected: "Connected",
} as const;

type LocalBinding = Extract<IntegrationBinding, { source: "oma-managed" }>;
type LocalPreview = { state: keyof typeof localReadiness; replaced: boolean; url?: string; binding?: LocalBinding };

/** Workspace reports at most one installation for this catalog row. Fail closed on ambiguous inventory. */
export function localAppPreview(row: ToolIntegration): LocalPreview {
  const reported = row.local_status;
  const saved = row.binding?.source === "oma-managed" ? row.binding : undefined;
  const wasReplaced = Boolean(saved && reported === "replaced");
  const [app] = row.deployments;
  if (!row.local || reported === "unsupported") return { state: "unsupported", replaced: wasReplaced };
  if (row.deployments.length > 1 || (app && app.app_id !== row.id) || reported === "unavailable") {
    return { state: "unavailable", replaced: wasReplaced };
  }
  if (reported === "uninitialized") return { state: "uninitialized", replaced: wasReplaced };
  if (!app) {
    const missing = reported === "missing" || reported === "not-installed";
    const replaced = wasReplaced || Boolean(saved && missing);
    return { state: wasReplaced ? "replaced" : missing ? "missing" : "unavailable", replaced };
  }
  const { instance_id, app_id, deployment_id } = app;
  const same = saved?.instance_id === instance_id && saved.app_id === app_id && saved.deployment_id === deployment_id;
  const replaced = wasReplaced || Boolean(saved && !same);
  const candidate = URL.parse(app.url ?? "");
  const url = candidate && ["http:", "https:"].includes(candidate.protocol) && !candidate.username && !candidate.password
    && !candidate.search && !candidate.hash ? candidate.href : undefined;
  const preview = { replaced, url };
  switch (app.state) {
    case "stopped": case "starting": case "unhealthy": case "unavailable": return { ...preview, state: app.state };
    case "needs-setup": return { ...preview, state: "needs-setup" };
    case "running": break;
    default: return { ...preview, state: "unavailable" };
  }
  if (reported === "missing" || reported === "not-installed" || (wasReplaced && same)) return { ...preview, state: "unavailable" };
  if (reported === "stopped" || reported === "starting" || reported === "unhealthy") return { ...preview, state: reported };
  if (!url) return { ...preview, state: "no-url" };
  if (!replaced && same && (reported === "connected" || reported === "ready")) return { ...preview, state: "connected" };
  return {
    ...preview,
    state: !replaced && same && reported === "needs-setup" ? "needs-setup" : "ready",
    binding: { source: "oma-managed", instance_id, app_id, deployment_id },
  };
}

export function campaignAppMissing(row: ToolIntegration) {
  const local = localAppPreview(row);
  return local.state === "missing" && !local.replaced;
}

/** A campaign readiness check is not enough to identify an installable host catalog entry. */
export function campaignInstallCandidate(row: ToolIntegration, inventory: AppInventory) {
  if (!campaignAppMissing(row) || !inventory.initialized || !inventory.instance_id) return;
  const matches = inventory.apps.filter(({ app_id }) => app_id === row.id);
  const [app] = matches;
  if (matches.length === 1 && app.installable === true && app.deployment === null) return app;
}

/** Resolve a new choice: null clears the source, while undefined means there is nothing to save. */
export function connectionForSource(
  row: ToolIntegration, status: CampaignToolConnections, local: LocalPreview, selection: ToolSourceSelection,
): IntegrationBinding | null | undefined {
  switch (selection.source) {
    case "none": return row.explicit && row.binding === null ? undefined : null;
    case "oma-managed": return local.binding;
    case "external-mcp": {
      const endpoint = row.external_endpoints.find(({ id }) => id === selection.endpointId);
      if (row.binding?.source === "external-mcp" && row.binding.endpoint_id === endpoint?.id) return;
      return endpoint ? { source: "external-mcp", endpoint_id: endpoint.id } : undefined;
    }
    case "composio":
      return row.binding?.source !== "composio" && row.composio && status.configured
        && (row.composio_status === "not-selected" || status.connections[row.composio] === true || row.composio_instant === true)
        ? { source: "composio" } : undefined;
  }
}

/**
 * Whether a campaign tool is ready for the agents: it has a saved source, and that source works now. A campaign needs
 * every one of its tools connected before it starts.
 */
export function toolConnected(row: ToolIntegration, status: Pick<CampaignToolConnections, "configured" | "connections">) {
  const binding = row.binding;
  if (!binding) return false;
  switch (binding.source) {
    case "oma-managed":
      return row.deployments.some((deployment) => deployment.instance_id === binding.instance_id
        && deployment.app_id === binding.app_id && deployment.deployment_id === binding.deployment_id
        && deployment.state === "running" && Boolean(deployment.url))
        && (!row.local_status || ["ready", "running", "connected"].includes(row.local_status));
    case "composio":
      return Boolean(row.composio && status.configured && (status.connections[row.composio] === true || row.composio_instant));
    case "external-mcp":
      return row.external_endpoints.some(({ id }) => id === binding.endpoint_id);
  }
}

/** The campaign's tools that still need connecting, in their saved order. */
export function unconnectedTools(status: CampaignToolConnections) {
  return (status.integrations ?? []).filter((row) => !toolConnected(row, status));
}

/**
 * Whether opening the campaign goes through its connect step first: only before it has ever started, while a tool is
 * unconnected and the person hasn't chosen to continue without it. A started campaign, running or paused, opens
 * straight away; its Overview says what isn't connected and its Setup tab connects it.
 */
export function needsConnectStep({ started, later, unconnected }: { started: boolean; later: boolean; unconnected: number }) {
  return !started && !later && unconnected > 0;
}

/** How a tool can be connected: through Composio, or on the user's own server. */
export type ToolWay = "connect" | "self";

/** The way a tool starts on: its own server when it's saved there or Composio can't connect it, else Composio. */
export function toolWay(row: ToolIntegration): ToolWay {
  return row.binding?.source === "oma-managed" || !row.composio ? "self" : "connect";
}

/**
 * The next step to connect a tool one way: what to tell the user, the button's label, and what it does. A step either
 * goes somewhere (`href`), saves a source (`binding`), opens Composio to sign in (`composio`, after saving Composio as
 * the source when it can be), or checks again (`check`).
 */
export type ToolStep = { note: string; label: string; href?: string; binding?: IntegrationBinding; composio?: boolean; check?: boolean };

/** Composio's guide to connecting a toolkit it has no managed sign-in for, with the person's own credentials. */
export const customAuthGuide = "https://docs.composio.dev/docs/custom-auth-configs";

/** Composio's page for one toolkit, which walks through creating the developer app and auth config for it. */
export function toolkitAuthGuide(slug: string | null | undefined) {
  return slug && /^[a-z0-9_]+$/.test(slug) ? `https://docs.composio.dev/toolkits/${slug}` : customAuthGuide;
}

export function toolStep(row: ToolIntegration, status: CampaignToolConnections, campaignId: string, way: ToolWay): ToolStep {
  const name = row.name;
  if (way === "connect") {
    if (!status.configured) return { note: `Add your Composio key in Settings to connect ${name}.`, label: "Open Settings", href: "/settings#composio-url" };
    const signedIn = row.composio ? status.connections[row.composio] === true : false;
    const binding = connectionForSource(row, status, localAppPreview(row), { source: "composio" }) ?? undefined;
    if (signedIn || row.composio_instant) {
      return { note: signedIn ? `Your ${name} account is signed in. Use it for this campaign.` : `${name} runs on Composio Instant, no account needed.`,
        label: `Use ${name}`, binding };
    }
    if (row.connectable === false) {
      return { note: `Composio has no one-click sign-in for ${name}. Add your own ${name} credentials as a custom auth config in Composio, or remove ${name} from this campaign.`,
        label: "Add your own credentials", href: toolkitAuthGuide(row.composio) };
    }
    return { note: `In Composio, open Connect, then Apps, choose ${name} and sign in to the account OMA should use. Then come back here.`, label: `Sign in with ${name}`, binding, composio: true };
  }
  const local = localAppPreview(row);
  const apps = (intent: string) => `/apps?${new URLSearchParams({ app: row.id, intent, campaign: campaignId })}`;
  switch (local.state) {
    case "ready": return { note: `${name} is running on your server. Use it for this campaign.`, label: `Use your ${name}`, binding: local.binding };
    case "missing": return { note: `We set up ${name} on your own server.`, label: `Install ${name}`, href: apps("install") };
    case "stopped": return { note: `Your ${name} is stopped. Start it, then come back here.`, label: `Start ${name}`, href: apps("start") };
    case "starting": return { note: `${name} is starting. Check again in a moment.`, label: "Check again", check: true };
    default: return { note: `${localReadiness[local.state]}.`, label: "Open Apps", href: "/apps" };
  }
}

/** How a connected tool is connected, in a few words. */
export function toolVia(row: ToolIntegration, status: CampaignToolConnections) {
  const binding = row.binding;
  if (binding?.source === "oma-managed") {
    const url = URL.parse(localAppPreview(row).url ?? "");
    return url ? `Runs on your server · ${url.host}${url.pathname.replace(/\/$/, "")}` : "Runs on your server";
  }
  if (binding?.source === "external-mcp") {
    return `Connected through ${row.external_endpoints.find(({ id }) => id === binding.endpoint_id)?.name ?? "an External MCP"}`;
  }
  return row.composio_instant && status.connections[row.composio ?? ""] !== true ? "Runs on Composio Instant" : "Connected through Composio";
}

/**
 * Where a campaign tool stands: connected, saved but not working (it needs attention), not connected yet, or `off`
 * when the user chose no connection for it. Whether the agents have picked up a change is the campaign's sync, not
 * the tool's connection, so it isn't part of this.
 */
export function toolState(row: ToolIntegration, status: CampaignToolConnections) {
  if (toolConnected(row, status)) return "connected";
  return row.binding ? "attention" : row.explicit ? "off" : "missing";
}

/** Syncs in a row that leave changes still waiting before the automatic sync gives way to the person's retry. */
export const maxAutoSyncs = 2;

/** The automatic sync on the Setup tab: the revision it last synced, whether it's running, its error, and its run count. */
export type ToolsApply = { revision?: string; applying: boolean; error?: string; syncs: number };

/**
 * Whether to sync a campaign's saved tool changes now: it has started (before that, Start applies them), the agents
 * haven't picked up a change, every tool is connected (until then the change waits for the person), nothing else is
 * busy, and this revision hasn't been synced already.
 */
export function autoSyncDue({ started, waiting, connected, revision, busy, apply }: {
  started: boolean; waiting: boolean; connected: boolean; revision?: string; busy: boolean; apply: ToolsApply;
}) {
  return started && waiting && connected && Boolean(revision) && !busy && !apply.applying && apply.revision !== revision
    && apply.syncs < maxAutoSyncs;
}

const names = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** What a started campaign says about its saved tool changes. */
export type ToolSyncNotice = { kind: "applying" | "failed" | "waiting"; title: string; text: string; sync: boolean };

/**
 * What a started campaign says about its saved tool changes: they're syncing (or about to), the sync failed, or they
 * wait because a tool isn't connected. Nothing once the agents have them, or before the first start.
 */
export function toolSyncNotice({ started, waiting, connected, due, apply, running, missing }: {
  started: boolean; waiting: boolean; connected: boolean; due: boolean; apply: ToolsApply; running: boolean; missing: string[];
}): ToolSyncNotice | undefined {
  if (!started || !waiting) return;
  if (apply.applying || due) {
    return { kind: "applying", title: "Syncing tool changes", sync: false,
      text: `Applying your tool changes to the agents…${running ? " The campaign pauses for a moment while they update." : ""}` };
  }
  if (apply.error || apply.syncs >= maxAutoSyncs) {
    return { kind: "failed", title: "Tool changes didn’t reach the agents", sync: true,
      text: `${apply.error ?? "Some saved tool changes still haven’t reached the agents."} Sync to try again.` };
  }
  if (!connected) {
    const one = missing.length === 1;
    return { kind: "waiting", title: "Tool changes are waiting to sync", sync: true,
      text: `${names.format(missing)} ${one ? "isn’t" : "aren’t"} connected yet. Connect ${one ? "it" : "them"} and the `
        + "changes sync by themselves, or sync now." };
  }
  return { kind: "applying", title: "Syncing tool changes", sync: false, text: "Your tool changes sync in a moment." };
}

/**
 * The campaign header's one-line account of its tools: syncing, a failed sync, how many aren't connected, or all
 * connected. Nothing before the first check answers, or for a campaign without tools.
 */
export function toolsSummary({ checked, total, missing, notice }: {
  checked: boolean; total: number; missing: number; notice?: ToolSyncNotice;
}): { tone: "sky" | "peach" | "mint"; label: string } | undefined {
  if (!checked || !total) return;
  if (notice?.kind === "applying") return { tone: "sky", label: "Syncing tools…" };
  if (notice?.kind === "failed") return { tone: "peach", label: "Tool sync failed" };
  if (missing) return { tone: "peach", label: missing === 1 ? "1 tool not connected" : `${missing} tools not connected` };
  return { tone: "mint", label: total === 1 ? "Tool connected" : "Tools connected" };
}

/**
 * The Composio dashboard. Its pages sit under the person's own workspace (`/<workspace>/~/connect/apps/<toolkit>`),
 * which OMA doesn't know, so link to the dashboard, which opens in their workspace, and name the page in words.
 */
export const composioDashboard = "https://dashboard.composio.dev";

/** Where the person connects a tool in Composio. */
export function composioConnectUrl() {
  return composioDashboard;
}
