"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, LoaderCircle, RefreshCw, Server } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AppInventory, AppOperation, AppPlanRequest, LocalApp } from "@/lib/apps";
import { AppsApiError, appsClient, appsError, type AppPreview } from "@/lib/apps-client";
import { appCardActions, appState, type AppsSelection } from "@/lib/apps-view";
import { appActionName, appActionTitle, appProgressTitle, type AppChoice, useAppOperation } from "@/lib/use-app-operation";
import { OperationProgress, RuntimeSetup } from "./apps-runtime";
import { AppBrandDialog } from "./app-brand";
import { AppConfigDialog } from "./app-config";
import { AppDomainsDialog } from "./app-domains";
import { InstallConfirm } from "./install-confirm";

function focusAppsHeading() {
  document.querySelector<HTMLHeadingElement>(".local-apps h1")?.focus();
}

export function AppsManager({ selection }: { selection: AppsSelection }) {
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
  return (
    <div className="local-apps">
      {selection.backHref && <Link href={selection.backHref} className="local-apps-back"><ArrowLeft size={16} aria-hidden="true" /> Back to campaign tools</Link>}
      <header className="local-apps-heading">
        <div><h1 tabIndex={-1}>Apps</h1><p>Install and manage apps that run on your OMA host.</p></div>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void load()}><RefreshCw aria-hidden="true" /> Refresh</Button>
      </header>
      {selection.invalid && <p className="local-apps-note" role="status">Some details in the Apps link are invalid. You can still manage local apps here.</p>}
      {selection.backHref && <p className="local-apps-note">Installing or starting an app here does not connect it to your campaign. Return to campaign tools to connect it.</p>}
      {operation && <OperationProgress operation={operation.receipt} title={appProgressTitle(operation.choice, operation.receipt.status)} names={names}
        pollError={pollError} brand={brand} onRetry={retry} onDismiss={() => {
          dismiss();
          if (tracking) void load();
        }} />}
      {loading && !operation && <p role="status" className="local-apps-note">Checking local apps…</p>}
      {unavailable && <section className="local-apps-note" role="alert"><h2>Local apps unavailable</h2><p>{unavailable}</p></section>}
      {inventory && !inventory.initialized && !setupInProgress && <RuntimeSetup busy={busy} onReview={() => choose({ action: "init" })} />}
      {inventory?.initialized && <>
        <section className="local-apps-runtime-status" aria-label="Apps runtime">
          <span className="local-apps-icon"><Server aria-hidden="true" /></span>
          <div><strong>Apps runtime</strong><p>Traefik · App routing{router ? ` · Version ${router.version}` : ""}</p></div>
          <span className="local-apps-state" data-tone={routerState.tone}>{routerState.label}</span>
        </section>
        {selection.appId && (!selected || (!selected.deployment && !selected.installable)) &&
          <p className="local-apps-note" role="status">The requested app is not available in this host’s catalog.</p>}
        {selection.intent === "start" && selected && !selected.deployment &&
          <p className="local-apps-note" role="status">{selected.name} is not installed. Install it from the catalog before starting it.</p>}
        <section aria-labelledby="installed-apps">
          <h2 id="installed-apps">Installed</h2>
          {installed.length === 0 && <p className="local-apps-note">No apps are installed. Choose one from the catalog to get started.</p>}
          <div className="local-apps-grid">
            {installed.map((app) => {
              const deployment = app.deployment!;
              const state = appState(deployment.state);
              const highlighted = app.app_id === selection.appId;
              return <article className="local-apps-card" key={deployment.deployment_id} data-selected={highlighted || undefined}>
                <div className="local-apps-card-heading"><h3>{app.name}</h3><span className="local-apps-state" data-tone={state.tone}>{state.label}</span></div>
                <p>Version {deployment.version}</p>
                <div className="local-apps-actions">
                  {deployment.url && state.open && <Button asChild variant="outline"><a href={deployment.url} target="_blank" rel="noopener noreferrer">Open app <ArrowUpRight aria-hidden="true" /></a></Button>}
                  <Button type="button" variant="outline" disabled={busy} onClick={(event) => {
                    domainsTrigger.current = event.currentTarget;
                    setDomainApp(app);
                  }}>Domains</Button>
                  {app.configurable && <Button type="button" variant="outline" disabled={busy} onClick={(event) => {
                    configTrigger.current = event.currentTarget;
                    setConfigApp(app);
                  }}>Settings</Button>}
                  {app.app_id === "wordpress" && deployment.state === "running" && <Button type="button" variant="outline" disabled={busy} onClick={(event) => {
                    brandTrigger.current = event.currentTarget;
                    setBrandOpen(true);
                  }}>Brand design</Button>}
                  {appCardActions(deployment.state).map((action) => action !== "init" && <Button key={action} type="button"
                    variant={highlighted && selection.intent === action ? "default" : action === "remove" ? "ghost" : "outline"}
                    disabled={busy} onClick={() => choose({ action, app })}>{appActionName[action]}</Button>)}
                </div>
              </article>;
            })}
          </div>
        </section>
        <section aria-labelledby="catalog-apps">
          <h2 id="catalog-apps">Catalog</h2>
          {catalog.length === 0 && <p className="local-apps-note">This host’s catalog has no installable apps.</p>}
          <div className="local-apps-grid">
            {catalog.map((app) => {
              const highlighted = app.app_id === selection.appId && !app.deployment;
              return <article className="local-apps-card" key={app.app_id} data-selected={highlighted || undefined}>
                <div className="local-apps-card-heading"><h3>{app.name}</h3>{app.deployment && <span className="local-apps-state">Installed</span>}</div>
                <p>{app.description}</p><p>Catalog version {app.version}</p>
                {!app.deployment && <div className="local-apps-actions"><Button type="button" variant={highlighted && selection.intent === "install" ? "default" : "outline"}
                  disabled={busy} onClick={() => choose({ action: "install", app })}>Install</Button></div>}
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

  return <Dialog.Root open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="local-apps-overlay" />
      <Dialog.Content className="local-apps-dialog" onCloseAutoFocus={(event) => {
        event.preventDefault();
        focusAppsHeading();
      }}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description>
          {choice.action === "remove" ? "The host will stop and remove this deployment without purging its data. Campaign connections must be switched or disconnected first."
            : choice.action === "init" ? "Review what OMA will configure on this host. Nothing changes until you start setup."
            : "Preview the host changes, then confirm to apply them."}
        </Dialog.Description>
        <form onSubmit={submit}>
          {preparing && <p className="local-apps-preview-loading" role="status"><LoaderCircle size={16} aria-hidden="true" className="local-apps-spin" /> Getting the plan from the host…</p>}
          {plan && <div className="local-apps-plan" role="status"><h3>What will change</h3>
            {plan.steps.length ? <ol>{plan.steps.map((step, index) => <li key={index}>{step}</li>)}</ol> : <p>The host has no additional steps to show.</p>}
            {choice.action === "remove" && <p>No campaign connections were found. They will be checked again when you confirm.</p>}
          </div>}
          {error && <div className="local-apps-note" role="alert"><p>{error.text}</p>{error.campaigns?.length ? <ul>
            {error.campaigns.map((campaign) => <li key={campaign.id}><Link href={`/campaigns/${campaign.id}?view=tools`}>{campaign.name}</Link></li>)}
          </ul> : null}</div>}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
            {!preparing && <Button type="submit" variant={plan && choice.action === "remove" ? "destructive" : "default"} disabled={pending}>
              {pending ? (plan ? "Starting…" : "Preparing preview…") : plan ? (choice.action === "init" ? "Start setup" : "Confirm") : autoPreview ? "Retry preview" : "Preview changes"}
            </Button>}
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
