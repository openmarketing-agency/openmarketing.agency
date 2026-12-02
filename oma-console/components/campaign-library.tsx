/** Lists saved campaigns and shows a separate GEO proposal when OMA finds a gap. */

"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Bot, ClipboardList, Link2, Megaphone, Search, Users } from "lucide-react";

import { CampaignKanban } from "@/components/campaign-kanban";
import { SuggestCampaignTools } from "@/components/suggest-campaign-tools";
import type { CampaignKanbanStatus, CampaignSuggestion } from "@/lib/server/agent-workspace";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type SavedCampaignSummary = {
  id: string;
  name: string;
  description: string;
  version: string;
  agentCount: number;
  status?: string;
  toolSuggestionRevision?: string;
  kanban?: CampaignKanbanStatus;
  playbook?: { id: string; name: string };
  brand?: { id: string; name: string };
};

export function CampaignLibrary({ setup, onboarding, sidebar, error, saved, suggestion }: {
  setup?: { needsRetry: boolean };
  onboarding?: ReactNode;
  sidebar?: ReactNode;
  error?: string;
  saved?: SavedCampaignSummary[];
  suggestion?: CampaignSuggestion;
}) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const normalizedQuery = query.toLowerCase().trim();
  const filtered = saved?.filter(({ name, description, brand, playbook }) =>
    [name, description, brand?.name, playbook?.name].join(" ").toLowerCase().includes(normalizedQuery),
  ) ?? [];
  const refreshable = saved?.flatMap(({ id, name, toolSuggestionRevision }) => toolSuggestionRevision
    ? [{ id, name, revision: toolSuggestionRevision }] : []) ?? [];

  return (
    <div className="agent-library-page campaign-page">
      <header className="campaign-heading">
        <h1>Campaigns</h1>
        <p>Plan work, configure your agents, and review what’s ready to deploy.</p>
        {refreshable.length > 0 && <div className="mt-3">
          <SuggestCampaignTools campaigns={refreshable} bulk />
        </div>}
      </header>
      {onboarding}
      {setup && (
        <section className="campaign-setup" aria-labelledby="campaign-setup-heading">
          <div>
            <h2 id="campaign-setup-heading">{setup.needsRetry ? "Finish sending your project" : "Start with your project"}</h2>
            <p>{setup.needsRetry
              ? "Your project links are saved. Reopen setup to send them to oma-agent."
              : "Share a website or GitHub repository so oma-agent has context to plan your campaigns."}</p>
            <Button asChild size="lg"><Link href="/onboarding">
              {setup.needsRetry ? "Finish project setup" : "Set up your project"}<ArrowRight size={16} aria-hidden="true" />
            </Link></Button>
          </div>
          <ol aria-label="Campaign workflow">
            <li><Link2 size={18} aria-hidden="true" />{setup.needsRetry ? "Project links saved" : "Share your project links"}</li>
            <li><ClipboardList size={18} aria-hidden="true" />Review the saved campaign plan</li>
            <li><Bot size={18} aria-hidden="true" />Configure agents and deploy</li>
          </ol>
        </section>
      )}
      {suggestion && <CampaignSuggestionCard suggestion={suggestion} />}
      <div className="campaign-dashboard-layout">
        <section className="campaign-library" aria-labelledby="saved-campaigns-heading">
          <h2 id="saved-campaigns-heading">Saved campaigns</h2>
          {!!saved?.length && (
            <div className="campaign-search">
              <label className="search-box">
                <Search size={16} aria-hidden="true" />
                <Input ref={search} type="search" aria-label="Search campaigns" placeholder="Search by campaign, brand, or playbook"
                  value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <span role="status">
                {normalizedQuery ? filtered.length + " of " : ""}{saved.length} {saved.length === 1 ? "campaign" : "campaigns"}
              </span>
            </div>
          )}
          {filtered.length > 0 && (
            <Card className="campaign-list-panel"><ul className="campaign-list">
              {filtered.map(({ id, name, description, version, brand, playbook, agentCount, status, kanban }) => (
                <li className="campaign-entry" key={id}>
                  <h3>
                    <Link className="campaign-entry-link" href={"/campaigns/" + id}>
                      <span className="campaign-entry-icon"><Megaphone size={19} aria-hidden="true" /></span>
                      <span className="campaign-entry-name">{name}</span><ArrowRight size={17} aria-hidden="true" />
                    </Link>
                  </h3>
                  {description && <p>{description}</p>}
                  <div className="campaign-entry-context">
                    {status && <Badge variant="secondary" className="campaign-deployment-status" data-state={status}>{status}</Badge>}
                    <span className="campaign-agent-count"><Users size={14} aria-hidden="true" />{agentCount} {agentCount === 1 ? "agent" : "agents"}</span>
                    {brand && <Link href={"/workspace/brands/" + brand.id}>{brand.name}</Link>}
                    {playbook && <Link href={"/workspace/playbooks/" + playbook.id}>{playbook.name}</Link>}
                    {version && <Badge variant="outline" className="version-label">v{version}</Badge>}
                  </div>
                  {kanban && <CampaignKanban status={kanban} />}
                </li>
              ))}
            </ul></Card>
          )}
          {saved?.length === 0 && (
            <div className="empty-state campaign-empty">
              <h3>No campaigns yet</h3>
              <p>Campaigns appear here when oma-agent saves them.</p>
            </div>
          )}
          {!saved && (
            <div className="empty-state campaign-empty">
              <h3>Campaign workspace unavailable</h3>
              <p role={error ? "alert" : undefined}>{error ?? "Start the full Docker stack to access saved campaigns."}</p>
            </div>
          )}
          {!!saved?.length && filtered.length === 0 && (
            <div className="empty-state campaign-empty">
              <h3>No matching campaigns</h3>
              <p>Try a campaign, brand, or playbook name.</p>
              <Button variant="outline" onClick={() => { setQuery(""); search.current?.focus(); }}>Clear search</Button>
            </div>
          )}
        </section>
        {sidebar && <aside className="campaign-dashboard-sidebar" aria-label="Workspace records">{sidebar}</aside>}
      </div>
    </div>
  );
}

function CampaignSuggestionCard({ suggestion }: { suggestion: CampaignSuggestion }) {
  return <section className="mt-6 max-w-3xl" aria-labelledby="geo-suggestion-heading">
    <Card className="gap-4">
      <CardHeader>
        <h2 id="geo-suggestion-heading" className="text-sm font-medium text-muted-foreground">Suggested GEO campaign</h2>
        <h3 className="text-lg font-semibold">{suggestion.name}</h3>
        <p>{suggestion.description}</p>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div>
          <h4 className="font-medium">Goals</h4>
          <ul className="list-disc ps-5">
            {suggestion.goals.map((goal) => <li key={goal}>{goal}</li>)}
          </ul>
        </div>
        <p><strong>Review cadence</strong> {suggestion.cadence}</p>
        <details>
          <summary className="cursor-pointer font-medium">Review proposed tasks</summary>
          <ol className="mt-3 grid gap-3 ps-5 list-decimal">
            {suggestion.tasks.map(({ name, work, verification, toolsets, connectors, fallback }) => <li key={name}>
              <div className="grid gap-1">
                <h4 className="font-medium">{name}</h4>
                <p>{work}</p>
                <p className="text-sm"><strong>Evidence</strong> {verification}</p>
                {toolsets.length > 0 && <p className="text-sm"><strong>Tools</strong> {toolsets.join(", ")}</p>}
                {connectors.length > 0 && <p className="text-sm"><strong>Optional connectors</strong> {connectors.join(", ")}</p>}
                {fallback && <p className="text-sm"><strong>Fallback</strong> {fallback}</p>}
              </div>
            </li>)}
          </ol>
        </details>
      </CardContent>
    </Card>
  </section>;
}
