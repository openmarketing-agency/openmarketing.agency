"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { CampaignConfigurationResult, CampaignToolConnections, IntegrationBinding, ToolIntegration } from "@/lib/server/agent-workspace";

type Source = IntegrationBinding["source"];
const labels = { "oma-managed": "OMA-managed (Local)", composio: "Composio", "external-mcp": "External MCP" } as const;
const dashboard = "https://app.composio.dev/";

function appLink(campaign: string, app: string, intent: "install" | "start") {
  return `/apps?${new URLSearchParams({ app, intent, campaign })}`;
}

function localStatus(status: string | null | undefined) {
  switch (status) {
    case "missing": case "not-installed": return "Not installed";
    case "stopped": return "Stopped";
    case "starting": return "Starting · Refresh in a moment";
    case "unhealthy": return "Unhealthy · Check the app in Apps";
    case "replaced": return "Deployment missing or replaced";
    case "uninitialized": return "Set up local apps in Apps";
    case "needs-setup": return "Connection setup required";
    case "connected": return "Connected";
    case "running": case "ready": return "Running";
    default: return "Couldn’t check local apps";
  }
}

function composioStatus(status: CampaignToolConnections, toolkit: string | null, check?: string) {
  if (!toolkit) return "No Composio toolkit is mapped";
  if (check === "unavailable") return "Couldn’t check Composio";
  if (!status.configured) return "Set up Composio in Settings";
  if (check === "not-selected") return "The agent will check this toolkit before saving";
  if (check === "needs-setup") return "Authorize this app in Composio";
  const connected = status.connections[toolkit];
  return connected === true ? "Connected" : connected === false ? "Authorize this app in Composio" : "Couldn’t check Composio";
}

function identity(d: { instance_id: string; app_id: string; deployment_id: string }) {
  return `${d.instance_id}/${d.app_id}/${d.deployment_id}`;
}

function siteUrl(value: string | null | undefined) {
  const url = URL.parse(value ?? "");
  return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
    ? url.href : "";
}

export function CampaignIntegrationRow({ row, status, campaignId, revision, legacyMcp, disabled, refresh }: {
  row: ToolIntegration; status: CampaignToolConnections; campaignId: string; revision?: string; legacyMcp?: boolean;
  disabled: boolean; refresh: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState<Source | "disconnect" | "">("");
  const [selected, setSelected] = useState("");

  const current = row.binding;
  const currentLocal = current?.source === "oma-managed" ? row.deployments.find((item) => identity(item) === identity(current)) : undefined;
  const currentExternal = current?.source === "external-mcp" ? row.external_endpoints.find(({ id }) => id === current.endpoint_id) : undefined;
  const legacyComposio = !current && !row.explicit && (row.effective_source === "composio" || Boolean(row.composio));
  const currentSource = current ? labels[current.source] : legacyComposio ? "Composio (legacy)"
    : !row.explicit && legacyMcp ? "Custom MCP (legacy)" : "Not connected";
  const composioState = composioStatus(status, row.composio, row.composio_status);
  const activeState = current?.source === "oma-managed" ? (currentLocal
    ? `${currentLocal.deployment_name} · ${localStatus(row.local_status ?? currentLocal.state)}` : localStatus(row.local_status))
    : current?.source === "external-mcp" ? currentExternal?.name ?? "Saved endpoint is no longer approved"
      : current?.source === "composio" || legacyComposio ? composioState : null;
  const choice = row.deployments.find((item) => identity(item) === selected);
  const endpoint = row.external_endpoints.find(({ id }) => id === selected);
  const binding: IntegrationBinding | null | undefined = source === "disconnect" ? null
    : source === "oma-managed" && choice?.state === "running" && siteUrl(choice.url) ? {
      source, instance_id: choice.instance_id, app_id: choice.app_id, deployment_id: choice.deployment_id,
    } : source === "external-mcp" && endpoint ? { source, endpoint_id: endpoint.id }
      : source === "composio" && row.composio && status.configured
        && (row.composio_status === "not-selected" || status.connections[row.composio] === true) ? { source } : undefined;
  const [result, action, pending] = useActionState(async (_previous: CampaignConfigurationResult, form: FormData) => {
    if (binding === undefined) return { error: "Select a connection first." };
    const next = await saveCampaignIntegrationConnectionAction(campaignId, row.id, binding, form);
    if (next.staged) {
      setEditing(false);
      refresh();
    }
    return next;
  }, {});
  const localState = choice?.state ?? row.local_status;
  const install = row.local && !row.deployments.length && ["missing", "not-installed"].includes(localState ?? "");
  const localAvailable = row.local && row.local_status !== "unsupported";
  const canEdit = Boolean(revision) && !disabled && !pending;

  return (
    <li className="campaign-integration-row">
      <div className="campaign-integration-summary">
        <div>
          <strong className="campaign-tools-name">{row.name}</strong>
          <p className="campaign-tools-status">{row.applied ? "Current source" : "Saved source"}: {currentSource}{activeState && ` · ${activeState}`}</p>
          {!row.applied && <p className="campaign-tools-status" role="status">Saved · sync required</p>}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!canEdit} aria-expanded={editing}
          onClick={() => { setSource(""); setSelected(""); setEditing(!editing); }}>
          {editing ? "Cancel" : "Change source"}
        </Button>
      </div>
      {editing && <div className="campaign-integration-panel">
        <label>Connection source
          <NativeSelect value={source} disabled={!canEdit} onChange={(event) => {
            setSource(event.target.value as typeof source);
            setSelected("");
          }}>
            <option value="">Choose a source</option>
            <option value="oma-managed" disabled={!localAvailable}>{labels["oma-managed"]}{!localAvailable && " — no connector yet"}</option>
            <option value="composio" disabled={!row.composio}>{labels.composio}{!row.composio && " — no toolkit mapping"}</option>
            <option value="external-mcp" disabled={!row.external_endpoints.length}>{labels["external-mcp"]}{!row.external_endpoints.length && " — no approved endpoints"}</option>
            {(current || legacyComposio || legacyMcp) && <option value="disconnect">Disconnect</option>}
          </NativeSelect>
        </label>
        {source === "oma-managed" && <>
          {row.deployments.length > 0 && <label>Deployment
            <NativeSelect value={selected} disabled={!canEdit} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose a deployment</option>
              {row.deployments.map((item) => <option key={identity(item)} value={identity(item)}>
                {`${item.deployment_name} · ${localStatus(item.state)}${item.state === "running" && item !== currentLocal ? " · not connected" : ""}`}
              </option>)}
            </NativeSelect>
          </label>}
          {choice && <p>{row.name} · {siteUrl(choice.url) || "No reachable site URL"}</p>}
          {(choice || !row.deployments.length) && <p className="campaign-tools-status">{localStatus(localState)}</p>}
          {install && <Link href={appLink(campaignId, row.id, "install")} prefetch={false}>Install in Apps</Link>}
          {choice?.state === "stopped" && <Link href={appLink(campaignId, choice.app_id, "start")} prefetch={false}>Start in Apps</Link>}
          {["uninitialized", "unhealthy", "replaced"].includes(localState ?? "") && <Link href="/apps" prefetch={false}>Open Apps</Link>}
          {(!binding && !install && choice?.state !== "stopped") && <Button type="button" size="sm" variant="ghost" onClick={refresh}>Refresh local apps</Button>}
        </>}
        {source === "composio" && <p>{composioState}. {status.configured
          ? <a href={dashboard} target="_blank" rel="noreferrer">Open Composio dashboard</a>
          : <Link href="/settings">Open Settings</Link>}</p>}
        {source === "external-mcp" && <label>Approved MCP endpoint
          <NativeSelect value={selected} disabled={!canEdit} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Choose an endpoint</option>
            {row.external_endpoints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </NativeSelect>
        </label>}
        {source && <form className="campaign-integration-panel" action={action} key={`${source}/${selected}`}>
          <input type="hidden" name="revision" value={revision} />
          {binding?.source === "oma-managed" && <>
            <p>Use a dedicated WordPress account and an application password, not the account password.</p>
            <label>WordPress username<Input name="username" autoComplete="off" maxLength={128} required readOnly={pending} /></label>
            <label>Application password<Input type="password" name="application_password" autoComplete="new-password"
              maxLength={256} required readOnly={pending} /></label>
          </>}
          {binding !== undefined && <>
            <p>{source === "disconnect" ? "This clears the saved connection. Sync tools to apply the disconnect."
              : "The agent checks the connection before saving. Sync tools to apply the saved source."}</p>
            <Button type="submit" size="sm" disabled={!canEdit}>{pending ? "Saving…" : source === "disconnect" ? "Confirm disconnect" : "Connect"}</Button>
          </>}
        </form>}
        {!pending && result.error && <p className="form-error" role="alert">{result.error}</p>}
      </div>}
    </li>
  );
}
