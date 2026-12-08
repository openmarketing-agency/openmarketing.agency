/**
 * Connect a campaign's tools before it starts. Each tool is a clay card: connect it through Composio, run it on your own
 * server, or keep the External MCP it already uses. Every tool is needed; Start opens once they are all connected.
 */

"use client";

import { useActionState, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";

import type { changeCampaignRunAction, saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { Cushion, logos, objects, type ClayTone } from "@/components/design-system";
import { composioConnectUrl, connectionForSource, localAppPreview, localReadiness, toolConnected } from "@/lib/campaign-tools-view";
import { readToolsLaterCookie, toolsLaterCookieValue } from "@/lib/tools-later";
import type { CampaignConfigurationResult, CampaignToolConnections, IntegrationBinding, ToolIntegration } from "@/lib/server/agent-workspace";

type Save = typeof saveCampaignIntegrationConnectionAction;
type StartRun = typeof changeCampaignRunAction;
type Way = "connect" | "self";
export type ConnectCampaign = { id: string; name: string; revision?: string; installed: boolean; running: boolean };

/** Each card's clay ring, in turn. */
const tones: ClayTone[] = ["peach", "lilac", "sky", "mint", "lemon"];

export function CampaignConnect({ campaign, initial, save, startRun }: {
  campaign: ConnectCampaign;
  initial?: CampaignToolConnections;
  save: Save;
  startRun: StartRun;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<{ data?: CampaignToolConnections; loading: boolean; error?: string }>(
    { data: initial, loading: !initial });
  const current = useRef<AbortController>(null);

  // Refreshing lets the agent save a Composio account that's already connected, so a returning user lands on a tick.
  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setStatus((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(campaign.id)}/tools`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: controller.signal,
      });
      if (!response.ok) throw new Error("tools");
      const data: CampaignToolConnections = await response.json();
      if (!controller.signal.aborted) setStatus({ data, loading: false });
    } catch {
      if (!controller.signal.aborted) {
        setStatus((previous) => ({ ...previous, loading: false, error: "Couldn’t check the tools. Check that oma-agent is running, then try again." }));
      }
    }
  }, [campaign.id]);

  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    // Coming back from signing in elsewhere checks again.
    const again = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", again);
    return () => { clearTimeout(timer); current.current?.abort(); document.removeEventListener("visibilitychange", again); };
  }, [refresh]);

  const { data } = status;
  const rows = data?.integrations ?? [];
  const connected = data ? rows.filter((row) => toolConnected(row, data)) : [];
  const ready = Boolean(data) && connected.length === rows.length;
  const missing = data ? rows.filter((row) => !toolConnected(row, data)) : [];

  // Remember the choice, so opening this campaign goes straight to it; its Tools tab still lists what's missing.
  function continueWithout() {
    document.cookie = toolsLaterCookieValue(readToolsLaterCookie(document.cookie), campaign.id);
    router.push(`/campaigns/${campaign.id}`);
  }
  const revision = data?.revision ?? campaign.revision;

  return (
    <div className="cnx-page">
      <header className="cnx-top"><Link href="/dashboard">Back to campaigns</Link></header>
      <main className="cnx-main">
        <div className="cnx-title">
          <span className="cnx-object" aria-hidden="true">
            {/* A decorative clay object from public/; next/image would add nothing here. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="ds-bob" src={objects.connect.src ?? undefined} alt="" />
            <span className="cnx-object-shadow" />
          </span>
          <span className="cnx-campaign">{campaign.name}</span>
          <h1>Connect these to start</h1>
        </div>

        {!data && status.loading && <p className="cnx-note" role="status">Checking the campaign’s tools…</p>}
        {status.error && (
          <p className="cnx-problem" role="alert">{status.error}
            <button type="button" className="ds-quiet-link" onClick={() => void refresh()}>Try again</button></p>
        )}

        {rows.length > 0 && data && (
          <section className="cnx-group" aria-labelledby="cnx-needed">
            <h2 id="cnx-needed">Needed to start</h2>
            <div className="cnx-cards">
              {rows.map((row, index) => (
                <ConnectCard key={row.id} row={row} status={data} tone={tones[index % tones.length]} campaignId={campaign.id}
                  revision={revision} busy={status.loading} save={save} refresh={refresh} />
              ))}
            </div>
          </section>
        )}

        {data && (
          <>
            <div className="cnx-pebbles" role="status">
              {rows.map((row) => <span key={row.id} className="cnx-pebble" data-on={toolConnected(row, data) || undefined} aria-hidden="true" />)}
              <span>{ready ? "All set" : `${connected.length} of ${rows.length} connected`}</span>
            </div>
            {ready ? <StartControl campaign={campaign} revision={revision} startRun={startRun}
              onStarted={() => router.push(`/campaigns/${campaign.id}`)} />
              : <span className="cnx-start-idle" aria-disabled="true">{startLabel(campaign)}</span>}
          </>
        )}
        {!ready && (data || status.error) && (
          <button type="button" className="cnx-later" onClick={continueWithout}>
            {missing.length === 1 ? `Continue without ${missing[0].name}` : "Continue without them"}
          </button>
        )}
      </main>
    </div>
  );
}

function startLabel({ installed, running }: ConnectCampaign) {
  return running ? "Open campaign" : installed ? "Resume campaign" : "Start campaign";
}

function StartControl({ campaign, revision, startRun, onStarted }: {
  campaign: ConnectCampaign; revision?: string; startRun: StartRun; onStarted: () => void;
}) {
  const [result, action, pending] = useActionState<CampaignConfigurationResult, FormData>(startRun.bind(null, campaign.id), {});
  const started = Boolean(result.configuration) && !result.error;
  useEffect(() => { if (started) onStarted(); }, [started, onStarted]);
  if (campaign.running || !revision) {
    return (
      <Cushion asChild tone="navy" className="cnx-start ds-pop">
        <Link href={`/campaigns/${campaign.id}`}>Open campaign<ArrowRight size={17} strokeWidth={2.6} aria-hidden="true" /></Link>
      </Cushion>
    );
  }
  return (
    <form action={action} className="cnx-start-form">
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="state" value="resumed" />
      <Cushion tone="navy" className="cnx-start ds-pop" disabled={pending || started}>
        {pending || started ? "Starting…" : startLabel(campaign)}<ArrowRight size={17} strokeWidth={2.6} aria-hidden="true" />
      </Cushion>
      {result.error && !pending && <p className="cnx-problem" role="alert">{result.error}</p>}
    </form>
  );
}

function logoOf(row: ToolIntegration) {
  return logos[row.id]?.src ?? (row.composio ? `https://logos.composio.dev/api/${row.composio.replace(/^_/, "")}` : undefined);
}

function ToolLogo({ row }: { row: ToolIntegration }) {
  const [broken, setBroken] = useState(false);
  const src = logoOf(row);
  if (!src || broken) return <span className="cnx-letter" aria-hidden="true">{row.name.trim().slice(0, 1)}</span>;
  // Tool logos come from the design system or Composio's own CDN.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}

/** What the card says and does for one way of connecting the tool. */
type Step = { note: string; label: string; act?: () => void; href?: string };

function ConnectCard({ row, status, tone, campaignId, revision, busy, save, refresh }: {
  row: ToolIntegration; status: CampaignToolConnections; tone: ClayTone; campaignId: string; revision?: string;
  busy: boolean; save: Save; refresh: () => Promise<void>;
}) {
  const local = localAppPreview(row);
  const canSelf = row.local && local.state !== "unsupported";
  const canConnect = Boolean(row.composio);
  const [way, setWay] = useState<Way>(row.binding?.source === "oma-managed" || !canConnect ? "self" : "connect");
  const [saving, setSaving] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState<string>();
  const done = toolConnected(row, status);
  const name = row.name;

  async function choose(binding: IntegrationBinding) {
    if (!revision || saving) return false;
    setSaving(true);
    setError(undefined);
    try {
      const result = await save(campaignId, row.id, binding, revision);
      if (!result.staged) {
        setError(result.error ?? "Couldn’t save the connection. Try again.");
        return false;
      }
      await refresh();
      return true;
    } catch {
      setError("Couldn’t save the connection. Try again.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  const step = done ? undefined : way === "self" ? selfStep() : connectStep();

  function connectStep(): Step {
    const slug = row.composio;
    if (!status.configured) return { note: `Add your Composio key in Settings to connect ${name}.`, label: "Open Settings", href: "/settings#composio-url" };
    const signedIn = slug ? status.connections[slug] === true : false;
    // The same rule the Tools list uses for when Composio can be saved as this tool's source.
    const composio = connectionForSource(row, status, local, { source: "composio" });
    if (signedIn || row.composio_instant) {
      return { note: signedIn ? `Your ${name} account is signed in. Use it for this campaign.` : `${name} runs on Composio Instant, no account needed.`,
        label: `Use ${name}`, act: () => { if (composio) void choose(composio); } };
    }
    return {
      note: `Sign in to the ${name} account OMA should use, then come back here.`, label: `Sign in with ${name}`,
      act: () => {
        // Choose Composio for this tool first, so it's used as soon as the account is signed in.
        if (composio) void choose(composio);
        window.open(composioConnectUrl(row), "_blank", "noopener,noreferrer");
        setSignedOut(true);
      },
    };
  }

  function selfStep(): Step {
    switch (local.state) {
      case "ready": return { note: `${name} is running on your server. Use it for this campaign.`, label: `Use your ${name}`,
        act: () => { if (local.binding) void choose(local.binding); } };
      case "missing": return { note: `We set up ${name} on your own server.`, label: `Install ${name}`,
        href: `/apps?${new URLSearchParams({ app: row.id, intent: "install", campaign: campaignId })}` };
      case "stopped": return { note: `Your ${name} is stopped. Start it, then come back here.`, label: `Start ${name}`,
        href: `/apps?${new URLSearchParams({ app: row.id, intent: "start", campaign: campaignId })}` };
      case "starting": return { note: `${name} is starting. Check again in a moment.`, label: "Check again", act: () => void refresh() };
      default: return { note: `${localReadiness[local.state]}.`, label: "Open Apps", href: "/apps" };
    }
  }

  const external = row.binding?.source === "external-mcp" ? row.binding : undefined;
  const via = !done ? "" : row.binding?.source === "oma-managed" ? `${name} runs on your server`
    : external ? `Connected through ${row.external_endpoints.find(({ id }) => id === external.endpoint_id)?.name ?? "an External MCP"}`
      : row.composio_instant && status.connections[row.composio ?? ""] !== true ? "Runs on Composio Instant" : "Connected through Composio";

  return (
    <article className="cnx-card" data-on={done || undefined}>
      <span className="cnx-tile">
        <span className="cnx-ring" data-clay={tone}><span className="cnx-ball"><ToolLogo row={row} /></span></span>
        {done && <span className="cnx-tick ds-pop" aria-hidden="true"><Check size={14} strokeWidth={3} /></span>}
      </span>
      <strong className="cnx-name">{name}</strong>
      {!done && canConnect && canSelf && (
        <div className="cnx-ways" role="radiogroup" aria-label={`How to connect ${name}`}>
          {([["connect", "Connect"], ["self", "Self-host"]] as const).map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={way === id} data-on={way === id || undefined}
              onClick={() => { setWay(id); setError(undefined); }}>{label}</button>
          ))}
        </div>
      )}
      <p className="cnx-caption">{done ? via : step?.note}</p>
      {done ? (
        <span className="cnx-done ds-cushion" data-tone="white"><Check size={14} strokeWidth={3} aria-hidden="true" />Connected</span>
      ) : step?.href ? (
        <Cushion asChild tone="navy" className="cnx-go"><Link href={step.href}>{step.label}</Link></Cushion>
      ) : (
        <Cushion type="button" tone="navy" className="cnx-go" disabled={saving || busy || !revision} onClick={step?.act}>
          {saving ? <span className="ds-ring" style={{ "--ring-size": "16px" } as CSSProperties} aria-hidden="true" /> : step?.label}
        </Cushion>
      )}
      {!done && signedOut && way === "connect" && (
        <button type="button" className="cnx-again" disabled={busy} onClick={() => void refresh()}>
          {busy ? "Checking…" : "I’ve signed in · Check again"}
        </button>
      )}
      {error && <p className="cnx-card-problem" role="alert">{error}</p>}
    </article>
  );
}
