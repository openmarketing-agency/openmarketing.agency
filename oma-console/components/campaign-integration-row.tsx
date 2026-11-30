"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { OperationProgress } from "@/components/apps-runtime";
import { InstallConfirm } from "@/components/install-confirm";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";
import { campaignAppMissing, campaignInstallCandidate, connectionForSource, localAppPreview, localReadiness, toolSourceLabels, toolSourceOptions, type ToolSourceSelection } from "@/lib/campaign-tools-view";
import { appProgressTitle, useAppOperation } from "@/lib/use-app-operation";
import type { CampaignConfigurationResult, CampaignToolConnections, ToolIntegration } from "@/lib/server/agent-workspace";

const labels = toolSourceLabels;
const dashboard = "https://app.composio.dev/";

function startLink(campaign: string, app: string) {
  return `/apps?${new URLSearchParams({ app, intent: "start", campaign })}`;
}

type InstallCheck = { row: ToolIntegration; revision: string; attempt: number };

function composioStatus(status: CampaignToolConnections, toolkit: string | null, check?: string) {
  if (!toolkit) return "No Composio toolkit is mapped";
  if (check === "unavailable") return "Couldn’t check Composio";
  if (!status.configured) return "Set up Composio in Settings";
  if (check === "not-selected") return "The agent will check this toolkit before saving";
  if (check === "needs-setup") return "Authorize this app in Composio";
  const connected = status.connections[toolkit];
  return connected === true ? "Connected" : connected === false ? "Authorize this app in Composio" : "Couldn’t check Composio";
}

export function CampaignIntegrationRow({ row, status, campaignId, revision, legacyMcp, disabled, refresh }: {
  row: ToolIntegration; status: CampaignToolConnections; campaignId: string; revision?: string; legacyMcp?: boolean;
  disabled: boolean; refresh: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<ToolSourceSelection>({ source: "" });
  const { operation, tracking, pollError, accept, dismiss, retry } = useAppOperation(refresh);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [installCheck, setInstallCheck] = useState<{ check: InstallCheck; app?: LocalApp; error?: string }>();
  const [installReview, setInstallReview] = useState<{ check: InstallCheck; app: LocalApp }>();
  const installTrigger = useRef<HTMLButtonElement>(null);
  const sourcePicker = useRef<HTMLSelectElement>(null);
  const { source } = selection;
  const local = localAppPreview(row);
  const current = row.binding;
  const currentExternal = current?.source === "external-mcp" ? row.external_endpoints.find(({ id }) => id === current.endpoint_id) : undefined;
  const legacyComposio = !current && !row.explicit && (row.effective_source === "composio" || Boolean(row.composio));
  const currentSource = current ? labels[current.source] : legacyComposio ? "Composio (legacy)"
    : !row.explicit && legacyMcp ? "Custom MCP (legacy)" : "Not connected";
  const composioState = composioStatus(status, row.composio, row.composio_status);
  const activeState = current?.source === "oma-managed" ? localReadiness[local.replaced ? "replaced" : local.state]
    : current?.source === "external-mcp" ? (currentExternal ? `${currentExternal.name} · Approved endpoint` : "Saved endpoint is no longer approved")
      : current?.source === "composio" || legacyComposio ? composioState : null;
  const binding = tracking && source === "oma-managed" ? undefined : connectionForSource(row, status, local, selection);
  type Attempt = CampaignConfigurationResult & { selection?: ToolSourceSelection };
  const [result, action, pending] = useActionState<Attempt>(async () => {
    if (disabled || !revision || binding === undefined) return { error: "Select an available connection first.", selection };
    const next = await saveCampaignIntegrationConnectionAction(campaignId, row.id, binding, revision);
    if (next.staged) {
      setEditing(false);
      refresh();
    }
    return { ...next, selection };
  }, {});
  const canEdit = Boolean(revision) && !disabled && !pending;
  const canCheckInstall = canEdit && editing && source === "oma-managed" && campaignAppMissing(row) && !operation;
  // Scope the result to the selected source and the exact fresh campaign snapshot.
  const check = useMemo(() => canCheckInstall && revision ? { row, revision, attempt: checkAttempt } : undefined,
    [canCheckInstall, revision, row, checkAttempt]);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    void appsClient.inventory(controller.signal).then((inventory) => {
      if (!controller.signal.aborted) setInstallCheck({ check, app: campaignInstallCandidate(check.row, inventory) });
    }).catch((error) => {
      if (!controller.signal.aborted) setInstallCheck({ check, error: appsError(error, "Couldn’t check whether this app can be installed.") });
    });
    return () => controller.abort();
  }, [check]);
  const availability = installCheck?.check === check ? installCheck : undefined;
  const waiting = source === "disconnect" ? "Saving disconnect…" : source === "oma-managed" ? "Checking local access…"
    : source === "external-mcp" ? "Checking endpoint…" : "Checking connection…";

  return (
    <li className="campaign-integration-row">
      <div className="campaign-integration-summary">
        <div>
          <strong className="campaign-tools-name">{row.name}</strong>
          <p className="campaign-tools-status">{row.applied ? "Current source" : "Saved source"}: {currentSource}</p>
          {activeState && <p className="campaign-tools-status">{activeState}</p>}
          {current?.source === "oma-managed" && !local.replaced && local.url && <p className="campaign-tools-status">{local.url}</p>}
          {!row.applied && <p className="campaign-integration-saved" role="status">Saved · sync required</p>}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!canEdit} aria-expanded={editing}
          onClick={() => { setSelection({ source: "" }); setEditing(!editing); }}>
          {editing ? "Cancel" : "Change source"}
        </Button>
      </div>
      {editing && <div className="campaign-integration-panel">
        <label>Connection source
          <NativeSelect ref={sourcePicker} value={source} disabled={!canEdit} onChange={(event) => {
            setSelection({ source: event.target.value as ToolSourceSelection["source"] });
          }}>
            <option value="">Choose a source</option>
            {toolSourceOptions(row).map(({ source: option, enabled }) => <option key={option} value={option} disabled={!enabled}>
              {labels[option]}{!enabled && (option === "oma-managed" ? " — no connector yet" : " — no toolkit mapping")}
            </option>)}
            {(current || legacyComposio || legacyMcp) && <option value="disconnect">Disconnect</option>}
          </NativeSelect>
        </label>
        {source === "oma-managed" && <div className="campaign-integration-preview">
          <strong>{row.name}</strong>
          {local.url && <p className="campaign-tools-status">{local.url}</p>}
          {!(operation && local.state === "missing") && <p>{localReadiness[local.state]}</p>}
          {local.replaced && local.state !== "replaced" && <p className="campaign-tools-status">
            {local.state === "ready" ? "This app replaces the saved installation. Select Connect to switch to it." : localReadiness.replaced}
          </p>}
          {local.state === "connected" && <p className="campaign-tools-status">This campaign already has a connection to this app.</p>}
          {check && (!availability ? <p role="status">Checking install availability…</p>
            : availability.app ? <Button ref={installTrigger} type="button" size="sm" onClick={() => {
              if (availability.app) setInstallReview({ check, app: availability.app });
            }}>Install</Button>
              : availability.error ? <div>
                <p role="alert">{availability.error}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => setCheckAttempt((n) => n + 1)}>Retry check</Button>
              </div> : <p>Couldn’t confirm that this app is available to install. <Link href="/apps" prefetch={false}>Open Apps</Link></p>)}
          {local.state === "stopped" && <Link href={startLink(campaignId, row.id)} prefetch={false}>Start in Apps</Link>}
          {["uninitialized", "unhealthy", "no-url", "replaced", "unavailable"].includes(local.state) && <Link href="/apps" prefetch={false}>Open Apps</Link>}
        </div>}
        {source === "composio" && <p>{composioState}. {status.configured
          ? <a href={dashboard} target="_blank" rel="noreferrer">Open Composio dashboard</a>
          : <Link href="/settings">Open Settings</Link>}</p>}
        {selection.source === "external-mcp" && (row.external_endpoints.length ? <label>Approved MCP endpoint
          <NativeSelect value={selection.endpointId ?? ""} disabled={!canEdit}
            onChange={(event) => setSelection({ source: "external-mcp", endpointId: event.target.value })}>
            <option value="">Choose an endpoint</option>
            {row.external_endpoints.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </NativeSelect>
        </label> : <p className="campaign-integration-preview">
          No approved MCP endpoints. Ask your administrator to add an endpoint to the approved registry, then refresh connections.
        </p>)}
        {(source === "external-mcp" || binding !== undefined || pending) && <form className="campaign-integration-confirm" action={action} aria-busy={pending}>
          {binding !== undefined && <p>{source === "disconnect" ? "This clears the saved connection. Use Sync tools to apply the disconnect."
            : "The agent checks the connection before saving. Use Sync tools to apply the saved source."}</p>}
          {source === "external-mcp" && binding === undefined && row.external_endpoints.length > 0 && <p>Choose an approved endpoint to continue.</p>}
          <Button type="submit" size="sm" disabled={!canEdit || binding === undefined}>
            {pending ? waiting : source === "disconnect" ? "Confirm disconnect" : local.state === "needs-setup" && source === "oma-managed" ? "Reconnect" : "Connect"}
          </Button>
          {pending && <span className="sr-only" role="status">{waiting}</span>}
        </form>}
        {!pending && result.selection === selection && result.error && <p className="form-error" role="alert">{result.error}</p>}
      </div>}
      {operation && <OperationProgress operation={operation.receipt} title={appProgressTitle(operation.choice, operation.receipt.status)}
        names={new Map([[row.id, row.name], ["traefik", "Traefik"]])} pollError={pollError} onRetry={retry} onDismiss={() => {
          dismiss();
          if (tracking) refresh();
        }} />}
      {installReview && <InstallConfirm app={installReview.app} valid={installReview.check === check}
        onClose={() => setInstallReview(undefined)} restoreFocus={() => (installTrigger.current ?? sourcePicker.current)?.focus()}
        onAccepted={(receipt) => {
          setInstallReview(undefined);
          accept(receipt, { action: "install", app: installReview.app });
        }} />}
    </li>
  );
}
