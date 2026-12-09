/**
 * A campaign's connections on its Setup tab: each tool with how it's connected, and a way to add more. Once the
 * campaign has started, a saved change reaches its agents by itself: the tab syncs it shortly after the change.
 */

"use client";

import { useEffect, useState } from "react";
import { syncCampaignAgentsAction } from "@/app/actions/workspace";
import { CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import { CampaignToolPicker } from "@/components/campaign-tool-picker";
import { autoSyncDue, maxAutoSyncs, type ToolsApply } from "@/lib/campaign-tools-view";
import { useCampaignTools, type CampaignToolsStatus } from "@/lib/use-campaign-tools";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";

export function CampaignTools({ campaign, initial, disabled }: {
  campaign: SavedCampaign;
  /** The page's own check, so the tab doesn't ask again as it opens. */
  initial?: CampaignToolConnections;
  disabled: boolean;
}) {
  const revision = campaign.configuration?.revision;
  const { status, refresh, expectSignIn } = useCampaignTools(campaign.id, initial, "Couldn’t check tool connections. Try again.");
  const seen = status.data?.revision;

  // A change saved elsewhere, such as in campaign chat, gives the campaign a new revision.
  useEffect(() => {
    if (revision && seen && revision !== seen) void refresh();
  }, [revision, seen, refresh]);

  return <CampaignIntegrations campaign={campaign} status={status} disabled={disabled} refresh={refresh} expectSignIn={expectSignIn} />;
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });
/** Waits for a burst of changes to settle, so they reach the agents in one sync. */
const settle = 1500;

export function CampaignIntegrations({ campaign, status, disabled, refresh, expectSignIn }: {
  campaign: SavedCampaign;
  status: CampaignToolsStatus;
  disabled: boolean;
  refresh: (fresh?: boolean) => void;
  expectSignIn?: () => void;
}) {
  const { data, error, loading } = status;
  const rows = data?.integrations ?? [];
  const revision = data?.revision ?? campaign.configuration?.revision;
  const started = campaign.installationState === "installed";
  const waiting = rows.some(({ applied }) => !applied);
  const [apply, setApply] = useState<ToolsApply>({ applying: false, syncs: 0 });
  if (!waiting && apply.syncs && !apply.applying) setApply({ applying: false, syncs: 0 });
  const due = autoSyncDue({ started, waiting, revision, busy: loading || disabled || Boolean(error), apply });

  useEffect(() => {
    if (!due || !revision) return;
    const timer = setTimeout(async () => {
      const syncs = apply.syncs + 1;
      setApply({ revision, applying: true, syncs });
      const form = new FormData();
      form.set("revision", revision);
      let failed: string | undefined;
      try {
        failed = (await syncCampaignAgentsAction(campaign.id, {}, form)).error;
      } catch {
        failed = "Couldn’t confirm the sync.";
      }
      setApply({ revision, applying: false, error: failed, syncs });
      refresh();
    }, settle);
    return () => clearTimeout(timer);
  }, [due, revision, apply.syncs, campaign.id, refresh]);

  const running = campaign.lifecycleState === "resumed";
  const stuck = started && waiting && !apply.applying && (Boolean(apply.error) || apply.syncs >= maxAutoSyncs);
  const busy = disabled || loading || Boolean(error) || apply.applying;

  return (
    <section className="set-section" aria-labelledby="set-connections">
      <div className="set-head">
        <h2 id="set-connections" className="cmp-h2">Connections</h2>
        {rows.length > 0 && <span>This campaign uses {list.format(rows.map(({ name }) => name))}.</span>}
      </div>
      {campaign.integrationConfigInvalid && <p role="alert" className="cmp-problem">
        Ask campaign chat to check the saved tool configuration before syncing or starting.
      </p>}
      {error && <p role="alert" className="cmp-problem">{error}</p>}
      {loading && !data && <p role="status" className="cmp-note">Checking tool connections…</p>}
      {rows.length > 0 && data && (
        <ul className="set-list">
          {rows.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={campaign.id}
            revision={revision} status={data} disabled={busy} refresh={refresh} expectSignIn={expectSignIn} />)}
        </ul>
      )}
      {data?.integrations && !rows.length && !error && !campaign.integrationConfigInvalid
        && <p className="cmp-note">This campaign doesn’t use any tools yet.</p>}
      {apply.applying && <p className="set-sync" role="status">
        Applying your changes to the agents…{running && " The campaign pauses for a moment while they update."}
      </p>}
      {stuck && revision && <div className="set-sync" role="alert">
        <span>{apply.error ?? "Some changes haven’t reached the agents yet."} Sync to apply them.</span>
        <CampaignToolSync campaignId={campaign.id} revision={revision} disabled={busy} />
      </div>}
      {!started && waiting && <p className="set-fine">Changes reach the agents when the campaign starts.</p>}
      <div className="set-more">
        <CampaignToolPicker campaignId={campaign.id} revision={data?.revision}
          added={new Set(rows.map(({ id }) => id))}
          disabled={busy || !data || Boolean(campaign.integrationConfigInvalid)} onAdded={refresh} />
        <button type="button" className="set-quiet" disabled={loading} onClick={() => refresh(true)}>
          {loading && data ? "Checking…" : "Check again"}
        </button>
      </div>
      {rows.some(({ binding }) => binding?.source === "composio") && <p className="set-fine">
        Composio uses a shared router. It can reach apps beyond those listed here.
      </p>}
    </section>
  );
}
