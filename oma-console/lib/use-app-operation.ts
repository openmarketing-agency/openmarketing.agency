import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AppAction, AppOperation, LocalApp } from "./apps";
import { AppsApiError, appsClient, appsError } from "./apps-client";

/** Applying the saved brand to WordPress right after it is installed. */
export type BrandFollowUp = { status: "applying" | "applied" | "failed"; message: string };

export async function applyBrandAfterInstall(update: (next: BrandFollowUp | undefined) => void) {
  update({ status: "applying", message: "Applying your brand design to WordPress…" });
  try {
    const preview = await appsClient.wordpressBrand();
    if (preview.deployment?.state !== "running") {
      update({ status: "failed", message: "Your brand design was not applied because WordPress is not running yet. Start it, then use Brand design." });
      return;
    }
    await appsClient.applyWordPressBrand(preview.deployment.deploymentId);
    update({ status: "applied", message: "WordPress uses your brand design." });
  } catch (error) {
    // No saved brand: WordPress keeps the default design, and Brand design applies one later.
    if (error instanceof AppsApiError && error.status === 404) update(undefined);
    else update({ status: "failed", message: `${appsError(error, "Your brand design was not applied.")} Use Brand design to try again.` });
  }
}

export const appActionName: Record<AppAction, string> = {
  init: "Set up apps runtime", install: "Install", start: "Start", stop: "Stop", restart: "Restart", remove: "Remove",
};
export type AppChoice = { action: "init" } | { action: "install"; app: LocalApp }
  | { action: Exclude<AppAction, "init" | "install">; app: LocalApp };

export function appActionTitle(choice: AppChoice) {
  return choice.action === "init" ? appActionName.init : `${appActionName[choice.action]} ${choice.app.name}`;
}

export function appProgressTitle(choice: AppChoice, status: AppOperation["status"]) {
  if (status === "failed") return `${appActionTitle(choice)} failed`;
  if (status === "succeeded") return choice.action === "init" ? "Apps runtime setup complete"
    : choice.action === "install" ? `${choice.app.name} installed` : `${appActionTitle(choice)} completed`;
  return choice.action === "init" ? "Setting up the apps runtime"
    : choice.action === "install" ? `Installing ${choice.app.name}` : appActionTitle(choice);
}

function active(operation: AppOperation) {
  return operation.status === "queued" || operation.status === "running";
}

/** Track the accepted receipt independently of the review and refreshed inventory. */
export function useAppOperation(onFinished: () => void) {
  const [operation, setOperation] = useState<{ receipt: AppOperation; choice: AppChoice }>();
  const [pollError, setPollError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [brand, setBrand] = useState<BrandFollowUp>();
  const brandRun = useRef(0);
  const tracking = operation && active(operation.receipt) ? operation.receipt.operation_id : undefined;
  function completed(receipt: AppOperation, choice: AppChoice | undefined) {
    onFinished();
    if (receipt.status === "succeeded" && choice?.action === "install" && choice.app.app_id === "wordpress") {
      const run = ++brandRun.current;
      void applyBrandAfterInstall((next) => { if (brandRun.current === run) setBrand(next); });
    }
  }
  const finish = useEffectEvent((receipt: AppOperation) => completed(receipt, operation?.choice));

  useEffect(() => {
    if (!tracking) return;
    const controller = new AbortController();
    let timer = window.setTimeout(poll, 0);
    async function poll() {
      if (!tracking || controller.signal.aborted) return;
      let receipt: AppOperation;
      try {
        receipt = await appsClient.status(tracking, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) setPollError(appsError(error, "Couldn’t check progress. The operation may still be running."));
        return;
      }
      if (controller.signal.aborted) return;
      setOperation((previous) => previous?.receipt.operation_id === tracking ? { ...previous, receipt } : previous);
      setPollError(undefined);
      if (active(receipt)) timer = window.setTimeout(poll, 1250);
      else finish(receipt);
    }
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [attempt, tracking]);

  function accept(receipt: AppOperation, choice: AppChoice) {
    setPollError(undefined);
    brandRun.current++;
    setBrand(undefined);
    setOperation({ receipt, choice });
    if (!active(receipt)) completed(receipt, choice);
  }
  function dismiss() {
    setOperation(undefined);
    setPollError(undefined);
    brandRun.current++;
    setBrand(undefined);
  }
  return { operation, tracking, pollError, brand, accept, dismiss, retry: () => setAttempt((n) => n + 1) };
}
