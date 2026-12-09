/**
 * A campaign's connections on its Setup tab: each tool with how it's connected, and a way to add more. It shows the
 * campaign's shared tools state (`useCampaignToolsState`), which also syncs saved changes once every tool is connected.
 */

"use client";

import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import { CampaignToolPicker } from "@/components/campaign-tool-picker";
import { SetupSyncNotice } from "@/components/campaign-tool-sync";
import { useCampaignToolsContext } from "@/lib/use-campaign-tools-state";
import type { CampaignToolsStatus } from "@/lib/use-campaign-tools";
import type { SavedCampaign } from "@/lib/server/agent-workspace";

export function CampaignTools({ campaign, disabled }: { campaign: SavedCampaign; disabled: boolean }) {
  const tools = useCampaignToolsContext();
  if (!tools) throw new Error("CampaignTools needs the campaign's tools state.");
  // While a sync runs, the tools stay as they are, so the agents get what the person sees.
  return <CampaignIntegrations campaign={campaign} status={tools.status} disabled={disabled || tools.applying}
    refresh={tools.refresh} expectSignIn={tools.expectSignIn} />;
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
  const busy = disabled || loading || Boolean(error);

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
      {started && <SetupSyncNotice />}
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
