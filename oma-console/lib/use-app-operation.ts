import { useEffect, useEffectEvent, useState } from "react";
import type { AppAction, AppOperation, LocalApp } from "./apps";
import { appsClient, appsError } from "./apps-client";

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
  const tracking = operation && active(operation.receipt) ? operation.receipt.operation_id : undefined;
  const finish = useEffectEvent(onFinished);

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
      else finish();
    }
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [attempt, tracking]);

  function accept(receipt: AppOperation, choice: AppChoice) {
    setPollError(undefined);
    setOperation({ receipt, choice });
    if (!active(receipt)) onFinished();
  }
  function dismiss() {
    setOperation(undefined);
    setPollError(undefined);
  }
  return { operation, tracking, pollError, accept, dismiss, retry: () => setAttempt((n) => n + 1) };
}
