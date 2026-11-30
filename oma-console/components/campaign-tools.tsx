/** Lists the campaign’s integrations and lets the operator stage a connection separately from sync. */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import { CampaignCustomMcp, CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";
import { Button } from "@/components/ui/button";

type Status = { loading: boolean; data?: CampaignToolConnections; error?: string };

export function CampaignTools({ campaign, disabled }: { campaign: SavedCampaign; disabled: boolean }) {
  const { configuration, id } = campaign;
  const revision = configuration?.revision;
  const composio = (campaign.requiredIntegrations ?? []).filter(({ slug }) => slug);
  const manual = campaign.manualIntegrations ?? [];
  const hasTools = composio.length > 0 || manual.length > 0 || Boolean(campaign.requiredIntegrations?.length);
  const [status, setStatus] = useState<Status>({ loading: true });
  const current = useRef<AbortController>(null);
  const check = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setStatus((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(id)}/tools`, { cache: "no-store", signal: controller.signal });
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        if (!controller.signal.aborted) setStatus({ loading: false });
        return;
      }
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
  const rows = data?.integrations;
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
        Ask campaign chat to fix the tool IDs before syncing or starting.
      </p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {rows && data ? (
        <section className="campaign-tools-section" aria-labelledby="campaign-integrations">
          <div className="campaign-tools-section-heading">
            <h3 id="campaign-integrations">Integrations</h3>
            <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void check()}>{loading ? "Checking…" : "Refresh connections"}</Button>
          </div>
          {!rows.length && !campaign.integrationConfigInvalid && <p>This campaign doesn’t list any tools.</p>}
          <ul className="campaign-tools-list">
            {rows.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={id} revision={data.revision ?? revision}
              legacyMcp={manual.some((item) => item.id === row.id && item.url)} status={data}
              disabled={disabled || loading || Boolean(error)} refresh={check} />)}
          </ul>
        </section>
      ) : <>
        {!hasTools && !campaign.integrationConfigInvalid && !loading && <p className="campaign-tools-empty">This campaign doesn’t list any tools.</p>}
        {!data && loading && <p role="status">Checking tool connections…</p>}
        {composio.length > 0 && <section className="campaign-tools-section" aria-labelledby="campaign-tools-composio">
          <div className="campaign-tools-section-heading">
            <div>
              <h3 id="campaign-tools-composio">Composio apps</h3>
              {data && !data.configured && <p>Set up Composio in <Link href="/settings">Settings</Link> to check these apps.</p>}
            </div>
            <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void check()}>Check again</Button>
          </div>
          <ul className="campaign-tools-list">
            {composio.map(({ id, name, slug }) => {
              const connected = data?.configured && slug ? data.connections[slug] : undefined;
              return <li key={id} data-state={connected == null ? "unknown" : connected ? "connected" : "missing"}>
                <span className="campaign-tools-name">{name}</span>
                <span className="campaign-tools-status">{loading ? "Checking…" : connected == null ? "Status unavailable"
                  : connected ? "Connected" : "Not connected · Connect it in your Composio dashboard"}</span>
              </li>;
            })}
          </ul>
        </section>}
        {!loading && !error && manual.length > 0 && <section className="campaign-tools-section" aria-labelledby="campaign-tools-custom">
          <h3 id="campaign-tools-custom">Custom MCP</h3>
          <p>Composio doesn’t cover these tools. Save an MCP endpoint for each before starting the campaign.</p>
          {configuration ? <div className="campaign-custom-mcp">
            {manual.map((integration) => <CampaignCustomMcp key={integration.id} integration={integration} campaignId={id} revision={configuration.revision} />)}
          </div> : <p className="notice">Campaign settings are unavailable. Check the agent workspace and reload.</p>}
        </section>}
        {error && !composio.length && <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void check()}>Try again</Button>}
      </>}
    </div>
  );
}
