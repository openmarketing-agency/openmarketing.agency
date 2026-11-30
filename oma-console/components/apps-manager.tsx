"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DEPLOYMENT_NAME_MAX, type AppAction, type AppInventory, type AppOperation, type AppPlanRequest, type LocalApp } from "@/lib/apps";
import { AppsApiError, appsClient, appsError, type AppPreview } from "@/lib/apps-client";
import { appCardActions, appState, type AppsSelection } from "@/lib/apps-view";

const actionName: Record<AppAction, string> = {
  init: "Set up local apps", install: "Install", start: "Start", stop: "Stop", restart: "Restart", rename: "Rename", remove: "Remove",
};
const operationState = { queued: "Queued", running: "Running", succeeded: "Completed", failed: "Failed" };
type ChosenAction = { action: "init" } | { action: Exclude<AppAction, "init">; app: LocalApp };
type Tracking = { id: string; title: string };
type Notice = { text: string; error: boolean };

function actionTitle(choice: ChosenAction) {
  return choice.action === "init" ? actionName.init : `${actionName[choice.action]} ${choice.app.deployment?.deployment_name ?? choice.app.name}`;
}

export function AppsManager({ selection }: { selection: AppsSelection }) {
  const [inventory, setInventory] = useState<AppInventory>();
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState<string>();
  const [choice, setChoice] = useState<ChosenAction>();
  const [tracking, setTracking] = useState<Tracking>();
  const [operation, setOperation] = useState<AppOperation>();
  const [pollError, setPollError] = useState<string>();
  const [pollAttempt, setPollAttempt] = useState(0);
  const [notice, setNotice] = useState<Notice>();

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

  const finish = useCallback(async (current: AppOperation, title: string, signal?: AbortSignal) => {
    const error = current.status === "failed";
    setNotice({ text: error ? `${title} failed. ${current.error ?? "Check the host app manager."} Operation: ${current.operation_id}` : `${title} completed.`, error });
    await load(signal);
    if (!signal?.aborted) setTracking(undefined);
  }, [load]);

  useEffect(() => {
    if (!tracking) return;
    const controller = new AbortController();
    let timer = window.setTimeout(poll, 1000);
    async function poll() {
      if (!tracking || controller.signal.aborted) return;
      try {
        const current = await appsClient.status(tracking.id, controller.signal);
        if (controller.signal.aborted) return;
        setOperation(current);
        if (current.status === "queued" || current.status === "running") timer = window.setTimeout(poll, 1500);
        else await finish(current, tracking.title, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) setPollError(appsError(error, "Couldn’t check progress. The operation may still be running."));
      }
    }
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [finish, pollAttempt, tracking]);

  function accepted(current: AppOperation, title: string) {
    setChoice(undefined);
    setPollError(undefined);
    setOperation(current);
    if (current.status === "queued" || current.status === "running") setTracking({ id: current.operation_id, title });
    else void finish(current, title);
  }

  const installed = inventory?.apps.filter((app) => app.deployment) ?? [];
  const catalog = inventory?.apps.filter((app) => app.installable) ?? [];
  const selected = inventory?.apps.find((app) => app.app_id === selection.appId);
  const busy = loading || !!tracking || !!choice;
  const choose = (next: ChosenAction) => { setNotice(undefined); setChoice(next); };
  return (
    <div className="local-apps">
      {selection.backHref && <Link href={selection.backHref} className="local-apps-back"><ArrowLeft size={16} aria-hidden="true" /> Back to campaign tools</Link>}
      <header className="local-apps-heading">
        <div><h1 tabIndex={-1}>Apps</h1><p>Install and manage apps that run on your OMA host.</p></div>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void load()}><RefreshCw aria-hidden="true" /> Refresh</Button>
      </header>
      {selection.invalid && <p className="local-apps-note" role="status">Some details in the Apps link are invalid. You can still manage local apps here.</p>}
      {selection.backHref && <p className="local-apps-note">Installing or starting an app here does not connect it to your campaign. Return to campaign tools to connect it.</p>}
      {notice && <p className="local-apps-note" role={notice.error ? "alert" : "status"}>{notice.text}</p>}
      {tracking && operation && <section aria-label="App operation" className="local-apps-note">
        <p role="status"><strong>{tracking.title}:</strong> {operationState[operation.status]} · Operation {operation.operation_id}</p>
        {pollError && <><p role="alert">{pollError}</p><div className="local-apps-actions">
          <Button type="button" variant="outline" onClick={() => { setPollError(undefined); setPollAttempt((n) => n + 1); }}>Retry status</Button>
          <Button type="button" variant="ghost" onClick={() => { setTracking(undefined); void load(); }}>Stop watching</Button>
        </div></>}
      </section>}
      {loading && <p role="status" className="local-apps-note">Checking local apps…</p>}
      {unavailable && <section className="local-apps-note" role="alert"><h2>Local apps unavailable</h2><p>{unavailable}</p></section>}
      {inventory && !inventory.initialized && <section className="local-apps-note">
        <h2>Set up local apps</h2><p>Initialize the app manager on this host before installing apps.</p>
        <Button type="button" disabled={busy} onClick={() => choose({ action: "init" })}>Review setup</Button>
      </section>}
      {inventory?.initialized && <>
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
                <div className="local-apps-card-heading"><h3>{deployment.deployment_name}</h3><span className="local-apps-state" data-tone={state.tone}>{state.label}</span></div>
                <p>{app.name} · Version {deployment.version}</p>
                <div className="local-apps-actions">
                  {deployment.url && state.open && <Button asChild variant="outline"><a href={deployment.url} target="_blank" rel="noopener noreferrer">Open app <ArrowUpRight aria-hidden="true" /></a></Button>}
                  {appCardActions(deployment.state).map((action) => action !== "init" && <Button key={action} type="button"
                    variant={highlighted && selection.intent === action ? "default" : action === "remove" ? "ghost" : "outline"}
                    disabled={busy} onClick={() => choose({ action, app })}>{actionName[action]}</Button>)}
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
      {choice && <AppReview choice={choice} onClose={() => setChoice(undefined)} onAccepted={accepted} />}
    </div>
  );
}

function AppReview({ choice, onClose, onAccepted }: { choice: ChosenAction; onClose: () => void; onAccepted: (operation: AppOperation, title: string) => void }) {
  const [plan, setPlan] = useState<AppPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ text: string; campaigns?: { id: string; name: string }[] }>();
  const title = actionTitle(choice);
  const app = choice.action !== "init" ? choice.app : undefined;
  const deployment = app?.deployment;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(undefined);
    try {
      if (plan) {
        onAccepted(await appsClient.execute(plan.plan_id), title);
        return;
      }
      let request: AppPlanRequest;
      if (choice.action === "init") request = { action: "init" };
      else if (choice.action === "install") {
        const settings = Object.fromEntries(choice.app.settings.flatMap(({ name }) => {
          const value = String(form.get(name) ?? "");
          return value ? [[name, value]] : [];
        }));
        request = { action: "install", app_id: choice.app.app_id, settings };
      } else {
        if (!deployment) return;
        const target = { app_id: choice.app.app_id, deployment_id: deployment.deployment_id };
        request = choice.action === "rename"
          ? { action: "rename", ...target, deployment_name: String(form.get("deployment_name") ?? "").trim() }
          : { action: choice.action, ...target };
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
        document.querySelector<HTMLHeadingElement>(".local-apps h1")?.focus();
      }}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description>
          {choice.action === "remove" ? "The host will stop and remove this deployment without purging its data. Campaign connections must be switched or disconnected first."
            : "Preview the host changes, then confirm to apply them."}
        </Dialog.Description>
        <form onSubmit={submit}>
          {!plan && choice.action === "rename" && <label>Deployment name<Input name="deployment_name" maxLength={DEPLOYMENT_NAME_MAX} defaultValue={deployment?.deployment_name} required /></label>}
          {!plan && choice.action === "install" && app?.settings.map((setting) => <label key={setting.name}>{setting.name}
            <Input name={setting.name} type={setting.secret ? "password" : "text"} placeholder={setting.default || undefined}
              required={setting.required && !setting.default} autoComplete={setting.secret ? "new-password" : "off"} maxLength={4096} />
            {setting.description && <small>{setting.description}</small>}
          </label>)}
          {plan && <div className="local-apps-plan" role="status"><h3>Plan</h3>
            {plan.steps.length ? <ol>{plan.steps.map((step, index) => <li key={index}>{step}</li>)}</ol> : <p>The host has no additional steps to show.</p>}
            {choice.action === "remove" && <p>No campaign connections were found. They will be checked again when you confirm.</p>}
          </div>}
          {error && <div className="local-apps-note" role="alert"><p>{error.text}</p>{error.campaigns?.length ? <ul>
            {error.campaigns.map((campaign) => <li key={campaign.id}><Link href={`/campaigns/${campaign.id}?view=tools`}>{campaign.name}</Link></li>)}
          </ul> : null}</div>}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button type="submit" variant={plan && choice.action === "remove" ? "destructive" : "default"} disabled={pending}>
              {pending ? (plan ? "Confirming…" : "Preparing preview…") : plan ? "Confirm" : "Preview changes"}
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
