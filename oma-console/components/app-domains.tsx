"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AppDomainChange, AppDomains, LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";
import { CloudflareDashboardLink } from "./cloudflare-dashboard-link";
import { requestHosting, type HostingStatus } from "./hosting-settings";

type PublicationHosting = Pick<HostingStatus, "mode" | "origin">;

function DomainStepTitle({ number, title }: { number: number; title: string }) {
  return <h3 className="flex items-center gap-2 font-semibold">
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs text-secondary-foreground">{number}</span>{` ${title}`}
  </h3>;
}

function PublicationGuide({ mode, action, cloudflare, children }: {
  mode: string;
  action: ReactNode;
  cloudflare?: "dns" | "tunnels";
  children?: ReactNode;
}) {
  return <>
    <p><strong>{mode}:</strong> {action}</p>
    {cloudflare && <div><CloudflareDashboardLink page={cloudflare} /></div>}
    {children && <details className="text-muted-foreground">
      <summary className="w-fit cursor-pointer font-medium">Setup details</summary>
      <div className="mt-2">{children}</div>
    </details>}
  </>;
}

function DomainPublication({ hosting }: { hosting?: PublicationHosting }) {
  switch (hosting?.mode) {
    case "direct": return <PublicationGuide mode="Direct HTTPS" action="Point DNS to the public Traefik host." cloudflare="dns">
      <p>Create a DNS record for the exact alias you saved. App traffic uses the Traefik listener shared with the Console.</p>
    </PublicationGuide>;
    case "external": return <PublicationGuide mode="External reverse proxy" action="Point DNS to the public proxy or load balancer." cloudflare="dns">
      <p>Create a DNS record for the exact alias. Configure the proxy to forward the original hostname to the Traefik listener shared with the Console.</p>
    </PublicationGuide>;
    case "tunnel": return <PublicationGuide mode="Tunnel — your Cloudflare"
      action="Add a Published application route. Cloudflare creates DNS automatically when you save the route." cloudflare="tunnels">
      <ol className="grid gap-1">
        <li>In the Console’s tunnel, choose <strong>Routes → Add route → Published application</strong>. Set the full hostname to the exact alias you saved.</li>
        <li>Use the same Service URL as the Console{hosting.origin && <>: <code>{hosting.origin}</code></>}.</li>
        <li>Leave <strong>Path</strong> blank and <strong>HTTP Host Header</strong> unset so the origin receives the original hostname.</li>
      </ol>
      <p className="mt-2">A same-zone wildcard route and DNS record can cover multiple aliases. Traefik still routes only exact configured aliases.</p>
    </PublicationGuide>;
    case "managed-tunnel": return <PublicationGuide mode="Managed tunnel" action={<>Run <code>oma console provision</code> after saving your aliases.</>}>
      <p>A compatible controller publishes the app hostnames on the same tunnel as the Console and manages their DNS.</p>
    </PublicationGuide>;
    case "public-http": return <PublicationGuide mode="Public HTTP" cloudflare="dns"
      action="Point DNS at the Console’s IPv4 address and use the same port. Traffic is unencrypted.">
      <p>The Console’s IPv4 address does not need DNS, but each app alias needs a DNS record for its exact hostname.</p>
    </PublicationGuide>;
    case "local": return <PublicationGuide mode="Private only" action="Aliases can be saved but not published in this mode. To publish, switch modes in Settings → Hosting." />;
    default: return <p>Check the current hosting mode in Settings → Hosting before publishing.</p>;
  }
}

export function PublicDomainRoutes({ routes, hosting, disabled, onChange }: {
  routes: AppDomains["routes"];
  hosting?: PublicationHosting;
  disabled: boolean;
  onChange: (change: AppDomainChange) => Promise<boolean>;
}) {
  const formId = useId();
  if (!routes.length) return <p>This app has no public routes.</p>;
  const aliases = routes.flatMap(route => route.domains.map(host => ({ route: route.name, host,
    access: route.public_access?.find(alias => alias.host === host),
  })));
  const pending = aliases.filter(({ access }) => access && !access.confirmed_at);
  const showPublication = !aliases.length || aliases.some(({ access }) => !access?.confirmed_at);

  async function add(event: FormEvent<HTMLFormElement>, route: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const host = String(new FormData(form).get("host") ?? "").trim();
    if (await onChange({ action: "add", route, host })) form.reset();
  }

  return <div className="grid gap-5 text-sm">
    <section className="grid gap-3">
      <DomainStepTitle number={1} title="Save an alias" />
      {routes.map(({ name, host, domains, public_access }, index) => {
        const inputId = `${formId}-${index}`;
        return <section className="grid gap-2 rounded-lg border border-border bg-card p-3" key={name} aria-label={`Public route ${name}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h4 className="font-semibold">{name}</h4>
            <p className="text-xs text-muted-foreground">Default hostname: <code>{host}</code></p>
          </div>
          {domains.length > 0 ? <ul role="list" className="list-none! pl-0!" aria-label={`Configured aliases for ${name}`}>
            {domains.map((alias) => {
              const access = public_access?.find(({ host }) => host === alias);
              return <li className="flex flex-wrap items-center justify-between gap-2" key={alias}>
                <div className="min-w-0 break-words">
                  <code>{alias}</code>
                  {access && <p className="text-xs text-muted-foreground" title={access.confirmed_at}>
                    {access.confirmed_at ? "Public access confirmed" : "Pending verification"}
                  </p>}
                </div>
                <Button type="button" size="sm" variant="ghost" disabled={disabled}
                  aria-label={`Remove alias ${alias} from ${name}`}
                  onClick={() => void onChange({ action: "remove", route: name, host: alias })}>Remove</Button>
              </li>;
            })}
          </ul> : <p className="text-muted-foreground">No aliases configured.</p>}
          <form onSubmit={(event) => void add(event, name)}>
            <div className="flex flex-wrap gap-2">
              <label className="sr-only" htmlFor={inputId}>Alias for {name}</label>
              <Input className="flex-[1_1_11rem]" id={inputId} type="text" name="host" placeholder="app.example.com"
                maxLength={254} autoCapitalize="none" autoComplete="off" spellCheck={false} required disabled={disabled} />
              <Button type="submit" className="h-11" disabled={disabled}>Add alias</Button>
            </div>
          </form>
        </section>;
      })}
    </section>
    {showPublication && <section className="grid gap-2 border-t border-border pt-4">
      <DomainStepTitle number={2} title="Publish it" />
      <div className="grid gap-2 rounded-lg border border-border bg-muted/35 p-3">
        <DomainPublication hosting={hosting} />
      </div>
      {hosting?.mode !== "local" && <p className="text-xs text-muted-foreground">Saving an alias does not publish it or verify DNS or HTTPS.</p>}
    </section>}
    {pending.length > 0 && <section className="grid gap-2 border-t border-border pt-4">
      <DomainStepTitle number={3} title="Confirm public access" />
      <p>From another network, open the exact address and check that it shows the expected app. For HTTPS, check that the certificate is valid.</p>
      {pending.map(({ route, host, access }) => access && <form key={access.revision} className="grid gap-2 rounded-lg border border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (new FormData(event.currentTarget).has("visited")) void onChange({ action: "confirm-public-access", route, host, revision: access.revision });
        }}>
        <a href={access.url} target="_blank" rel="noopener noreferrer" className="break-words underline">{access.url}</a>
        <label className="flex items-start gap-2 text-sm">
          <input name="visited" type="checkbox" required disabled={disabled} className="mt-1" />
          I visited this address from another network and saw the expected app.
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={disabled} aria-label={`Confirm public access for ${host}`} className="w-fit">
          Confirm public access
        </Button>
      </form>)}
    </section>}
    {aliases.some(({ access }) => access?.confirmed_at) && <p className="text-xs text-muted-foreground">
      Public access was manually confirmed and is not continuously monitored.
    </p>}
  </div>;
}

export function AppDomainsDialog({ app, onClose, restoreFocus }: {
  app: Pick<LocalApp, "app_id" | "name">;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [domains, setDomains] = useState<AppDomains>();
  const [hosting, setHosting] = useState<PublicationHosting>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    // Hosting guidance must not hold up viewing or editing app aliases.
    void requestHosting(undefined, signal).then(
      ({ mode, origin }) => { if (!signal?.aborted) setHosting({ mode, origin }); },
      () => { if (!signal?.aborted) setHosting(undefined); },
    );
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
      setNotice(change.action === "confirm-public-access" ? "Public access confirmed."
        : change.action === "add" ? "Domain alias saved." : "Domain alias removed.");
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
        <Dialog.Description className="text-sm">Add or remove aliases without changing the default hostnames.</Dialog.Description>
        <div className="local-apps-domains">
          {loading && <p role="status">Loading public routes…</p>}
          {saving && <p role="status">Saving domain change…</p>}
          {error && <p className="local-apps-note" role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {domains && !loading && <PublicDomainRoutes routes={domains.routes} hosting={hosting} disabled={saving} onChange={save} />}
          <div className="local-apps-actions">
            <Button type="button" variant="outline" disabled={loading || saving} onClick={() => void load()}>Refresh domains</Button>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Close</Button>
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
