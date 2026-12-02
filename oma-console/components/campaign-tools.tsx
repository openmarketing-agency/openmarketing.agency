/** Displays saved agent toolsets, provider suggestions, and integration connections. */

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

  const { data, error, loading } = status;
  const rows = data?.integrations ?? [];
  const selected = rows.filter((row) => !row.suggested);
  const suggested = rows.filter((row) => row.suggested && row.composio);
  const legacySuggestions = campaign.suggestedIntegrations?.filter(({ id, slug }) =>
    slug && !rows.some((row) => row.id === id)) ?? [];
  const hasSuggestions = suggested.length > 0 || legacySuggestions.length > 0;
  const savedRevision = data?.revision ?? revision;
  const needsAgentUpdate = Boolean(data && !loading && !error && legacySuggestions.length);
  return (
    <div className="campaign-tools">
      <header className="campaign-tools-heading">
        <h2>Tools</h2>
        {savedRevision && <CampaignToolSync campaignId={id} revision={savedRevision} disabled={disabled || Boolean(data && loading)} />}
      </header>
      {campaign.integrationConfigInvalid && <p role="alert" className="form-error">
        Ask campaign chat to check the saved tool configuration before syncing or starting.
      </p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      {data ? (
        <section className="campaign-tools-section" aria-labelledby="campaign-integrations">
          <div className="campaign-tools-section-heading">
            <h3 id="campaign-integrations">Selected integrations</h3>
            <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void check()}>Refresh connections</Button>
          </div>
          {selected.some(({ binding }) => binding?.source === "composio") && <p>
            Composio uses a shared router. It can expose apps beyond those selected here.
          </p>}
          {!selected.length && !campaign.integrationConfigInvalid && <p>
            No integrations selected.{hasSuggestions && " A suggested toolkit is added here after you choose Connect."}
          </p>}
          {selected.length > 0 && <ul className="campaign-tools-list">
            {selected.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={id} revision={savedRevision}
              status={data} disabled={disabled || loading || Boolean(error)} refresh={() => void check()} />)}
          </ul>}
        </section>
      ) : <>
        {loading && <p role="status">Checking tool connections…</p>}
        {error && <Button type="button" variant="ghost" size="sm" onClick={() => void check()}>Try again</Button>}
      </>}
      {hasSuggestions && (
        <section className="campaign-tools-section" aria-labelledby="campaign-tool-suggestions">
          <h3 id="campaign-tool-suggestions">Suggested integrations</h3>
          {suggested.length > 0 && <p>Connect an optional Composio toolkit to add it to this campaign.</p>}
          {needsAgentUpdate && <p role="status">
            The running OMA Agent did not provide connection controls for some suggestions. Update the Agent to connect them.
            For a source checkout, stop the dev stack, run <code>make dev-install</code> from the repository root,
            then start <code>make dev</code> again.
          </p>}
          <ul className="campaign-tools-list">
            {data && suggested.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={id} revision={savedRevision}
              status={data} disabled={disabled || loading || Boolean(error)} refresh={() => void check()} />)}
            {legacySuggestions.map(({ id, name }) => <li key={id}>
              <div>
                <strong className="campaign-tools-name">{name}</strong>
              </div>
            </li>)}
          </ul>
        </section>
      )}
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
