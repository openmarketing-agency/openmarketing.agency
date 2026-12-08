"use client";

import { Globe, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import { HarborDialog, Cushion } from "@/components/design-system";
import type { AppDomainChange, AppDomains, LocalApp } from "@/lib/apps";
import { appsClient, appsError } from "@/lib/apps-client";
import { usePublicAccessPolling } from "@/lib/public-access-polling";
import { CloudflareDashboardLink } from "./cloudflare-dashboard-link";
import { requestHosting, type HostingStatus } from "./hosting-settings";

type PublicationHosting = Pick<HostingStatus, "mode" | "origin">;
type AliasAccess = NonNullable<AppDomains["routes"][number]["public_access"]>[number];

function isPending(access: AliasAccess) {
  return !access.verified_at && !access.confirmed_at;
}

function checksAliasAutomatically(access: AliasAccess) {
  return access.verification_enabled === true && isPending(access);
}

function hasAutomaticChecks(domains?: AppDomains) {
  return domains?.routes.some(({ public_access }) => public_access?.some(checksAliasAutomatically)) ?? false;
}

// An unapplied hostname or older host may have no access metadata yet.
function mayPublish(host: string) {
  return host.includes(".") && !host.endsWith(".localhost") && !/^\d+(?:\.\d+){3}$/.test(host);
}

function DomainStepTitle({ title }: { title: string }) {
  return <h3 className="ds-group-title">{title}</h3>;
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
    {children && <details className="ds-details">
      <summary>Setup details</summary>
      <div>{children}</div>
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
      <ol className="ds-list">
        <li>In the Console’s tunnel, choose <strong>Routes → Add route → Published application</strong>. Set the full hostname to the exact alias you saved.</li>
        <li>Use the same Service URL as the Console{hosting.origin && <>: <code>{hosting.origin}</code></>}.</li>
        <li>Leave <strong>Path</strong> blank and <strong>HTTP Host Header</strong> unset so the origin receives the original hostname.</li>
      </ol>
      <p>A same-zone wildcard route and DNS record can cover multiple aliases. Traefik still routes only exact configured aliases.</p>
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

export function PublicDomainRoutes({ routes, hosting, disabled, editable = true, onChange }: {
  routes: AppDomains["routes"];
  hosting?: PublicationHosting;
  disabled: boolean;
  editable?: boolean;
  onChange: (change: AppDomainChange) => Promise<boolean>;
}) {
  const formId = useId();
  if (!routes.length) return <p>This app has no public routes.</p>;
  const aliases = routes.flatMap(route => route.domains.map(host => ({ route: route.name, host,
    access: route.public_access?.find(alias => alias.host === host),
  })));
  const pending = aliases.filter(({ access }) => access && isPending(access));
  const publishable = aliases.filter(({ host, access }) => access ? isPending(access) : mayPublish(host));
  const showPublication = hosting?.mode === "local" || !aliases.length || publishable.length > 0;

  async function add(event: FormEvent<HTMLFormElement>, route: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const host = String(new FormData(form).get("host") ?? "").trim();
    if (await onChange({ action: "add", route, host })) form.reset();
  }

  return <div className="ds-group apps-domains">
    {!editable && <p className="ds-note">The host operator has disabled domain changes in the Console.</p>}
    {routes.map(({ name, host, domains, public_access }, index) => {
      const inputId = `${formId}-${index}`;
      const named = routes.length > 1;
      return <section className="ds-group" key={name} aria-label={`Public route ${name}`}>
        <div className="ds-box"><div className="ds-kv"><b>{named ? `Default address · ${name}` : "Default address"}</b><span>{host}</span></div></div>
        <h3 className="ds-group-title">{named ? `Your domains for ${name}` : "Your domains"}</h3>
        {domains.length > 0 ? <ul role="list" className="apps-aliases" aria-label={`Configured aliases for ${name}`}>
          {domains.map((alias) => {
            const access = public_access?.find(({ host }) => host === alias);
            return <li className="ds-item" key={alias}>
              <span className="ds-ball" data-size="xs" aria-hidden="true"><Globe size={16} strokeWidth={2.2} /></span>
              <div>
                <strong>{!editable && access ? access.url : alias}</strong>
                {access && <span data-tone={access.verified_at || access.confirmed_at ? "good" : undefined} title={access.verified_at ?? access.confirmed_at}>
                  {access.verified_at ? "Public access verified automatically" : access.confirmed_at ? "Public access confirmed" : "Pending verification"}
                  {checksAliasAutomatically(access) && " · Checking automatically"}
                </span>}
              </div>
              {editable && <button type="button" className="ds-quiet" data-tone="danger" disabled={disabled}
                aria-label={`Remove alias ${alias} from ${name}`}
                onClick={() => void onChange({ action: "remove", route: name, host: alias })}>Remove</button>}
            </li>;
          })}
        </ul> : <p className="ds-note">No domains yet.</p>}
        {editable && <form className="ds-inline" onSubmit={(event) => void add(event, name)}>
          <label className="sr-only" htmlFor={inputId}>Domain for {name}</label>
          <input className="ds-input" id={inputId} type="text" name="host" placeholder="app.example.com"
            maxLength={254} autoCapitalize="none" autoComplete="off" spellCheck={false} required disabled={disabled} />
          <Cushion type="submit" tone="navy" size="control" disabled={disabled}>Add domain</Cushion>
        </form>}
      </section>;
    })}
    {editable && <p className="ds-note">Point the domain’s DNS at this host first. Saving a domain doesn’t publish it or check DNS or HTTPS.</p>}
    {editable && showPublication && <section className="ds-box apps-publish">
      <DomainStepTitle title="Publish it" />
      {hosting?.mode !== "local" && publishable.length > 0 && <p>Still to publish or check: {publishable.map(({ route, host }, index) =>
        <span key={`${route}/${host}`}>{index > 0 && ", "}<code>{host}</code></span>)}.</p>}
      <DomainPublication hosting={hosting} />
    </section>}
    {editable && pending.length > 0 && <section className="ds-box apps-publish">
      <DomainStepTitle title="Confirm public access" />
      <p>From another network, open the exact address and check that it shows the expected app. For HTTPS, check that the certificate is valid.</p>
      {pending.map(({ route, host, access }) => access && <form key={access.revision} className="ds-item apps-confirm"
        onSubmit={(event) => {
          event.preventDefault();
          if (new FormData(event.currentTarget).has("visited")) void onChange({ action: "confirm-public-access", route, host, revision: access.revision });
        }}>
        <div>
          <a href={access.url} target="_blank" rel="noopener noreferrer">{access.url}</a>
          <label className="ds-check">
            <input name="visited" type="checkbox" required disabled={disabled} />
            I visited this address from another network and saw the expected app.
          </label>
        </div>
        <Cushion type="submit" size="xs" disabled={disabled} aria-label={`Confirm public access for ${host}`}>Confirm</Cushion>
      </form>)}
    </section>}
    {aliases.some(({ access }) => access?.verified_at) && <p className="ds-note">
      Automatically verified domains are not continuously monitored.
    </p>}
    {aliases.some(({ access }) => access?.confirmed_at && !access.verified_at) && <p className="ds-note">
      Confirmed public access is checked once and not continuously monitored.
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
  const { app_id } = app;
  const readDomains = useCallback((signal?: AbortSignal) => appsClient.domains({ app_id }, signal), [app_id]);
  const acceptPolledDomains = useCallback((next: AppDomains) => {
    setDomains(next);
    return hasAutomaticChecks(next);
  }, []);
  const cancelPolling = usePublicAccessPolling(!loading && !saving && hasAutomaticChecks(domains), readDomains, acceptPolledDomains);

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
      const next = await readDomains(signal);
      if (!signal?.aborted) setDomains(next);
    } catch (err) {
      if (!signal?.aborted) {
        setDomains(undefined);
        setError(appsError(err, "Couldn’t load public routes. Try again."));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [readDomains]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load]);

  async function save(change: AppDomainChange) {
    if (saving || loading || domains?.editable === false) return false;
    cancelPolling();
    setSaving(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const next = await appsClient.changeDomain(app, change);
      setDomains(next);
      if (change.action === "confirm-public-access") {
        const alias = next.routes.find(({ name }) => name === change.route)?.public_access?.find(({ revision }) => revision === change.revision);
        setNotice(alias?.verified_at ? "Public access verified automatically." : "Public access confirmed.");
      } else {
        setNotice(change.action === "add" ? "Domain alias saved." : "Domain alias removed.");
      }
      return true;
    } catch (err) {
      setError(appsError(err, "Couldn’t confirm the domain change. Refresh the list before retrying."));
      return false;
    } finally {
      setSaving(false);
    }
  }

  return <HarborDialog title={<>Domains for {app.name}</>} busy={saving} onClose={onClose}
    onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus(); }}
    description="Every app gets a default address on this host. Add your own domain to make it public.">
    {loading && !domains && <p className="ds-note" role="status">Loading public routes…</p>}
    {error && <p className="ds-problem" role="alert">{error}</p>}
    {domains && !loading && <PublicDomainRoutes routes={domains.routes} hosting={hosting} disabled={saving} editable={domains.editable} onChange={save} />}
    <div className="ds-dialog-foot">
      <p className={saving || notice ? "ds-saved" : "sr-only"} role="status">{saving ? "Saving…" : notice}</p>
      <Cushion type="button" size="control" disabled={loading || saving} onClick={() => { cancelPolling(); void load(); }}>
        <RefreshCw size={15} strokeWidth={2.4} aria-hidden="true" />Check again
      </Cushion>
      <Cushion type="button" size="control" disabled={saving} onClick={onClose}>Done</Cushion>
    </div>
  </HarborDialog>;
}
