"use client";

import { ArrowRight, Boxes, Check, CircleAlert, Clock, LoaderCircle, Network, Package, Server, X } from "lucide-react";
import { Cushion } from "@/components/design-system";
import type { AppOperation, AppProgress } from "@/lib/apps";
import type { BrandFollowUp } from "@/lib/use-app-operation";

export function RuntimeSetup({ busy, onReview }: { busy: boolean; onReview: () => void }) {
  return <section className="ds-panel local-apps-runtime" aria-labelledby="runtime-setup-title">
    <div className="local-apps-runtime-intro">
      <span className="local-apps-icon"><Server aria-hidden="true" /></span>
      <div><span className="local-apps-eyebrow">One-time host setup</span>
        <h2 id="runtime-setup-title">Set up apps runtime</h2>
        <p>Prepare this host to install and run apps from the OMA catalog.</p>
      </div>
    </div>
    <div>
      <h3>What setup adds</h3>
      <ul className="local-apps-runtime-features">
        <li><Boxes aria-hidden="true" /><div><strong>App catalog</strong><p>Loads the bundled app definitions.</p></div></li>
        <li><Network aria-hidden="true" /><div><strong>Docker network</strong><p>Creates a network for managed apps.</p></div></li>
        <li><Package aria-hidden="true" /><div><strong>Traefik</strong><p>Downloads and starts the router that serves your apps.</p></div></li>
      </ul>
    </div>
    <div className="local-apps-runtime-footer">
      <p>Requires a running Docker Engine and Docker Compose on the host. This step won’t install any catalog apps.</p>
      <Cushion type="button" tone="navy" size="control" disabled={busy} onClick={onReview}>Review runtime setup <ArrowRight size={16} strokeWidth={2.6} aria-hidden="true" /></Cushion>
    </div>
  </section>;
}

const stageLabels = {
  checking_host: "Checking Docker and the host", preparing_runtime: "Preparing runtime configuration",
  creating_network: "Preparing the Docker network", loading_catalog: "Loading the app catalog",
  checking_ingress: "Checking app routing", checking_capacity: "Checking Docker memory and disk space",
  pausing_agents: "Pausing agent services", syncing_agent_profiles: "Syncing agent profiles", resuming_agents: "Restarting agent services",
  configuring_app: "Preparing configuration", pulling_images: "Downloading images", starting_app: "Starting services",
  setting_up_app: "Running setup", verifying_app: "Checking health", stopping_app: "Stopping services", restarting_app: "Restarting services",
} satisfies Record<AppProgress["stage"], string>;

export function OperationProgress({ operation, title, names, pollError, brand, onRetry, onDismiss }: {
  operation: AppOperation; title: string; names: Map<string, string>; pollError?: string; brand?: BrandFollowUp;
  onRetry: () => void; onDismiss: () => void;
}) {
  const active = operation.status === "queued" || operation.status === "running";
  const steps = operation.progress ?? [];
  const current = steps.at(-1);
  const label = (step: AppProgress) => "app_id" in step
    ? `${stageLabels[step.stage]} · ${names.get(step.app_id) ?? step.app_id}` : stageLabels[step.stage];
  const detail = pollError ? "Progress updates paused. The host may still be working."
    : operation.status === "queued" ? "Waiting for the host to start…"
    : operation.status === "running" ? (current?.status === "running" ? label(current) : "Working on the host…")
    : operation.status === "failed" && current?.status === "failed" ? `Failed at: ${label(current)}` : undefined;
  const Icon = operation.status === "failed" || pollError ? CircleAlert : operation.status === "succeeded" ? Check : operation.status === "queued" ? Clock : LoaderCircle;
  return <section className="ds-panel local-apps-progress" aria-label="Host operation" data-state={pollError ? "paused" : operation.status}>
    <div className="local-apps-progress-heading">
      <span className="local-apps-icon"><Icon aria-hidden="true" className={active && !pollError && operation.status === "running" ? "local-apps-spin" : undefined} /></span>
      <div role="status"><h2>{title}</h2>{detail && <p>{detail}</p>}</div>
      {!active && <button type="button" className="ds-icon-btn" aria-label="Dismiss operation result" onClick={onDismiss}><X size={16} aria-hidden="true" /></button>}
    </div>
    {active && !pollError && <div className="local-apps-progress-track" aria-hidden="true"><span /></div>}
    {steps.length > 0 && <ol className="local-apps-steps" aria-label="Recent host steps">
      {steps.slice(-10).map((step, index) => {
        const StepIcon = step.status === "succeeded" ? Check : step.status === "failed" ? CircleAlert : LoaderCircle;
        return <li key={`${step.stage}-${index}`} data-state={step.status} aria-current={step.status === "running" && !pollError ? "step" : undefined}>
          <StepIcon size={16} aria-hidden="true" className={step.status === "running" && !pollError ? "local-apps-spin" : undefined} /><span>{label(step)}</span>
          <small>{step.status === "succeeded" ? "Done" : step.status === "failed" ? "Failed" : pollError ? "Last seen" : "In progress"}</small>
        </li>;
      })}
    </ol>}
    {operation.status === "failed" && <p role="alert" className="local-apps-progress-message">{operation.error ?? "Check the host app manager for details."}
      {current?.stage === "checking_host" && current.status === "failed" && " Check that Docker Engine is running, Compose is available, and the required port is free."}</p>}
    {pollError && <div className="local-apps-progress-message"><p role="alert">{pollError}</p><div className="local-apps-actions">
      <Cushion type="button" size="xs" onClick={onRetry}>Retry status</Cushion>
      <button type="button" className="ds-quiet" onClick={onDismiss}>Stop watching</button>
    </div></div>}
    {brand && <p className="local-apps-progress-message" data-state={brand.status} role={brand.status === "failed" ? "alert" : "status"}>
      {brand.status === "applying" && <LoaderCircle size={16} aria-hidden="true" className="local-apps-spin" />}
      {brand.status === "applied" && <Check size={16} aria-hidden="true" />} {brand.message}</p>}
    {(!active || pollError) && <small className="local-apps-receipt">Operation ID: {operation.operation_id}</small>}
  </section>;
}
