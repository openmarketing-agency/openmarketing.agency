"use client";

import { useEffect, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type ConsoleDomain = { url: string; applied: boolean; managed?: boolean };

const loadFailure = "Could not load Console URL settings. Make sure the OMA host is available and try again.";
const saveFailure = "Could not confirm the Console URL was saved. Reload Settings before trying again.";

export async function requestConsoleDomain(update?: { url: string }, signal?: AbortSignal): Promise<ConsoleDomain> {
  const response = await fetch("/api/settings/console-domain", update ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  } : { method: "GET", cache: "no-store", signal }).catch(() => null);
  const data: { url?: unknown; applied?: unknown; managed?: unknown; error?: unknown } | null =
    await response?.json().catch(() => null);
  if (response?.ok && typeof data?.url === "string" && typeof data.applied === "boolean") {
    return { url: data.url, applied: data.applied, ...(data.managed === true ? { managed: true } : {}) };
  }
  if (!response?.ok && typeof data?.error === "string" && data.error) throw new Error(data.error);
  throw new Error(update ? saveFailure : loadFailure);
}

export function ConsoleDomainEditor({ initial }: { initial: ConsoleDomain }) {
  const [domain, setDomain] = useState(initial);
  const [url, setUrl] = useState(initial.url);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const draft = url.trim();
  const canSave = !saving && draft !== "" && draft !== domain.url;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    setError(undefined);
    setSaving(true);
    try {
      const next = await requestConsoleDomain({ url: draft });
      setDomain(next);
      setUrl(next.url);
    } catch (error) {
      setError(error instanceof Error ? error.message : saveFailure);
    } finally {
      setSaving(false);
    }
  }

  if (domain.managed) return <div className="grid gap-2 text-sm" role="status">
    <span>Managed by OMA</span>
    <strong className="break-all">{domain.url}</strong>
    {!domain.applied && <span>Saved, pending apply</span>}
    <p className="text-muted-foreground">This installation&apos;s Console URL is set by its hosting provider.</p>
  </div>;

  return <form className="grid justify-items-start gap-3" onSubmit={save}>
    <p className="text-sm" role="status">
      {domain.applied ? "Applied" : "Saved, pending apply"}: <strong className="break-all">{domain.url}</strong>
    </p>
    <div className="grid w-full gap-2">
      <label className="text-sm font-medium" htmlFor="console-url">Console URL</label>
      <Input id="console-url" name="url" type="url" value={url} disabled={saving} required maxLength={512}
        placeholder="https://console.example.com" autoCapitalize="none" autoComplete="off" spellCheck={false}
        aria-describedby="console-url-hint" onChange={(event) => setUrl(event.currentTarget.value)} />
      <p id="console-url-hint" className="text-sm text-muted-foreground">
        Enter an HTTP or HTTPS origin without credentials, a path, a query, or a fragment. Use HTTPS on public domains.
      </p>
    </div>
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    <Button type="submit" disabled={!canSave}>
      {saving ? "Saving…" : "Save URL"}
    </Button>
  </form>;
}

type LoadState = { status: "loading" } | { status: "ready"; domain: ConsoleDomain } | { status: "unavailable"; error: string };

export function ConsoleDomainSettings() {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    if (load.status !== "loading") return;
    const controller = new AbortController();
    void requestConsoleDomain(undefined, controller.signal).then(
      (domain) => { if (!controller.signal.aborted) setLoad({ status: "ready", domain }); },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoad({ status: "unavailable", error: error instanceof Error ? error.message : loadFailure });
        }
      },
    );
    return () => controller.abort();
  }, [load.status]);

  return <section className="workspace-settings-panel grid gap-4" aria-labelledby="console-url-title">
    <h2 id="console-url-title">Canonical Console URL</h2>
    {load.status === "loading" && <p role="status" className="text-sm">Loading Console URL…</p>}
    {load.status === "unavailable" && <div className="grid justify-items-start gap-3">
      <p className="text-sm text-destructive" role="alert">{load.error}</p>
      <Button type="button" variant="outline" onClick={() => setLoad({ status: "loading" })}>Retry</Button>
    </div>}
    {load.status === "ready" && <ConsoleDomainEditor initial={load.domain} />}
    {!(load.status === "ready" && load.domain.managed) && <div className="grid gap-2 border-t pt-4 text-sm text-muted-foreground">
      <h3 className="font-medium text-foreground">Apply a saved URL</h3>
      <p>Saving does not restart OMA or navigate to the new URL.</p>
      <p>For a public URL, point your domain’s DNS at the shared ingress and configure TLS there or at your public edge. Saving does not verify DNS or HTTPS.</p>
      <ul className="list-disc space-y-1 pl-5">
        <li><strong>Development checkout:</strong> stop and restart the stack with <code>make dev</code> (or <code>make dev-background</code>) as the checkout owner.</li>
        <li><strong>Installed stack:</strong> from the installation directory, run <code>sudo oma stop</code>, <code>sudo oma setup</code>, then <code>sudo oma start</code>.</li>
      </ul>
    </div>}
  </section>;
}
