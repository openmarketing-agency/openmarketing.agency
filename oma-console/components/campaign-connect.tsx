/**
 * Connect a campaign's tools before it starts. Each tool is a card: connect it through Composio, run it on your own
 * server, or keep the External MCP it already uses. A tool the campaign shouldn't use is removed from it; every tool
 * that stays is needed, and Start opens once they are all connected.
 */

"use client";

import { useActionState, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";

import type { changeCampaignRunAction, saveCampaignIntegrationConnectionAction, updateCampaignToolAction } from "@/app/actions/workspace";
import { Cushion, objects, type HarborTone } from "@/components/design-system";
import { ToolLogo } from "@/components/tool-logo";
import { composioConnectUrl, localAppPreview, toolConnected, toolStep, toolVia, toolWay, type ToolWay } from "@/lib/campaign-tools-view";
import { readToolsLaterCookie, toolsLaterCookieValue } from "@/lib/tools-later";
import type { CampaignConfigurationResult, CampaignToolConnections, IntegrationBinding, ToolIntegration } from "@/lib/server/agent-workspace";

type Save = typeof saveCampaignIntegrationConnectionAction;
type Remove = typeof updateCampaignToolAction;
type StartRun = typeof changeCampaignRunAction;
export type ConnectCampaign = { id: string; name: string; revision?: string; installed: boolean; running: boolean };

/** Each card's ring, in turn. */
const tones: HarborTone[] = ["peach", "lilac", "sky", "mint", "lemon"];

export function CampaignConnect({ campaign, initial, save, remove, startRun }: {
  campaign: ConnectCampaign;
  initial?: CampaignToolConnections;
  save: Save;
  remove: Remove;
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

  // Remember the choice, so opening this campaign goes straight to it. It can't start until its tools are connected or
  // removed; its Overview lists what's missing and its Setup tab connects it.
  function setUpLater() {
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
            {/* A decorative object from public/; next/image would add nothing here. */}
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
                  revision={revision} busy={status.loading} save={save} remove={remove} refresh={refresh} />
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
          <button type="button" className="cnx-later" onClick={setUpLater}>Set up later</button>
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

function ConnectCard({ row, status, tone, campaignId, revision, busy, save, remove, refresh }: {
  row: ToolIntegration; status: CampaignToolConnections; tone: HarborTone; campaignId: string; revision?: string;
  busy: boolean; save: Save; remove: Remove; refresh: () => Promise<void>;
}) {
  const local = localAppPreview(row);
  const canSelf = row.local && local.state !== "unsupported";
  const canConnect = Boolean(row.composio);
  const [way, setWay] = useState<ToolWay>(toolWay(row));
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState<string>();
  const done = toolConnected(row, status);
  const name = row.name;

  // A tool the campaign shouldn't use leaves it, so it no longer stands between the campaign and Start.
  async function removeTool() {
    if (!revision || saving) return;
    if (!window.confirm(`Remove ${name} from this campaign? The agents won’t use it, and you can add it again from Setup.`)) return;
    setSaving(true);
    setRemoving(true);
    setError(undefined);
    try {
      const result = await remove(campaignId, row.id, "remove", revision);
      if (result.staged) await refresh();
      else setError(result.error ?? `Couldn’t remove ${name}. Try again.`);
    } catch {
      setError(`Couldn’t remove ${name}. Try again.`);
    } finally {
      setSaving(false);
      setRemoving(false);
    }
  }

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

  const step = done ? undefined : toolStep(row, status, campaignId, way);
  function act() {
    if (!step) return;
    if (step.check) return void refresh();
    // Choosing Composio first means it's used as soon as the account is signed in.
    if (step.binding) void choose(step.binding);
    if (step.composio) {
      window.open(composioConnectUrl(row), "_blank", "noopener,noreferrer");
      setSignedOut(true);
    }
  }
  const via = done ? toolVia(row, status) : "";

  return (
    <article className="cnx-card" data-on={done || undefined}>
      <span className="cnx-tile">
        <span className="cnx-ring" data-tint={tone}><span className="cnx-ball"><ToolLogo row={row} letterClass="cnx-letter" /></span></span>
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
        <Cushion type="button" tone="navy" className="cnx-go" disabled={saving || busy || !revision} onClick={act}>
          {saving && !removing ? <span className="ds-ring" style={{ "--ring-size": "16px" } as CSSProperties} aria-hidden="true" /> : step?.label}
        </Cushion>
      )}
      {!done && signedOut && way === "connect" && (
        <button type="button" className="cnx-again" disabled={busy} onClick={() => void refresh()}>
          {busy ? "Checking…" : "I’ve signed in · Check again"}
        </button>
      )}
      <button type="button" className="cnx-remove" disabled={saving || busy || !revision} onClick={() => void removeTool()}>
        {removing ? "Removing…" : "Remove from campaign"}
      </button>
      {error && <p className="cnx-card-problem" role="alert">{error}</p>}
    </article>
  );
}
