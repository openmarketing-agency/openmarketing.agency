/**
 * A campaign's connections on its Setup tab: each tool with how it's connected, and a way to add more. Once the
 * campaign has started, a saved change reaches its agents by itself while every tool is connected (see
 * campaign-tool-sync), and otherwise waits for the person to connect the tool or sync.
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import { syncCampaignAgentsAction } from "@/app/actions/workspace";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import { CampaignToolPicker } from "@/components/campaign-tool-picker";
import { CampaignToolSyncStatus } from "@/components/campaign-tool-sync";
import { unconnectedTools } from "@/lib/campaign-tools-view";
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
  const missing = data ? unconnectedTools(data).map(({ name }) => name) : [];
  const [syncing, setSyncing] = useState(false);
  const busy = disabled || loading || Boolean(error) || syncing;
  const syncStarted = useCallback(() => setSyncing(true), []);
  const synced = useCallback(() => { setSyncing(false); refresh(); }, [refresh]);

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
      {started && <CampaignToolSyncStatus campaignId={campaign.id} revision={revision} started={started}
        running={campaign.lifecycleState === "resumed"} waiting={waiting} missing={missing} sync={syncCampaignAgentsAction}
        busy={disabled || loading || Boolean(error)} onSyncStart={syncStarted} onSynced={synced} layout="setup" />}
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
