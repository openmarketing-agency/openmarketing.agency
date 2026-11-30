"use client";

import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AppOperation, LocalApp } from "@/lib/apps";
import { AppsApiError, appsClient, appsError } from "@/lib/apps-client";
import "./apps-manager.css";

export function InstallConfirm({ app, valid = true, onClose, onAccepted, restoreFocus }: {
  app: LocalApp; valid?: boolean; onClose: () => void; restoreFocus: () => void;
  onAccepted: (operation: AppOperation) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<"new" | "retry" | "expired">("new");
  const signedPlan = useRef<string>(null);
  const request = useRef<AbortController>(null);
  const settings = app.settings.filter((setting) => setting.required && !setting.default);

  useLayoutEffect(() => () => { request.current?.abort(); }, [app, valid]);

  function close() {
    if (!request.current) onClose();
  }

  async function install(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || request.current || confirmation === "expired") return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(undefined);
    try {
      if (!signedPlan.current) {
        const form = new FormData(event.currentTarget);
        const values = Object.fromEntries(settings.map(({ name }) => [name, String(form.get(name) ?? "")]));
        const plan = await appsClient.preview({ action: "install", app_id: app.app_id,
          ...(settings.length ? { settings: values } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        signedPlan.current = plan.plan_id;
      }
      // A confirmation may already have reached the host; never drop a receipt if
      // the campaign refreshes before the execute response arrives.
      onAccepted(await appsClient.execute(signedPlan.current));
    } catch (err) {
      if (controller.signal.aborted && !signedPlan.current) return;
      const conflict = err instanceof AppsApiError && (err.status === 409
        || Boolean(signedPlan.current && (err.status === 404 || err.status === 422)));
      if (conflict) {
        setConfirmation("expired");
        setError("The app or installation request changed. Close this dialog and refresh before trying again.");
      } else if (signedPlan.current) {
        setConfirmation("retry");
        setError(appsError(err, "Couldn’t confirm installation. Retry to check the same request without starting another install."));
      } else {
        setError(appsError(err, "Couldn’t prepare the installation. Try again."));
      }
    } finally {
      request.current = null;
      setPending(false);
    }
  }

  return <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="local-apps-overlay" />
      <Dialog.Content className="local-apps-dialog" onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <Dialog.Title>Install {app.name}?</Dialog.Title>
        <Dialog.Description>This installs {app.name} and any required dependencies on your OMA host. It won’t connect the app to any campaign.</Dialog.Description>
        <form onSubmit={install}>
          {!valid && <p role="alert">The campaign’s app status changed. Close this dialog and check the latest status.</p>}
          {valid && confirmation === "new" && settings.map((setting) => <label key={setting.name}>{setting.name}
            <Input name={setting.name} type={setting.secret ? "password" : "text"} required readOnly={pending}
              autoComplete={setting.secret ? "new-password" : "off"} maxLength={4096} />
            {setting.description && <small>{setting.description}</small>}
          </label>)}
          {error && <p className="local-apps-note" role="alert">{error}</p>}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" onClick={close} disabled={pending}>
              {!valid || confirmation === "expired" ? "Close" : "Cancel"}
            </Button>
            {valid && confirmation !== "expired" && <Button type="submit" disabled={pending}>
              {pending ? "Starting installation…" : confirmation === "retry" ? "Retry confirmation" : "Install app"}
            </Button>}
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
