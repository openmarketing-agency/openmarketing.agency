"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AppOperation, CamofoxStatus } from "@/lib/apps";
import { AppsApiError, appsClient, appsError, type AppPreview } from "@/lib/apps-client";

const active = (operation: AppOperation) => operation.status === "queued" || operation.status === "running";
const stageLabels: Record<string, string> = {
  pulling_images: "Downloading Camofox…",
  starting_app: "Starting the browser service…",
  pausing_agents: "Pausing agent services…",
  stopping_app: "Stopping the browser service…",
  syncing_agent_profiles: "Syncing agent profiles…",
  resuming_agents: "Restarting agent services…",
};

export function CamofoxSettings({ blocked, onBusy, onSettled }: {
  blocked: boolean; onBusy: (busy: boolean) => void; onSettled: () => void;
}) {
  const [status, setStatus] = useState<CamofoxStatus>();
  const [statusError, setStatusError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  const [plan, setPlan] = useState<{ enabled: boolean; preview: AppPreview }>();
  const [operation, setOperation] = useState<AppOperation>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [retry, setRetry] = useState(0);
  const operationId = operation && active(operation) ? operation.operation_id : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void appsClient.camofox(controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setStatus(next);
      setStatusError(undefined);
      setUnavailable(false);
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      setStatus(undefined);
      const unsupported = failure instanceof AppsApiError && failure.status === 404;
      setUnavailable(unsupported);
      setStatusError(unsupported ? "Console management isn’t available on this host." : "Couldn’t check whether Camofox is enabled.");
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!operationId) return;
    const controller = new AbortController();
    let timer = window.setTimeout(poll, 0);
    async function poll() {
      try {
        const next = await appsClient.status(operationId!, controller.signal);
        if (controller.signal.aborted) return;
        setOperation(next);
        setError(undefined);
        if (active(next)) timer = window.setTimeout(poll, 1250);
        else {
          setStatus(undefined);
          setRefresh((n) => n + 1);
          onSettled();
          onBusy(false);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof AppsApiError && failure.status === 404) {
          setOperation(undefined);
          setStatus(undefined);
          setRefresh((n) => n + 1);
          onSettled();
          onBusy(false);
          setError("The host lost this operation’s status. Check the current Camofox setting before trying again.");
        } else setError("Couldn’t check progress. The host may still be working.");
      }
    }
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [operationId, retry, onBusy, onSettled]);

  async function review() {
    if (!status || pending || blocked) return;
    const enabled = !status.enabled;
    setPending(true);
    setOperation(undefined);
    setError(undefined);
    try { setPlan({ enabled, preview: await appsClient.preview({ action: "camofox", enabled }) }); }
    catch (failure) { setError(appsError(failure, "Couldn’t load the Camofox plan.")); }
    finally { setPending(false); }
  }

  async function apply() {
    if (!plan || pending || blocked) return;
    setPending(true);
    setError(undefined);
    onBusy(true);
    try {
      const next = await appsClient.execute(plan.preview.plan_id);
      setOperation(next);
      setPlan(undefined);
      if (!active(next)) {
        setStatus(undefined);
        setRefresh((n) => n + 1);
        onSettled();
        onBusy(false);
      }
    } catch {
      // Keep the same plan so retrying confirmation retrieves the original receipt if it was accepted.
      setError("Couldn’t confirm the change. Try again to check whether the host accepted it.");
      onBusy(false);
    } finally { setPending(false); }
  }

  const currentStep = operation?.progress?.at(-1);
  const state = status?.enabled ? (status.healthy ? "Enabled" : status.running ? "Enabled · not ready" : "Enabled · stopped") : "Disabled";
  return (
    <fieldset className="standalone-model-section" disabled={blocked && !operationId}>
      <legend>Camofox browser (optional)</legend>
      <p className="standalone-model-intro">
        Improve research coverage by letting eligible agents load JavaScript and interact with public pages that basic fetches may miss. Some sites still restrict automated access.
      </p>
      {statusError ? <div className="camofox-settings-actions">
        <p role={unavailable ? "status" : "alert"}>{statusError}</p>
        {!unavailable && <Button type="button" size="sm" variant="outline" onClick={() => setRefresh((n) => n + 1)}>Retry status</Button>}
      </div> : !status ? <p role="status">Checking Camofox…</p> : null}
      {status && !plan && !operationId && <div className="camofox-settings-actions">
        <p role="status">{state}</p>
        <Button type="button" size="sm" variant="outline" disabled={pending || blocked} onClick={review}>
          {pending ? "Loading plan…" : status.enabled ? "Disable Camofox" : "Enable Camofox"}
        </Button>
      </div>}
      {plan && <div className="camofox-settings-plan">
        <strong>{plan.enabled ? "Enable Camofox?" : "Disable Camofox?"}</strong>
        <ol>{plan.preview.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
        <p>Running agent work may be interrupted while services restart.</p>
        <div className="camofox-settings-actions">
          <Button type="button" size="sm" disabled={pending || blocked} onClick={apply}>{pending ? "Confirming…" : "Confirm"}</Button>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setPlan(undefined); setError(undefined); }}>Cancel</Button>
        </div>
      </div>}
      {operationId && <p role="status">{currentStep && stageLabels[currentStep.stage] || "Updating Camofox on the host…"}</p>}
      {operation?.status === "failed" && <p role="alert" className="form-error">
        {operation.error ?? "Camofox could not be changed."}
        {currentStep?.status === "failed" && stageLabels[currentStep.stage] && ` Last step: ${stageLabels[currentStep.stage].replace(/…$/, "")}.`}
      </p>}
      {error && <div className="camofox-settings-actions">
        <p role="alert" className="form-error">{error}</p>
        {operationId && <Button type="button" size="sm" variant="outline" onClick={() => setRetry((n) => n + 1)}>Retry progress</Button>}
      </div>}
    </fieldset>
  );
}
