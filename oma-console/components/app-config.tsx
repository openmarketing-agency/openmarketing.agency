"use client";

import { Lock } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { HarborDialog, Cushion } from "@/components/design-system";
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
  const [replacing, setReplacing] = useState(false);
  const common = { id: `config-${field.name}`, name: field.name, disabled, "aria-describedby": field.help ? `config-${field.name}-help` : undefined };
  if (field.type === "select") {
    return <select {...common} className="ds-input" defaultValue={field.value ?? field.default ?? ""}>
      {!field.required && !field.default && <option value="">Not set</option>}
      {field.options?.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>;
  }
  if (field.type === "boolean") {
    return <input {...common} type="checkbox" className="apps-config-check" defaultChecked={(field.value ?? field.default) === "true"} />;
  }
  if (field.type === "password") {
    // A saved password stays hidden until the owner chooses to replace it; blank keeps it.
    if (field.set && !replacing) {
      return <div className="ds-secret">
        <Lock size={14} strokeWidth={2.4} aria-hidden="true" />Saved and hidden
        <button type="button" className="ds-quiet" disabled={disabled} onClick={() => setReplacing(true)}>Replace</button>
      </div>;
    }
    return <input {...common} className="ds-input" type="password" autoComplete="new-password" spellCheck={false} maxLength={512}
      autoFocus={replacing} placeholder={field.set ? "Leave blank to keep the saved one" : ""} />;
  }
  return <input {...common} className="ds-input" type={field.type === "email" ? "email" : "text"}
    inputMode={field.type === "number" ? "numeric" : undefined} autoComplete="off" spellCheck={false} maxLength={512}
    defaultValue={field.value ?? ""} placeholder={field.default ?? ""} />;
}

export function AppConfigForm({ config, disabled, onSave, id, children }: {
  config: AppConfig;
  disabled: boolean;
  onSave: (values: Record<string, string | null>) => Promise<boolean>;
  id?: string;
  /** Shown after the fields, before any error: the last time the settings were applied. */
  children?: ReactNode;
}) {
  const [error, setError] = useState<string>();
  const [round, setRound] = useState(0);
  const groups = [...new Set(config.fields.map((field) => field.group ?? "Settings"))];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const result = configValues(config.fields, new FormData(form));
    if ("error" in result) { setError(result.error); return; }
    setError(undefined);
    if (await onSave(result.values)) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
      // Saved passwords fold back to "Saved and hidden".
      setRound((value) => value + 1);
    }
  }

  // Plain fields sit two to a row (a host and its port, two choices); a field with help, a password or a switch takes the row.
  const half = (field: Field) => !field.help && !["password", "boolean"].includes(field.type);
  return <form id={id} className="ds-group apps-config" onSubmit={(event) => void submit(event)}>
    {groups.map((group) => {
      const fields = config.fields.filter((field) => (field.group ?? "Settings") === group);
      const rows: Field[][] = [];
      for (const field of fields) {
        const last = rows.at(-1);
        if (half(field) && last?.length === 1 && half(last[0])) last.push(field);
        else rows.push([field]);
      }
      return <section className="ds-group" key={group} aria-label={group}>
        <h3 className="ds-group-title">{group}</h3>
        {rows.map((row) => <div key={row[0].name} className={row.length > 1 ? "ds-two" : undefined}>
          {row.map((field) => <div className="ds-field" key={`${field.name}-${round}`}>
            {field.type === "boolean" ? <label className="ds-check"><ConfigInput field={field} disabled={disabled} />{field.label}</label> : <>
              <label htmlFor={`config-${field.name}`}>{field.label}{field.required ? "" : <span className="apps-optional"> optional</span>}</label>
              <ConfigInput field={field} disabled={disabled} />
            </>}
            {field.help && <small id={`config-${field.name}-help`}>{field.help}</small>}
            {field.type === "password" && field.set && !field.required && <label className="ds-check apps-clear">
              <input type="checkbox" name={`${field.name}__clear`} disabled={disabled} /> Remove the saved {field.label.toLowerCase()}
            </label>}
          </div>)}
        </div>)}
      </section>;
    })}
    {children}
    {error && <p className="ds-problem" role="alert">{error}</p>}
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
  const formId = useId();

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
  return <HarborDialog title={<>Settings for {app.name}</>} busy={saving} onClose={onClose}
    onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
    description={<>Saved on this host and applied to {app.name} directly. Campaign agents can change these too, but they can’t read saved passwords.</>}>
    {loading && <p className="ds-note" role="status">Loading settings…</p>}
    {error && <p className="ds-problem" role="alert">{error}</p>}
    {config && !loading && <AppConfigForm id={formId} config={config} disabled={saving} onSave={save}>
      {last && !saving && <p className="ds-note">{last.ok ? "Last applied" : "Last attempt failed"} {new Date(last.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        {last.by?.startsWith("agent:") ? ` by the agent ${last.by.slice(6)}` : last.by === "operator" ? " from the Console" : ""}.</p>}
    </AppConfigForm>}
    <div className="ds-dialog-foot">
      <p className={saving || notice ? "ds-saved" : "sr-only"} role="status">{saving ? `Applying in ${app.name}…` : notice}</p>
      <Cushion type="button" size="control" disabled={saving} onClick={onClose}>Close</Cushion>
      {config && !loading && <Cushion type="submit" form={formId} tone="navy" size="control" disabled={saving}>Save</Cushion>}
    </div>
  </HarborDialog>;
}
