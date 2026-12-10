"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Download, LoaderCircle, RefreshCw } from "lucide-react";

import { HarborDialog, Cushion, logos } from "@/components/design-system";
import type { AppInventory, AppOperation, AppPlanRequest, LocalApp } from "@/lib/apps";
import { AppsApiError, appsClient, appsError, type AppPreview } from "@/lib/apps-client";
import { appCardActions, appState, usedBy, type AppsSelection } from "@/lib/apps-view";
import { appActionName, appActionTitle, appProgressTitle, type AppChoice, useAppOperation } from "@/lib/use-app-operation";
import { OperationProgress, RuntimeSetup } from "./apps-runtime";
import { AppBrandDialog } from "./app-brand";
import { AppConfigDialog } from "./app-config";
import { AppDomainsDialog } from "./app-domains";
import { InstallConfirm } from "./install-confirm";

function focusAppsHeading() {
  document.querySelector<HTMLHeadingElement>(".local-apps h1")?.focus();
}

export function AppsManager({ selection, usage }: {
  selection: AppsSelection;
  /** The campaigns that use each app, by app id; missing when the workspace couldn't be read. */
  usage?: Record<string, string[]>;
}) {
  const [inventory, setInventory] = useState<AppInventory>();
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string>();
  const [choice, setChoice] = useState<AppChoice>();
  const [domainApp, setDomainApp] = useState<LocalApp>();
  const domainsTrigger = useRef<HTMLButtonElement>(null);
  const [configApp, setConfigApp] = useState<LocalApp>();
  const [brandOpen, setBrandOpen] = useState(false);
  const brandTrigger = useRef<HTMLButtonElement | null>(null);
  const configTrigger = useRef<HTMLButtonElement>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setUnavailable(undefined);
    try {
      const next = await appsClient.inventory(signal);
      if (!signal?.aborted) setInventory(next);
    } catch (error) {
      if (!signal?.aborted) {
        setInventory(undefined);
        setUnavailable(appsError(error, "Couldn’t check local apps. Try again."));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  const { operation, tracking, pollError, brand, accept, dismiss, retry } = useAppOperation(() => void load());

  function accepted(current: AppOperation, selectedAction: AppChoice) {
    setChoice(undefined);
    accept(current, selectedAction);
  }

  const installed = inventory?.apps.filter((app) => app.deployment && app.app_id !== "traefik") ?? [];
  const router = inventory?.apps.find((app) => app.app_id === "traefik")?.deployment;
  const routerState = appState(router?.state ?? "unknown");
  const names = new Map(inventory?.apps.map((app) => [app.app_id, app.name] as const));
  names.set("traefik", "Traefik");
  const catalog = inventory?.apps.filter((app) => app.installable) ?? [];
  const selected = inventory?.apps.find((app) => app.app_id === selection.appId);
  const busy = loading || !!tracking || !!choice || !!domainApp;
  const setupInProgress = operation?.choice.action === "init" && Boolean(tracking);
  const choose = (next: AppChoice) => setChoice(next);
  const used = (app: LocalApp) => usage && (usage[app.app_id] ?? []);
  return (
    <div className="ds-page local-apps">
      {selection.backHref && <Link href={selection.backHref} className="ds-link-btn"><ArrowLeft size={16} aria-hidden="true" /> Back to the campaign’s setup</Link>}
      <header className="ds-page-head">
        <div><h1 tabIndex={-1}>Apps</h1><p>Install and manage the apps that run on your OMA host. Agents use them to publish, send and track.</p></div>
        <Cushion type="button" size="control" disabled={busy} onClick={() => void load()}><RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" /> Refresh</Cushion>
      </header>
      {selection.invalid && <p className="ds-warn" role="status">Some details in the Apps link are invalid. You can still manage local apps here.</p>}
      {selection.backHref && <p className="ds-note">Installing or starting an app here doesn’t connect it to your campaign. Go back to the campaign’s setup to connect it.</p>}
      {operation && <OperationProgress operation={operation.receipt} title={appProgressTitle(operation.choice, operation.receipt.status)} names={names}
        pollError={pollError} brand={brand} onRetry={retry} onDismiss={() => {
          dismiss();
          if (tracking) void load();
        }} />}
      {loading && !operation && !inventory && <p role="status" className="ds-note">Checking local apps…</p>}
      {unavailable && <section className="ds-warn" data-tone="bad" role="alert"><strong>Local apps unavailable.</strong> {unavailable}</section>}
      {inventory && !inventory.initialized && !setupInProgress && <RuntimeSetup busy={busy} onReview={() => choose({ action: "init" })} />}
      {inventory?.initialized && <>
        {selection.appId && (!selected || (!selected.deployment && !selected.installable)) &&
          <p className="ds-warn" role="status">The requested app is not available in this host’s catalog.</p>}
        {selection.intent === "start" && selected && !selected.deployment &&
          <p className="ds-warn" role="status">{selected.name} is not installed. Install it from the catalog before starting it.</p>}
        <section className="apps-section" aria-labelledby="installed-apps">
          <div className="ds-section-head">
            <h2 id="installed-apps">Installed</h2><span>{installed.length}</span>
            <span className="apps-routing" title={router ? `Traefik ${router.version}` : undefined}>
              App routing · <span data-tone={routerState.tone}>{routerState.label}</span>
            </span>
          </div>
          {installed.length === 0 && <p className="ds-note">No apps are installed yet. Choose one from the catalog to get started.</p>}
          <div className="ds-grid">
            {installed.map((app) => {
              const deployment = app.deployment!;
              const state = appState(deployment.state);
              const highlighted = app.app_id === selection.appId;
              const actions = appCardActions(deployment.state).filter((action) => action !== "init");
              const campaigns = used(app);
              return <article className="ds-panel apps-card" key={deployment.deployment_id} data-selected={highlighted || undefined}>
                <div className="apps-card-head">
                  <AppLogo app={app} />
                  <div><strong>{app.name}</strong><span>Version {deployment.version}</span></div>
                  <span className="ds-status" data-tone={statusTone[state.tone]}><i aria-hidden="true" />{state.label}</span>
                </div>
                {campaigns && <span className="ds-tag">{usedBy(campaigns)}</span>}
                <div className="apps-card-actions">
                  {deployment.url && state.open && <Cushion asChild tone="navy" size="xs">
                    <a href={deployment.url} target="_blank" rel="noopener noreferrer">Open app <ArrowUpRight size={14} strokeWidth={2.6} aria-hidden="true" /></a>
                  </Cushion>}
                  <Cushion type="button" size="xs" disabled={busy} onClick={(event) => {
                    domainsTrigger.current = event.currentTarget;
                    setDomainApp(app);
                  }}>Domains</Cushion>
                  {app.configurable && <Cushion type="button" size="xs" disabled={busy} onClick={(event) => {
                    configTrigger.current = event.currentTarget;
                    setConfigApp(app);
                  }}>Settings</Cushion>}
                  {app.app_id === "wordpress" && deployment.state === "running" && <Cushion type="button" size="xs" disabled={busy} onClick={(event) => {
                    brandTrigger.current = event.currentTarget;
                    setBrandOpen(true);
                  }}>Brand design</Cushion>}
                </div>
                {actions.length > 0 && <div className="ds-quiet-row">
                  {actions.map((action) => <button key={action} type="button" className="ds-quiet"
                    data-tone={action === "remove" ? "danger" : highlighted && selection.intent === action ? "link" : undefined}
                    disabled={busy} onClick={() => choose({ action, app })}>{appActionName[action]}</button>)}
                </div>}
              </article>;
            })}
          </div>
        </section>
        <section className="apps-section" aria-labelledby="catalog-apps">
          <div className="ds-section-head"><h2 id="catalog-apps">Catalog</h2><span>{catalog.length}</span></div>
          {catalog.length === 0 && <p className="ds-note">This host’s catalog has no installable apps.</p>}
          <div className="ds-grid">
            {catalog.map((app) => {
              const highlighted = app.app_id === selection.appId && !app.deployment;
              const campaigns = used(app);
              return <article className="ds-panel apps-card" data-catalog="" key={app.app_id} data-selected={highlighted || undefined}>
                <div className="apps-card-head">
                  <AppLogo app={app} />
                  <div><strong>{app.name}</strong><span>Catalog version {app.version}</span></div>
                  {app.deployment && <span className="ds-status" data-tone="plain">Installed</span>}
                </div>
                <p className="apps-card-desc">{app.description}</p>
                <div className="apps-card-foot">
                  <span>{campaigns ? usedBy(campaigns) : ""}</span>
                  {!app.deployment && <Cushion type="button" tone="mint" size="xs" disabled={busy} data-highlight={highlighted && selection.intent === "install" || undefined}
                    onClick={() => choose({ action: "install", app })}><Download size={14} strokeWidth={2.6} aria-hidden="true" />Install</Cushion>}
                </div>
              </article>;
            })}
          </div>
        </section>
      </>}
      {choice?.action === "install" ? <InstallConfirm app={choice.app} onClose={() => setChoice(undefined)} restoreFocus={focusAppsHeading}
        onAccepted={(receipt) => accepted(receipt, choice)} />
        : choice && <AppReview choice={choice} onClose={() => setChoice(undefined)} onAccepted={accepted} />}
      {configApp && <AppConfigDialog app={configApp} onClose={() => setConfigApp(undefined)} restoreFocus={() => {
        const trigger = configTrigger.current;
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else focusAppsHeading();
      }} />}
      {brandOpen && <AppBrandDialog onClose={() => setBrandOpen(false)} restoreFocus={() => {
        const trigger = brandTrigger.current;
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else focusAppsHeading();
      }} />}
      {domainApp && <AppDomainsDialog app={domainApp} onClose={() => setDomainApp(undefined)} restoreFocus={() => {
        const trigger = domainsTrigger.current;
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else focusAppsHeading();
      }} />}
    </div>
  );
}

const statusTone: Record<string, "good" | "warn" | undefined> = { healthy: "good", warning: "warn" };

function AppLogo({ app }: { app: Pick<LocalApp, "app_id" | "name"> }) {
  const logo = logos[app.app_id]?.src;
  return <span className="ds-ball" aria-hidden="true">
    {/* App logos are small images from the design system. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {logo ? <img src={logo} alt="" /> : <svg width="24" height="24" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="5" fill="none"
      stroke="#C9C2B7" strokeWidth="2" strokeDasharray="3 3" /></svg>}
  </span>;
}

function AppReview({ choice, onClose, onAccepted }: {
  choice: Exclude<AppChoice, { action: "install" }>; onClose: () => void;
  onAccepted: (operation: AppOperation, choice: AppChoice) => void;
}) {
  const autoPreview = choice.action === "init";
  const [plan, setPlan] = useState<AppPreview>();
  const [pending, setPending] = useState(false);
  const [preparing, setPreparing] = useState(autoPreview);
  const [error, setError] = useState<{ text: string; campaigns?: { id: string; name: string }[] }>();
  const title = appActionTitle(choice);
  const deployment = choice.action !== "init" ? choice.app.deployment : undefined;

  useEffect(() => {
    if (!autoPreview) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await appsClient.preview({ action: "init" }, controller.signal);
        if (!controller.signal.aborted) setPlan(next);
      } catch (err) {
        if (!controller.signal.aborted) setError({ text: appsError(err, "Couldn’t load the host plan. Try again.") });
      } finally {
        if (!controller.signal.aborted) setPreparing(false);
      }
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [autoPreview, choice]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || preparing) return;
    setPending(true);
    setError(undefined);
    try {
      if (plan) {
        onAccepted(await appsClient.execute(plan.plan_id), choice);
        return;
      }
      let request: AppPlanRequest;
      if (choice.action === "init") request = { action: "init" };
      else {
        if (!deployment) return;
        request = { action: choice.action, app_id: choice.app.app_id, deployment_id: deployment.deployment_id };
      }
      setPlan(await appsClient.preview(request));
    } catch (err) {
      setError({ text: appsError(err, plan ? "Couldn’t confirm this change. Retrying the same confirmation won’t queue it twice." : "Couldn’t preview this change. Try again."),
        campaigns: err instanceof AppsApiError ? err.campaigns : undefined });
    } finally {
      setPending(false);
    }
  }

  return <HarborDialog title={title} busy={pending} onClose={onClose}
    onCloseAutoFocus={(event) => { event.preventDefault(); focusAppsHeading(); }}
    description={choice.action === "remove" ? "The host will stop and remove this deployment without purging its data. Campaign connections must be switched or disconnected first."
      : choice.action === "init" ? "Review what OMA will configure on this host. Nothing changes until you start setup."
      : "Preview the host changes, then confirm to apply them."}>
    <form onSubmit={submit} className="ds-group">
      {preparing && <p className="ds-note apps-loading" role="status"><LoaderCircle size={16} aria-hidden="true" className="local-apps-spin" /> Getting the plan from the host…</p>}
      {plan && <div className="ds-box" role="status"><h3 className="ds-group-title">What will change</h3>
        {plan.steps.length ? <ol className="ds-list">{plan.steps.map((step, index) => <li key={index}>{step}</li>)}</ol> : <p className="ds-note">The host has no additional steps to show.</p>}
        {choice.action === "remove" && <p className="ds-note">No campaign connections were found. They will be checked again when you confirm.</p>}
      </div>}
      {error && <div className="ds-warn" data-tone="bad" role="alert"><p>{error.text}</p>{error.campaigns?.length ? <ul className="ds-list">
        {error.campaigns.map((campaign) => <li key={campaign.id}><Link href={`/campaigns/${campaign.id}?view=tools`}>{campaign.name}</Link></li>)}
      </ul> : null}</div>}
      <div className="ds-dialog-foot">
        <Cushion type="button" size="control" onClick={onClose} disabled={pending}>Cancel</Cushion>
        {!preparing && <Cushion type="submit" size="control" tone={plan && choice.action === "remove" ? "peach" : "navy"} disabled={pending}>
          {pending ? (plan ? "Starting…" : "Preparing preview…") : plan ? (choice.action === "init" ? "Start setup" : "Confirm") : autoPreview ? "Retry preview" : "Preview changes"}
        </Cushion>}
      </div>
    </form>
  </HarborDialog>;
}
