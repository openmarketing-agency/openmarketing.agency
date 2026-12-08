/** A campaign's connections on its Setup tab: each tool with how it's connected, and a way to add more. */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import { CampaignToolPicker } from "@/components/campaign-tool-picker";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";

type Status = { loading: boolean; data?: CampaignToolConnections; error?: string };

export function CampaignTools({ campaign, disabled }: { campaign: SavedCampaign; disabled: boolean }) {
  const { configuration, id } = campaign;
  const revision = configuration?.revision;
  const [status, setStatus] = useState<Status>({ loading: true });
  const current = useRef<AbortController>(null);
  const check = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setStatus((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}/tools`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: controller.signal,
      });
      if (!response.ok) throw new Error("Couldn’t check tool connections");
      const data: CampaignToolConnections = await response.json();
      if (!controller.signal.aborted) setStatus({ loading: false, data });
    } catch {
      if (!controller.signal.aborted) setStatus((previous) => ({ ...previous, loading: false, error: "Couldn’t check tool connections. Try again." }));
    }
  }, [id]);

  useEffect(() => {
    const timer = setTimeout(() => void check(), 0);
    // Coming back from signing in elsewhere checks again.
    const again = () => { if (!document.hidden) void check(); };
    document.addEventListener("visibilitychange", again);
    return () => { clearTimeout(timer); current.current?.abort(); document.removeEventListener("visibilitychange", again); };
  }, [check, revision]);

  return <CampaignIntegrations campaign={campaign} status={status} disabled={disabled} refresh={check} />;
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

export function CampaignIntegrations({ campaign, status, disabled, refresh }: {
  campaign: SavedCampaign;
  status: Status;
  disabled: boolean;
  refresh: () => void;
}) {
  const { data, error, loading } = status;
  const rows = data?.integrations ?? [];
  const revision = data?.revision ?? campaign.configuration?.revision;
  const unsynced = rows.some(({ applied }) => !applied);
  const sync = revision && <CampaignToolSync campaignId={campaign.id} revision={revision} disabled={disabled || loading} quiet={!unsynced} />;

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
            revision={revision} status={data} disabled={disabled || loading || Boolean(error)} refresh={refresh} />)}
        </ul>
      )}
      {data?.integrations && !rows.length && !error && !campaign.integrationConfigInvalid
        && <p className="cmp-note">This campaign doesn’t use any tools yet.</p>}
      {unsynced && <div className="set-sync">
        <span>Some changes are saved but not in use yet. Sync so the agents pick them up.</span>
        {sync}
      </div>}
      <div className="set-more">
        <CampaignToolPicker campaignId={campaign.id} revision={data?.revision}
          added={new Set(rows.map(({ id }) => id))}
          disabled={disabled || loading || !data || Boolean(campaign.integrationConfigInvalid)} onAdded={refresh} />
        <button type="button" className="set-quiet" disabled={loading} onClick={refresh}>{loading && data ? "Checking…" : "Check again"}</button>
        {!unsynced && sync}
      </div>
      {rows.some(({ binding }) => binding?.source === "composio") && <p className="set-fine">
        Composio uses a shared router. It can reach apps beyond those listed here.
      </p>}
    </section>
  );
}
