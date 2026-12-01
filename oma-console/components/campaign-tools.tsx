/** Lists the campaign’s integrations and lets the operator stage a connection separately from sync. */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";
import { Button } from "@/components/ui/button";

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
      const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}/tools`, { cache: "no-store", signal: controller.signal });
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

  const { data, error, loading } = status;
  const rows = data?.integrations ?? [];
  return (
    <div className="campaign-tools">
      <header className="campaign-tools-heading">
        <div>
          <h2>Tools</h2>
          <p>These come from the integrations in this campaign’s config. Ask campaign chat to change the list.</p>
        </div>
        {revision && <CampaignToolSync campaignId={id} revision={data?.revision ?? revision} disabled={disabled || Boolean(data && loading)} />}
      </header>
      {campaign.integrationConfigInvalid && <p role="alert" className="form-error">
        Ask campaign chat to check the saved tool configuration before syncing or starting.
      </p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {data ? (
        <section className="campaign-tools-section" aria-labelledby="campaign-integrations">
          <div className="campaign-tools-section-heading">
            <h3 id="campaign-integrations">Integrations</h3>
            <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void check()}>Refresh connections</Button>
          </div>
          {rows.some(({ binding }) => binding?.source === "composio") && <p>
            Composio uses a shared router. It can expose apps beyond those selected here.
          </p>}
          {!rows.length && !campaign.integrationConfigInvalid && <p>This campaign doesn’t list any tools.</p>}
          <ul className="campaign-tools-list">
            {rows.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={id} revision={data.revision ?? revision}
              status={data} disabled={disabled || loading || Boolean(error)} refresh={() => void check()} />)}
          </ul>
        </section>
      ) : <>
        {loading && <p role="status">Checking tool connections…</p>}
        {error && <Button type="button" variant="ghost" size="sm" onClick={() => void check()}>Try again</Button>}
      </>}
    </div>
  );
}
