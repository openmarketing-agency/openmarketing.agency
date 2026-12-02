/** Displays the campaign's integration connections and native agent toolsets. */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";
import { Button } from "@/components/ui/button";

type Status = { loading: boolean; data?: CampaignToolConnections; error?: string };

export function CampaignTools({ campaign, agentToolsets, disabled }: {
  campaign: SavedCampaign;
  agentToolsets: string[];
  disabled: boolean;
}) {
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
    return () => { clearTimeout(timer); current.current?.abort(); };
  }, [check, revision]);

  const savedRevision = status.data?.revision ?? revision;
  return (
    <div className="campaign-tools">
      <header className="campaign-tools-heading">
        <h2>Tools</h2>
        {savedRevision && <CampaignToolSync campaignId={id} revision={savedRevision}
          disabled={disabled || Boolean(status.data && status.loading)} />}
      </header>
      {campaign.integrationConfigInvalid && <p role="alert" className="form-error">
        Ask campaign chat to check the saved tool configuration before syncing or starting.
      </p>}
      <CampaignIntegrations campaign={campaign} status={status} disabled={disabled} refresh={check} />
      {agentToolsets.length > 0 && (
        <section className="campaign-tools-section" aria-labelledby="campaign-agent-toolsets">
          <h3 id="campaign-agent-toolsets">Configured agent toolsets</h3>
          <ul className="campaign-agent-chips">
            {agentToolsets.map((toolset) => <li key={toolset}>{toolset}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
}

export function CampaignIntegrations({ campaign, status, disabled, refresh }: {
  campaign: SavedCampaign;
  status: Status;
  disabled: boolean;
  refresh: () => void;
}) {
  const { data, error, loading } = status;
  const rows = data?.integrations?.filter((row) => !row.suggested || row.composio) ?? [];
  const availableIds = new Set(rows.map(({ id }) => id));
  const pendingStatus = campaign.suggestedIntegrations?.filter(({ id, slug }) => slug && !availableIds.has(id)) ?? [];
  const revision = data?.revision ?? campaign.configuration?.revision;

  return (
    <section className="campaign-tools-section" aria-labelledby="campaign-integrations">
      <div className="campaign-tools-section-heading">
        <h3 id="campaign-integrations">Integrations</h3>
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={refresh}>Refresh connections</Button>
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      {loading && !data && <p role="status">Checking tool connections…</p>}
      {rows.some(({ binding }) => binding?.source === "composio") && <p>
        Composio uses a shared router. It can expose apps beyond those listed here.
      </p>}
      {data && !loading && !error && pendingStatus.length > 0 && <p role="status">
        Update OMA Agent to check and connect the remaining integrations. For a source checkout, stop the dev stack,
        run <code>make dev-install</code> from the repository root, then start <code>make dev</code> again.
      </p>}
      {rows.length > 0 || pendingStatus.length > 0 ? (
        <ul className="campaign-tools-list">
          {data && rows.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={campaign.id}
            revision={revision} status={data} disabled={disabled || loading || Boolean(error)} refresh={refresh} />)}
          {pendingStatus.map(({ id, name }) => <li key={id}><strong className="campaign-tools-name">{name}</strong></li>)}
        </ul>
      ) : data && !error && !campaign.integrationConfigInvalid && <p>No integrations saved for this campaign.</p>}
    </section>
  );
}
