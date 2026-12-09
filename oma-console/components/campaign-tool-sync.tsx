/**
 * Whether a started campaign's agents have its saved tool changes, on its Overview and its Setup tab.
 *
 * When every tool is connected, a saved change syncs by itself shortly after it settles. While a tool isn't connected,
 * the change waits: syncing would pause the campaign for a setup that isn't finished, so the person connects the tool
 * (and the change then syncs by itself) or syncs now. Before the first start nothing shows here: Start applies them.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

import type { syncCampaignAgentsAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";
import { autoSyncDue, toolSyncNotice, type ToolsApply } from "@/lib/campaign-tools-view";

/** Waits for a burst of changes to settle, so they reach the agents in one sync. */
const settle = 1500;

export function CampaignToolSyncStatus({ campaignId, revision, started, running, waiting, missing, sync, busy = false, onSyncStart, onSynced, layout }: {
  campaignId: string;
  revision?: string;
  started: boolean;
  running: boolean;
  /** Saved tool changes the agents haven't picked up. */
  waiting: boolean;
  /** The names of the campaign's tools that aren't connected. */
  missing: string[];
  /** The sync itself, passed in so the Overview never loads the server modules. */
  sync: typeof syncCampaignAgentsAction;
  /** Something else is changing the campaign or its tools; the sync waits for it. */
  busy?: boolean;
  /** A sync started, and finished (either way). */
  onSyncStart?: () => void;
  onSynced?: () => void;
  layout: "overview" | "setup";
}) {
  const [apply, setApply] = useState<ToolsApply>({ applying: false, syncs: 0 });
  if (!waiting && apply.syncs && !apply.applying) setApply({ applying: false, syncs: 0 });
  const connected = missing.length === 0;
  const due = autoSyncDue({ started, waiting, connected, revision, busy, apply });

  const run = useCallback(async (target: string, syncs: number) => {
    setApply({ revision: target, applying: true, syncs });
    onSyncStart?.();
    const form = new FormData();
    form.set("revision", target);
    let failed: string | undefined;
    try {
      failed = (await sync(campaignId, {}, form)).error;
    } catch {
      failed = "Couldn’t confirm the sync.";
    }
    setApply({ revision: target, applying: false, error: failed, syncs });
    onSynced?.();
  }, [campaignId, sync, onSyncStart, onSynced]);

  useEffect(() => {
    if (!due || !revision) return;
    const timer = setTimeout(() => void run(revision, apply.syncs + 1), settle);
    return () => clearTimeout(timer);
  }, [due, revision, apply.syncs, run]);

  const notice = toolSyncNotice({ started, waiting, connected, due, apply, running, missing });
  if (!notice || !revision) return null;
  // Syncing by hand starts the count of automatic syncs over.
  const now = notice.sync && (
    <Cushion type="button" tone="navy" size="sm" disabled={busy || apply.applying} onClick={() => void run(revision, 0)}>
      Sync tools
    </Cushion>
  );

  if (layout === "setup") {
    return notice.kind === "applying"
      ? <p className="set-sync" role="status">{notice.text}</p>
      : <div className="set-sync" role="alert"><span>{notice.text}</span>{now}</div>;
  }
  if (notice.kind === "applying") {
    return <p className="cmp-sync-note" role="status"><RefreshCw size={14} aria-hidden="true" />{notice.text}</p>;
  }
  // The Overview lists the tools to connect just above, with its own Connect.
  return (
    <section className="cmp-alert cmp-sync-alert" role="alert">
      <div>
        <strong>{notice.title}</strong>
        <span>{notice.text}</span>
      </div>
      {now}
    </section>
  );
}
