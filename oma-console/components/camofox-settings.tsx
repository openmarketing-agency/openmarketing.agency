"use client";

import { useEffect, useState } from "react";
import { Cushion } from "@/components/design-system";
import { CAMOFOX_MANAGEMENT_GUIDANCE, type AppOperation, type CamofoxStatus } from "@/lib/apps";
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
      setStatus(next ?? undefined);
      setStatusError(undefined);
      setUnavailable(next === null);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setStatus(undefined);
      setUnavailable(false);
      setStatusError("Couldn’t check whether Camofox is enabled. Try again or ask your operator to check the host app manager.");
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
    <fieldset className="ds-panel ds-section" disabled={blocked && !operationId}>
      <legend className="sr-only">Camofox browser (optional)</legend>
      <div className="ds-section-title">
        <h3 aria-hidden="true">Research browser <small>optional</small></h3>
        {status && !plan && !operationId && <span className="ds-status" data-tone={status.enabled ? (status.healthy ? "good" : "warn") : undefined}>
          <i aria-hidden="true" />{state}
        </span>}
      </div>
      <p className="ds-lead">
        A private Camofox browser that lets agents load JavaScript and read public pages that block plain requests. Improve research coverage this way; some sites still restrict automated access.
      </p>
      {unavailable ? <p className="ds-note" role="status">{CAMOFOX_MANAGEMENT_GUIDANCE}</p> : statusError ? <div className="ds-row">
        <p className="ds-problem" role="alert">{statusError}</p>
        <Cushion type="button" size="xs" onClick={() => setRefresh((n) => n + 1)}>Retry status</Cushion>
      </div> : !status ? <p className="ds-note" role="status">Checking Camofox…</p> : null}
      {status && !plan && !operationId && <div className="ds-row">
        <p className="sr-only" role="status">{state}</p>
        <Cushion type="button" size="xs" disabled={pending || blocked} onClick={review}>
          {pending ? "Loading plan…" : status.enabled ? "Turn off the browser" : "Turn on the browser"}
        </Cushion>
      </div>}
      {plan && <div className="ds-box">
        <strong>{plan.enabled ? "Turn on Camofox?" : "Turn off Camofox?"}</strong>
        <ol className="ds-list">{plan.preview.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
        <p className="ds-note">Running agent work may be interrupted while services restart.</p>
        <div className="ds-row">
          <Cushion type="button" tone="navy" size="xs" disabled={pending || blocked} onClick={apply}>{pending ? "Confirming…" : "Confirm"}</Cushion>
          <button type="button" className="ds-quiet" disabled={pending} onClick={() => { setPlan(undefined); setError(undefined); }}>Cancel</button>
        </div>
      </div>}
      {operationId && <p className="ds-saved" role="status">{currentStep && stageLabels[currentStep.stage] || "Updating Camofox on the host…"}</p>}
      {operation?.status === "failed" && <p role="alert" className="ds-problem">
        {operation.error ?? "Camofox could not be changed."}
        {currentStep?.status === "failed" && stageLabels[currentStep.stage] && ` Last step: ${stageLabels[currentStep.stage].replace(/…$/, "")}.`}
      </p>}
      {error && <div className="ds-row">
        <p role="alert" className="ds-problem">{error}</p>
        {operationId && <Cushion type="button" size="xs" onClick={() => setRetry((n) => n + 1)}>Retry progress</Cushion>}
      </div>}
    </fieldset>
  );
}
