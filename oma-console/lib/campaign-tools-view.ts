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

/** Composio's Connect page, searched for the tool, so the user lands on the toolkit to sign in to. */
export function composioConnectUrl(row: Pick<ToolIntegration, "name" | "composio">) {
  const query = row.name.trim() || row.composio?.replace(/_/g, " ") || "";
  return `https://dashboard.composio.dev/~/connect/apps?${new URLSearchParams({ q: query })}`;
}
