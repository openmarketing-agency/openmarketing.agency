/**
 * One tool on a campaign's Setup tab: its logo, how it's connected, its status, the step that connects it and a button
 * that removes it. Manage opens every way to connect it (Composio, your own server or an External MCP).
 */

"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { saveCampaignIntegrationConnectionAction, updateCampaignToolAction } from "@/app/actions/workspace";
import { OperationProgress } from "@/components/apps-runtime";
import { InstantSetupGuide } from "@/components/campaign-tool-picker";
import { Cushion } from "@/components/design-system";
import { InstallConfirm } from "@/components/install-confirm";
import { ToolLogo } from "@/components/tool-logo";
import type { LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";
import { campaignAppMissing, campaignInstallCandidate, composioConnectUrl, connectionForSource, externalMcpChoices, localAppPreview, localReadiness, toolSourceLabels, toolSourceOptions, toolState, toolStep, toolVia, toolWay, type ToolSourceSelection } from "@/lib/campaign-tools-view";
import { appProgressTitle, useAppOperation } from "@/lib/use-app-operation";
import type { CampaignToolConnections, ToolIntegration } from "@/lib/server/agent-workspace";

const labels = toolSourceLabels;

function startLink(campaign: string, app: string) {
  return `/apps?${new URLSearchParams({ app, intent: "start", campaign })}`;
}

type InstallCheck = { row: ToolIntegration; revision: string; attempt: number };

export const instantStatus = "Composio Instant · no account needed";

function composioStatus(status: CampaignToolConnections, toolkit: string | null, check?: string, instant?: boolean) {
  if (!toolkit) return "No Composio toolkit is mapped";
  if (!status.configured) return "Composio setup required";
  const connected = status.connections[toolkit];
  if (connected === true) return "Composio account authorized";
  // Instant toolkits run on the Composio balance without a connected account.
  if (instant || check === "instant") return instantStatus;
  if (check === "unavailable") return "Couldn’t check Composio";
  if (check === "needs-setup" || connected === false) return "Not connected";
  return check === "not-selected" ? "The agent will check this toolkit before saving" : "Couldn’t check Composio";
}

const stateLabels = {
  connected: "Connected", attention: "Needs attention", missing: "Not connected", off: "Not used",
} as const;

export function CampaignIntegrationRow({ row, status, campaignId, revision, disabled, refresh, expectSignIn }: {
  row: ToolIntegration; status: CampaignToolConnections; campaignId: string; revision?: string;
  disabled: boolean; refresh: (fresh?: boolean) => void;
  /** Called when the person goes to Composio to sign in, so coming back asks Composio afresh. */
  expectSignIn?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<ToolSourceSelection>({ source: "" });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const saving = useRef(false);
  const { operation, tracking, pollError, brand, accept, dismiss, retry } = useAppOperation(refresh);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [installCheck, setInstallCheck] = useState<{ check: InstallCheck; app?: LocalApp; error?: string }>();
  const [installReview, setInstallReview] = useState<{ check: InstallCheck; app: LocalApp }>();
  const installTrigger = useRef<HTMLButtonElement>(null);
  const sourcePicker = useRef<HTMLSelectElement>(null);
  const { source } = selection;
  const local = localAppPreview(row);
  const current = row.binding;
  const currentExternal = current?.source === "external-mcp" ? row.external_endpoints.find(({ id }) => id === current.endpoint_id) : undefined;
  const hasSavedSource = Boolean(current || row.explicit);
  const currentSource = currentExternal ? `${currentExternal.name} · External MCP` : labels[current?.source ?? "none"];
  const composioState = composioStatus(status, row.composio, row.composio_status, row.composio_instant);
  const externalState = !currentExternal ? "Saved External MCP is no longer approved" : row.applied ? "Connected" : null;
  const composioConnected = row.composio && status.configured ? status.connections[row.composio] : undefined;
  const [removing, setRemoving] = useState(false);
  const canEdit = Boolean(revision) && !disabled && !pending;
  const externalChoices = externalMcpChoices(row);
  const sources = toolSourceOptions(row).filter(({ source: option }) => option !== "external-mcp" || !externalChoices.length);
  const state = toolState(row, status);
  const step = state === "attention" || state === "missing" ? toolStep(row, status, campaignId, toolWay(row)) : undefined;
  const [signedOut, setSignedOut] = useState(false);
  const detail = state === "off" ? "Set to no connection."
    : step ? (current?.source === "external-mcp" && externalState ? `${externalState}.` : step.note)
      : toolVia(row, status);

  /** Takes the row's own next step: save the source it names, open Composio to sign in, or check again. */
  async function act() {
    if (!step) return;
    if (step.check) return refresh(true);
    if (step.composio) {
      window.open(composioConnectUrl(), "_blank", "noopener,noreferrer");
      expectSignIn?.();
      setSignedOut(true);
    }
    if (!step.binding || !canEdit || !revision || saving.current) return;
    saving.current = true;
    setPending(true);
    setError(undefined);
    try {
      const result = await saveCampaignIntegrationConnectionAction(campaignId, row.id, step.binding, revision);
      if (result.staged) refresh();
      else setError(result.error ?? "Couldn’t save the connection. Try again.");
    } catch {
      setError("Couldn’t save the connection. Try again.");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  function availableConnection(choice: ToolSourceSelection) {
    if (tracking && choice.source === "oma-managed") return;
    return connectionForSource(row, status, local, choice);
  }

  // A preview can become ready after a refresh (or a failed attempt). Restore the
  // placeholder so the same source can be explicitly chosen without losing its preview.
  const selectedValue = selection.source === "external-mcp"
    ? externalChoices.find(({ selection: option }) => option.endpointId === selection.endpointId)?.value ?? (externalChoices.length ? "" : source)
    : source;
  const sourceValue = !pending && availableConnection(selection) !== undefined ? "" : selectedValue;

  async function chooseConnection(choice: ToolSourceSelection) {
    if (!canEdit || !revision || saving.current || installReview) return;
    setSelection(choice);
    setError(undefined);
    const binding = availableConnection(choice);
    if (binding === undefined) return;

    // Send only the binding and revision from this change event, never from a refresh.
    saving.current = true;
    setPending(true);
    const fallback = "Couldn’t confirm the campaign change. Refresh connections and try again.";
    try {
      const result = await saveCampaignIntegrationConnectionAction(campaignId, row.id, binding, revision);
      if (result.staged) {
        setEditing(false);
        refresh();
        return;
      }
      setError(result.error ?? fallback);
    } catch {
      setError(fallback);
    } finally {
      if (choice.source === "external-mcp") setSelection({ source: "" });
      saving.current = false;
      setPending(false);
    }
  }

  async function removeTool() {
    if (!canEdit || !revision || saving.current) return;
    if (!window.confirm(`Remove ${row.name} from this campaign’s tools? Its saved source is removed too.`)) return;
    saving.current = true;
    setRemoving(true);
    setError(undefined);
    try {
      const result = await updateCampaignToolAction(campaignId, row.id, "remove", revision);
      if (result.staged) return refresh();
      setError(result.error ?? "Couldn’t remove the tool. Refresh connections and try again.");
    } catch {
      setError("Couldn’t remove the tool. Refresh connections and try again.");
    } finally {
      saving.current = false;
      setRemoving(false);
    }
  }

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
  const waiting = source === "none" ? "Saving source…" : source === "oma-managed" ? "Checking local access…"
    : source === "external-mcp" ? "Checking External MCP…" : "Checking connection…";

  return (
    <li className="set-tool" data-state={state}>
      <div className="set-row">
        <span className="set-logo"><ToolLogo row={row} letterClass="set-letter" /></span>
        <span className="set-text">
          <strong>{row.name}</strong>
          <span>{detail}{step && <> <button type="button" className="set-quiet set-other" disabled={!canEdit} aria-expanded={editing}
            onClick={() => { setSelection({ source: "" }); setError(undefined); setEditing(!editing); }}>
            {editing ? "Close" : "Other ways to connect"}
          </button></>}</span>
        </span>
        <span className="set-status" data-state={state}><i aria-hidden="true" />{stateLabels[state]}</span>
        <span className="set-actions">
          {!step && <button type="button" className="set-quiet" disabled={!canEdit} aria-expanded={editing}
            onClick={() => { setSelection({ source: "" }); setError(undefined); setEditing(!editing); }}>
            {editing ? "Close" : "Manage"}
          </button>}
          {step && (step.href ? (
            <Cushion asChild tone="navy" className="set-go"><Link href={step.href} prefetch={false}>{state === "attention" ? "Reconnect" : "Connect"}</Link></Cushion>
          ) : (
            <Cushion type="button" tone="navy" className="set-go" disabled={!canEdit} onClick={() => void act()} title={step.label}>
              {pending ? <span className="ds-ring" style={{ "--ring-size": "16px" } as CSSProperties} aria-hidden="true" />
                : state === "attention" ? "Reconnect" : "Connect"}
            </Cushion>
          ))}
          {/* Always in view: a tool the person doesn't want is removed, and the campaign can start without it. */}
          <button type="button" className="set-remove" disabled={!canEdit || removing} onClick={() => void removeTool()}
            aria-label={`Remove ${row.name} from this campaign`} title="Remove from campaign">
            {removing ? <span className="ds-ring" style={{ "--ring-size": "14px" } as CSSProperties} aria-hidden="true" />
              : <Trash2 size={16} strokeWidth={2.2} aria-hidden="true" />}
          </button>
        </span>
      </div>
      {signedOut && step?.composio && !editing && (
        <button type="button" className="set-again" disabled={disabled} onClick={() => refresh(true)}>I’ve signed in · Check again</button>
      )}
      {row.composio_instant && composioConnected !== true && status.configured && !editing && current?.source !== "composio"
        && <InstantSetupGuide summary="Turn on Composio Instant to use this tool" />}
      {!editing && error && <p className="ds-problem" role="alert">{error}</p>}
      {editing && <div className="campaign-integration-panel">
        <label>Connection source
          <select className="ds-input" ref={sourcePicker} value={sourceValue} disabled={!canEdit}
            onChange={(event) => {
              const value = event.currentTarget.value;
              const named = externalChoices.find(({ value: option }) => option === value);
              if (named) return void chooseConnection(named.selection);
              const source = sources.find(({ source: option, enabled }) => enabled && option === value)?.source;
              if (source || value === "") void chooseConnection({ source: source ?? "" });
            }}>
            <option value="">Choose a source</option>
            {sources.map(({ source: option, enabled }) => <option key={option} value={option} disabled={!enabled}>
              {labels[option]}{!enabled && option === "oma-managed" && " — no connector yet"}
              {!enabled && option === "composio" && " — no toolkit mapping"}
              {option === "composio" && composioConnected === true && " — authorized"}
              {option === "composio" && composioConnected !== true && row.composio_instant && " — Instant, no account needed"}
            </option>)}
            {externalChoices.length > 0 && <optgroup label="External MCPs">
              {externalChoices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </optgroup>}
          </select>
        </label>
        <p className="campaign-integration-confirm">
          {hasSavedSource ? `Current source: ${currentSource}.` : "No source chosen."} No connection
          prevents automatic Composio selection without revoking account authorization. Changes reach the agents
          automatically.
        </p>
        {source === "oma-managed" && <div className="campaign-integration-preview">
          <strong>{row.name}</strong>
          {local.url && <p className="campaign-tools-status">{local.url}</p>}
          {!(operation && local.state === "missing") && <p>{localReadiness[local.state]}</p>}
          {local.replaced && local.state !== "replaced" && <p className="campaign-tools-status">
            {local.state === "ready" ? "This app replaces the saved installation. Choose OMA-managed (Local) to switch to it." : localReadiness.replaced}
          </p>}
          {local.state === "connected" && <p className="campaign-tools-status">This campaign already has a connection to this app.</p>}
          {check && (!availability ? <p role="status">Checking install availability…</p>
            : availability.app ? <Cushion tone="navy" size="xs" ref={installTrigger} type="button" onClick={() => {
              if (availability.app) setInstallReview({ check, app: availability.app });
            }}>Install</Cushion>
              : availability.error ? <div>
                <p role="alert">{availability.error}</p>
                <Cushion size="xs" type="button" onClick={() => setCheckAttempt((n) => n + 1)}>Retry check</Cushion>
              </div> : <p>Couldn’t confirm that this app is available to install. <Link href="/apps" prefetch={false}>Open Apps</Link></p>)}
          {local.state === "stopped" && <Link href={startLink(campaignId, row.id)} prefetch={false}>Start in Apps</Link>}
          {["uninitialized", "unhealthy", "no-url", "replaced", "unavailable"].includes(local.state) && <Link href="/apps" prefetch={false}>Open Apps</Link>}
        </div>}
        {source === "composio" && row.composio_instant && composioConnected !== true
          && <InstantSetupGuide open summary="Use this tool with Composio Instant" />}
        {source === "composio" && !row.composio_instant && <p>{composioState}. {status.configured
          ? <>In Composio, open Connect, then Apps, and choose {row.name}. <a href={composioConnectUrl()} target="_blank" rel="noreferrer">Open Composio</a></>
          : <Link href="/settings#composio-url">Open Composio settings</Link>}</p>}
        {source === "external-mcp" && !externalChoices.length && <p className="campaign-integration-preview">
          No approved External MCPs. Open <Link href="/external-mcps" prefetch={false}>External MCPs</Link> to add one, then refresh connections.
        </p>}
        <p className={pending ? undefined : "sr-only"} role="status">{pending && waiting}</p>
        {!pending && error && <p className="ds-problem" role="alert">{error}</p>}
      </div>}
      {operation && <OperationProgress operation={operation.receipt} title={appProgressTitle(operation.choice, operation.receipt.status)}
        names={new Map([[row.id, row.name], ["traefik", "Traefik"]])} pollError={pollError} brand={brand} onRetry={retry} onDismiss={() => {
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
