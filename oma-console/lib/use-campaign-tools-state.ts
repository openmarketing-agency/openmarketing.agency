/**
 * A campaign's tools while it's open: one check of how each is connected, shared by every tab, and the sync that gets
 * saved tool changes to the agents.
 *
 * The campaign page creates it once, so whichever tab is showing, the header, the Overview and the Setup tab agree, and
 * a change syncs by itself as soon as every tool is connected (see `autoSyncDue`). While a tool isn't connected the
 * change waits for the person: they connect it, which then syncs, or sync now.
 */

"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";

import type { syncCampaignAgentsAction } from "@/app/actions/workspace";
import { autoSyncDue, toolSyncNotice, unconnectedTools, type ToolSyncNotice, type ToolsApply } from "@/lib/campaign-tools-view";
import { useCampaignTools, type CampaignToolsStatus } from "@/lib/use-campaign-tools";
import type { CampaignToolConnections, SavedCampaign, ToolIntegration } from "@/lib/server/agent-workspace";

export type CampaignToolsState = {
  status: CampaignToolsStatus;
  /** Check again; `true` asks Composio afresh. */
  refresh: (fresh?: boolean) => void;
  /** The person went to Composio to sign in, so coming back asks Composio afresh. */
  expectSignIn: () => void;
  /** The tools that aren't connected; empty until the first check answers. */
  missing: ToolIntegration[];
  /** What to say about saved changes the agents don't have yet, if anything. */
  notice?: ToolSyncNotice;
  /** A sync is running. */
  applying: boolean;
  /** Sync the saved changes now, without waiting for every tool to be connected. */
  syncNow: () => void;
};

export const CampaignToolsContext = createContext<CampaignToolsState | undefined>(undefined);

export function useCampaignToolsContext() {
  return useContext(CampaignToolsContext);
}

/** Waits for a burst of changes to settle, so they reach the agents in one sync. */
const settle = 1500;

export function useCampaignToolsState({ campaign, initial, busy, sync }: {
  campaign: SavedCampaign;
  /** The page's own check, so opening the campaign doesn't ask again. */
  initial?: CampaignToolConnections;
  /** Something else is changing the campaign, such as Start or Pause; the sync waits for it. */
  busy: boolean;
  sync: typeof syncCampaignAgentsAction;
}): CampaignToolsState {
  const { status, refresh, expectSignIn } = useCampaignTools(campaign.id, initial, "Couldn’t check tool connections. Try again.");
  const { data } = status;
  const seen = data?.revision;
  const saved = campaign.configuration?.revision;

  // A change saved anywhere else (campaign chat, Start, a sync) gives the campaign a new revision.
  useEffect(() => {
    if (saved && seen && saved !== seen) void refresh();
  }, [saved, seen, refresh]);

  const started = campaign.installationState === "installed";
  const waiting = Boolean(data?.integrations?.some(({ applied }) => !applied));
  const missing = data ? unconnectedTools(data) : [];
  const revision = seen ?? saved;
  const [apply, setApply] = useState<ToolsApply>({ applying: false, syncs: 0 });
  if (!waiting && apply.syncs && !apply.applying) setApply({ applying: false, syncs: 0 });
  const due = autoSyncDue({
    started, waiting, connected: missing.length === 0, revision,
    busy: busy || status.loading || Boolean(status.error), apply,
  });

  const run = useCallback(async (target: string, syncs: number) => {
    setApply({ revision: target, applying: true, syncs });
    const form = new FormData();
    form.set("revision", target);
    let failed: string | undefined;
    try {
      failed = (await sync(campaign.id, {}, form)).error;
    } catch {
      failed = "Couldn’t confirm the sync.";
    }
    setApply({ revision: target, applying: false, error: failed, syncs });
    void refresh();
  }, [campaign.id, sync, refresh]);

  useEffect(() => {
    if (!due || !revision) return;
    const timer = setTimeout(() => void run(revision, apply.syncs + 1), settle);
    return () => clearTimeout(timer);
  }, [due, revision, apply.syncs, run]);

  return {
    status, refresh, expectSignIn, missing, applying: apply.applying,
    notice: toolSyncNotice({
      started, waiting, connected: missing.length === 0, due, apply,
      running: campaign.lifecycleState === "resumed", missing: missing.map(({ name }) => name),
    }),
    // Syncing by hand starts the count of automatic syncs over.
    syncNow: () => { if (revision && !apply.applying) void run(revision, 0); },
  };
}
