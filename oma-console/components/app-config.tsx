"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AppConfig, LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";

type Field = AppConfig["fields"][number];

/** Returns the values to send, or an error naming the first invalid field. Blank passwords keep the saved one. */
export function configValues(fields: Field[], form: FormData): { values: Record<string, string | null> } | { error: string } {
  const values: Record<string, string | null> = {};
  for (const field of fields) {
    const raw = field.type === "boolean" ? (form.get(field.name) ? "true" : "false") : String(form.get(field.name) ?? "").trim();
    if (field.type === "password") {
      if (form.get(`${field.name}__clear`)) values[field.name] = null;
      else if (raw) values[field.name] = raw;
      if (field.required && !raw && !field.set) return { error: `${field.label} is required.` };
      continue;
    }
    if (field.required && !raw && !field.default) return { error: `${field.label} is required.` };
    if (raw && field.type === "number" && !/^\d{1,10}$/.test(raw)) return { error: `${field.label} must be a whole number.` };
    if (raw && field.type === "email" && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(raw)) return { error: `${field.label} must be an email address.` };
    if (raw.length > 512) return { error: `${field.label} is too long.` };
    values[field.name] = raw || null;
  }
  const port = values.SMTP_PORT ?? fields.find((field) => field.name === "SMTP_PORT")?.default;
  const tls = values.SMTP_TLS ?? fields.find((field) => field.name === "SMTP_TLS")?.default;
  if (port === "465" && tls && tls !== "TLS") return { error: "Port 465 needs Encryption set to TLS. For STARTTLS, use port 587." };
  if ((port === "587" || port === "2587") && tls === "TLS") return { error: `Port ${port} needs Encryption set to STARTTLS. For TLS, use port 465.` };
  return { values };
}

function ConfigInput({ field, disabled }: { field: Field; disabled: boolean }) {
  const common = { id: `config-${field.name}`, name: field.name, disabled, "aria-describedby": field.help ? `config-${field.name}-help` : undefined };
  if (field.type === "select") {
    return <select {...common} className="local-apps-select" defaultValue={field.value ?? field.default ?? ""}>
      {!field.required && !field.default && <option value="">Not set</option>}
      {field.options?.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>;
  }
  if (field.type === "boolean") {
    return <input {...common} type="checkbox" defaultChecked={(field.value ?? field.default) === "true"} />;
  }
  if (field.type === "password") {
    return <Input {...common} type="password" autoComplete="new-password" spellCheck={false} maxLength={512}
      placeholder={field.set ? "Saved. Leave blank to keep it." : ""} />;
  }
  return <Input {...common} type={field.type === "number" ? "text" : field.type === "email" ? "email" : "text"}
    inputMode={field.type === "number" ? "numeric" : undefined} autoComplete="off" spellCheck={false} maxLength={512}
    defaultValue={field.value ?? ""} placeholder={field.default ?? ""} />;
}

export function AppConfigForm({ config, disabled, onSave }: {
  config: AppConfig;
  disabled: boolean;
  onSave: (values: Record<string, string | null>) => Promise<boolean>;
}) {
  const [error, setError] = useState<string>();
  const groups = [...new Set(config.fields.map((field) => field.group ?? "Settings"))];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const result = configValues(config.fields, new FormData(form));
    if ("error" in result) { setError(result.error); return; }
    setError(undefined);
    if (await onSave(result.values)) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    }
  }

  return <form className="local-apps-domains local-apps-config-scroll" onSubmit={(event) => void submit(event)}>
    {groups.map((group) => <section className="local-apps-plan" key={group} aria-label={group}>
      <h3>{group}</h3>
      {config.fields.filter((field) => (field.group ?? "Settings") === group).map((field) => <div className="local-apps-config-field" key={field.name}>
        <label htmlFor={`config-${field.name}`}>{field.label}{field.required ? "" : " (optional)"}</label>
        <ConfigInput field={field} disabled={disabled} />
        {field.help && <p id={`config-${field.name}-help`}>{field.help}</p>}
        {field.type === "password" && field.set && !field.required && <label>
          <input type="checkbox" name={`${field.name}__clear`} disabled={disabled} /> Remove the saved {field.label.toLowerCase()}
        </label>}
      </div>)}
    </section>)}
    {error && <p className="local-apps-note" role="alert">{error}</p>}
    <div className="local-apps-actions"><Button type="submit" disabled={disabled}>Save and apply</Button></div>
  </form>;
}

export function AppConfigDialog({ app, onClose, restoreFocus }: {
  app: Pick<LocalApp, "app_id" | "name">;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [config, setConfig] = useState<AppConfig>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    try {
      const next = await appsClient.config(app, signal);
      if (!signal?.aborted) setConfig(next);
    } catch (err) {
      if (!signal?.aborted) { setConfig(undefined); setError(appsError(err, "Couldn’t load this app’s settings. Try again.")); }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [app]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  async function save(values: Record<string, string | null>) {
    if (saving || loading || !config?.deployment_id) return false;
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setConfig(await appsClient.changeConfig(app, { deployment_id: config.deployment_id, values }));
      setNotice(`${app.name} accepted the settings.`);
      return true;
    } catch (err) {
      setError(appsError(err, "Couldn’t confirm the settings. Reload them before retrying."));
      return false;
    } finally {
      setSaving(false);
    }
  }

  const last = config?.last_config;
  return <Dialog.Root open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="local-apps-overlay" />
      <Dialog.Content className="local-apps-dialog" onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <Dialog.Title>Settings for {app.name}</Dialog.Title>
        <Dialog.Description>
          Saved on this host and applied to {app.name} directly. Campaign agents can change these settings too, but can’t read saved passwords.
        </Dialog.Description>
        <div className="local-apps-domains">
          {loading && <p role="status">Loading settings…</p>}
          {saving && <p role="status">Applying settings in {app.name}…</p>}
          {error && <p className="local-apps-note" role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {last && !saving && <p>{last.ok ? "Last applied" : "Last attempt failed"} {new Date(last.at).toLocaleString()}
            {last.by?.startsWith("agent:") ? ` by the agent ${last.by.slice(6)}` : last.by === "operator" ? " from the Console" : ""}.</p>}
          {config && !loading && <AppConfigForm config={config} disabled={saving} onSave={save} />}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Close</Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
