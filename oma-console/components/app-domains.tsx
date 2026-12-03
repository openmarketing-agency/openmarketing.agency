"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AppDomainChange, AppDomains, LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";
import { CloudflareDashboardLink } from "./cloudflare-dashboard-link";

export function PublicDomainRoutes({ routes, disabled, onChange }: {
  routes: AppDomains["routes"];
  disabled: boolean;
  onChange: (change: AppDomainChange) => Promise<boolean>;
}) {
  if (!routes.length) return <p>This app has no public routes.</p>;

  async function add(event: FormEvent<HTMLFormElement>, route: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const host = String(new FormData(form).get("host") ?? "").trim();
    if (await onChange({ action: "add", route, host })) form.reset();
  }

  return <div className="local-apps-domains">
    <p>If Cloudflare manages your DNS, open DNS Records, select the domain’s zone, and use the exact hostname shown for your route. Confirm the shared ingress target with your operator before adding a DNS record.</p>
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">Where should DNS point?</summary>
      <dl className="mt-2 grid gap-2">
        <div><dt className="font-medium">Direct HTTPS</dt><dd>Point DNS to the public Traefik host.</dd></div>
        <div><dt className="font-medium">External reverse proxy</dt><dd>Point DNS to the public proxy or load balancer and configure it to forward the original hostname.</dd></div>
        <div><dt className="font-medium">Private only</dt><dd>Public DNS alone won’t make the app reachable.</dd></div>
        <div><dt className="font-medium">Tunnel or Managed tunnel</dt><dd>A Console-only tunnel does not publish this app. Ask your operator whether an app-capable public route is configured before adding DNS.</dd></div>
      </dl>
    </details>
    <div><CloudflareDashboardLink page="dns" /></div>
    <p>Saving an alias does not verify public DNS or HTTPS.</p>
    {routes.map(({ name, host, domains }) => <section className="local-apps-plan" key={name} aria-label={`Public route ${name}`}>
      <h3>{name}</h3>
      <p>Default hostname: <strong>{host}</strong></p>
      {domains.length > 0 ? <ul aria-label={`Configured aliases for ${name}`}>
        {domains.map((alias) => <li className="local-apps-domain-row" key={alias}>
          <span>{alias}</span>
          <Button type="button" size="sm" variant="outline" disabled={disabled}
            aria-label={`Remove alias ${alias} from ${name}`}
            onClick={() => void onChange({ action: "remove", route: name, host: alias })}>Remove</Button>
        </li>)}
      </ul> : <p>No aliases configured.</p>}
      <form onSubmit={(event) => void add(event, name)}>
        <label>Alias for {name}
          <Input type="text" name="host" placeholder="app.example.com" maxLength={254} autoCapitalize="none"
            autoComplete="off" spellCheck={false} required disabled={disabled} />
        </label>
        <div className="local-apps-actions"><Button type="submit" disabled={disabled}>Add alias</Button></div>
      </form>
    </section>)}
  </div>;
}

export function AppDomainsDialog({ app, onClose, restoreFocus }: {
  app: Pick<LocalApp, "app_id" | "name">;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [domains, setDomains] = useState<AppDomains>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const next = await appsClient.domains(app, signal);
      if (!signal?.aborted) setDomains(next);
    } catch (err) {
      if (!signal?.aborted) {
        setDomains(undefined);
        setError(appsError(err, "Couldn’t load public routes. Try again."));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [app]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  async function save(change: AppDomainChange) {
    if (saving || loading) return false;
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      setDomains(await appsClient.changeDomain(app, change));
      setNotice(change.action === "add" ? "Domain alias saved." : "Domain alias removed.");
      return true;
    } catch (err) {
      setError(appsError(err, "Couldn’t confirm the domain change. Refresh the list before retrying."));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return <Dialog.Root open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="local-apps-overlay" />
      <Dialog.Content className="local-apps-dialog" onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}>
        <Dialog.Title>Domains for {app.name}</Dialog.Title>
        <Dialog.Description>Manage hostname aliases for public routes only. Default hostnames can’t be changed here.</Dialog.Description>
        <div className="local-apps-domains">
          {loading && <p role="status">Loading public routes…</p>}
          {saving && <p role="status">Saving domain change…</p>}
          {error && <p className="local-apps-note" role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {domains && !loading && <PublicDomainRoutes routes={domains.routes} disabled={saving} onChange={save} />}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" disabled={loading || saving} onClick={() => void load()}>Refresh domains</Button>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Close</Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
