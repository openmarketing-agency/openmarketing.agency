/** Displays saved agent toolsets, provider suggestions, and integration connections. */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CampaignToolSync } from "@/components/campaign-editors";
import { CampaignIntegrationRow } from "@/components/campaign-integration-row";
import { RegenerateCampaignToolPlans } from "@/components/regenerate-campaign-tool-plans";
import type { CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";
import { Button } from "@/components/ui/button";

type Status = { loading: boolean; data?: CampaignToolConnections; error?: string };

export function CampaignTools({ campaign, agentNames, agentToolsets, disabled, runPending }: {
  campaign: SavedCampaign;
  agentNames: Record<string, string>;
  agentToolsets: string[];
  disabled: boolean;
  runPending: boolean;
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
  const suggestions = campaign.suggestedIntegrations?.filter((suggestion) => !rows.some(({ id }) => id === suggestion.id)) ?? [];
  const categories = campaign.integrationCategories ?? [];
  const showCategories = !suggestions.length && !rows.length && categories.length > 0;
  const savedRevision = data?.revision ?? revision;
  const canRegenerate = campaign.installationState === "installed" && campaign.lifecycleState === "paused";
  const channels = Object.entries(campaign.toolPlan?.channels ?? {});
  const connectorNames = new Map([...(campaign.suggestedIntegrations ?? []), ...rows]
    .map(({ id: connectorId, name }) => [connectorId, name]));
  return (
    <div className="campaign-tools">
      <header className="campaign-tools-heading">
        <div>
          <h2>Tools</h2>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {savedRevision && canRegenerate && <RegenerateCampaignToolPlans
            campaigns={[{ id, name: campaign.name, revision: savedRevision }]} disabled={runPending || loading} />}
          {savedRevision && <CampaignToolSync campaignId={id} revision={savedRevision} disabled={disabled || Boolean(data && loading)} />}
        </div>
      </header>
      {campaign.toolPlan && (
        <section className="campaign-tools-section" aria-labelledby="campaign-saved-tool-plan">
          <h3 id="campaign-saved-tool-plan">Saved tool plan</h3>
          <ol className="campaign-tools-list" role="list">
            {campaign.toolPlan.tasks.map(({ task, agent, toolsets, connectors, work, verification, fallback }) => (
              <li key={task}>
                <div className="grid min-w-0 gap-1">
                  <h4 className="campaign-tools-name">{task}</h4>
                  {work && <p>{work}</p>}
                  <p className="text-sm text-muted-foreground">
                    {agentNames[agent] ?? agent} · {toolsets.join(", ")}
                  </p>
                  {connectors.length > 0 && <p className="text-sm">
                    <strong>Connectors</strong> {connectors.map((id) => connectorNames.get(id) ?? id).join(", ")}
                  </p>}
                  {verification && <p className="text-sm"><strong>Verify</strong> {verification}</p>}
                  {fallback && <p className="text-sm"><strong>Fallback</strong> {fallback}</p>}
                </div>
              </li>
            ))}
          </ol>
          {channels.length > 0 && <div>
            <h4 className="campaign-tools-name">Social channels</h4>
            <ul className="campaign-tools-list" aria-label="Social channel decisions">
              {channels.map(([channel, { mode, reason, task }]) => <li key={channel}>
                <div className="grid min-w-0 gap-1">
                  <p><strong>{connectorNames.get(channel) ?? channel} · {mode}</strong> {reason}</p>
                  {task && <p className="text-sm text-muted-foreground">{task}</p>}
                </div>
              </li>)}
            </ul>
          </div>}
        </section>
      )}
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
          {rows.some(({ binding }) => binding?.source === "composio") && <p>
            Composio uses a shared router. It can expose apps beyond those selected here.
          </p>}
          {!rows.length && !campaign.integrationConfigInvalid && <p>No integrations selected.</p>}
          {rows.length > 0 && <ul className="campaign-tools-list">
            {rows.map((row) => <CampaignIntegrationRow key={row.id} row={row} campaignId={id} revision={data.revision ?? revision}
              status={data} disabled={disabled || loading || Boolean(error)} refresh={() => void check()} />)}
          </ul>}
        </section>
      ) : <>
        {loading && <p role="status">Checking tool connections…</p>}
        {error && <Button type="button" variant="ghost" size="sm" onClick={() => void check()}>Try again</Button>}
      </>}
      {(suggestions.length > 0 || showCategories) && (
        <section className="campaign-tools-section" aria-labelledby="campaign-tool-suggestions">
          <h3 id="campaign-tool-suggestions">Suggested integrations</h3>
          {suggestions.length > 0 ? (
            <>
              <p>Optional providers for the campaign. OMA needs a connection to use one.</p>
              <ul className="campaign-tools-list">
                {suggestions.map(({ id, name }) => <li key={id}><span className="campaign-tools-name">{name} <code>{id}</code></span></li>)}
              </ul>
            </>
          ) : <p>Ask campaign chat to suggest providers for {categories.join(", ")}.</p>}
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
