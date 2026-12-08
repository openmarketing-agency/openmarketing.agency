/** The campaigns page: every saved campaign as a clay card, filtered by whether it's running, plus a separate GEO proposal when OMA finds a gap. */

"use client";

import { useActionState, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, Bot, ClipboardList, Link2 } from "lucide-react";

import type { changeCampaignRunAction } from "@/app/actions/workspace";
import { CheckAiSearchCoverage } from "@/components/check-ai-search-coverage";
import { Cushion, mascots, objects, type ClayTone, type ObjectName } from "@/components/design-system";
import type { CampaignKanbanStatus, CampaignSuggestion } from "@/lib/server/agent-workspace";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

export type SavedCampaignSummary = {
  id: string;
  name: string;
  description: string;
  agentCount: number;
  /** The lifecycle label: Running, Paused, Pausing…, Draft or Setup incomplete. */
  status: string;
  installed: boolean;
  /** The configuration revision a pause or resume must name; absent when the campaign can't be changed here. */
  revision?: string;
  /** Its tool settings need fixing before it can start. */
  blocked: boolean;
  kanban?: CampaignKanbanStatus;
  playbook?: { id: string; name: string };
  brand?: { id: string; name: string };
};

type Filter = "all" | "running" | "paused";
/** Pauses or resumes a campaign: the server action, passed down by the page. */
type ChangeRun = typeof changeCampaignRunAction;

/** Each card's clay colour and the object that floats on it, in turn. */
const looks: { tone: ClayTone; object: ObjectName; width: number; motion: "sway" | "breathe" | "drift"; beam?: boolean }[] = [
  { tone: "lilac", object: "signboat", width: 140, motion: "sway" },
  { tone: "sky", object: "lighthouse", width: 64, motion: "breathe", beam: true },
  { tone: "lemon", object: "bottle", width: 58, motion: "drift" },
  { tone: "peach", object: "campaigns", width: 160, motion: "sway" },
];

/** The faces in a card's crew line: Orca leads, with two of the crew's props. */
const crewFaces: { tone: ClayTone; src: string | null; width: number }[] = [
  { tone: "sky", src: mascots.orca.src, width: 31 },
  { tone: "lilac", src: objects.bottle.src, width: 11 },
  { tone: "peach", src: objects.signboat.src, width: 20 },
];

const newCampaign = "/dashboard?chat=new";

export function CampaignLibrary({ setup, onboarding, error, saved, suggestion, changeRun }: {
  setup?: { needsRetry: boolean };
  onboarding?: ReactNode;
  error?: string;
  saved?: SavedCampaignSummary[];
  suggestion?: CampaignSuggestion;
  changeRun?: ChangeRun;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const running = saved?.filter(({ status }) => status === "Running") ?? [];
  const shown = (saved ?? []).filter(({ status }) => filter === "all" || (filter === "running") === (status === "Running"));
  const tabs: { id: Filter; label: string; count: number }[] = [
    { id: "all", label: "All", count: saved?.length ?? 0 },
    { id: "running", label: "Running", count: running.length },
    { id: "paused", label: "Paused", count: (saved?.length ?? 0) - running.length },
  ];
  const brands = unique(saved?.map(({ brand }) => brand));
  const playbooks = unique(saved?.map(({ playbook }) => playbook));

  return (
    <div className="camp-page">
      <header className="camp-head">
        <div className="camp-title">
          <h1>Campaigns</h1>
          <p>Plan work, configure your agents, and review what’s ready to deploy.</p>
        </div>
        <div className="camp-head-actions">
          {!!saved?.length && <CheckAiSearchCoverage />}
          <Cushion asChild tone="peach">
            <Link href={newCampaign} scroll={false}><Plus size={18} />New campaign</Link>
          </Cushion>
        </div>
      </header>

      {onboarding}
      {setup && <ProjectSetup needsRetry={setup.needsRetry} />}
      {suggestion && <CampaignSuggestionCard suggestion={suggestion} />}

      {saved ? (
        <>
          {saved.length > 0 && (
            <div className="camp-toolbar">
              <div role="tablist" aria-label="Filter campaigns" className="camp-tabs">
                {tabs.map(({ id, label, count }) => (
                  <button key={id} type="button" role="tab" aria-selected={filter === id} aria-controls="campaign-cards"
                    className={filter === id ? "ds-cushion" : undefined} onClick={() => setFilter(id)}>
                    {label} {count}
                  </button>
                ))}
              </div>
              {brands.length === 1 && (
                <span className="camp-scope">
                  All for <Link href={"/workspace/brands/" + brands[0].id}>{brands[0].name}</Link>
                  {playbooks.length === 1 && <> · <Link href={"/workspace/playbooks/" + playbooks[0].id}>{playbooks[0].name}</Link></>}
                </span>
              )}
            </div>
          )}
          <div id="campaign-cards" className="camp-grid" role={saved.length ? "tabpanel" : undefined}>
            {shown.map((campaign) => (
              <CampaignCard key={campaign.id} campaign={campaign} index={saved.indexOf(campaign)} changeRun={changeRun} />
            ))}
            <Link href={newCampaign} scroll={false} className="camp-new">
              <span className="camp-new-icon"><Plus size={28} /></span>
              <span className="camp-new-label">New campaign</span>
              <span className="camp-new-hint">Tell Orca the goal. The agents plan the rest.</span>
            </Link>
          </div>
        </>
      ) : (
        <div className="empty-state campaign-empty">
          <h3>Campaign workspace unavailable</h3>
          <p role={error ? "alert" : undefined}>{error ?? "Start the full Docker stack to access saved campaigns."}</p>
        </div>
      )}
    </div>
  );
}

function unique<T extends { id: string }>(items: (T | undefined)[] | undefined) {
  return [...new Map((items ?? []).filter((item): item is T => Boolean(item)).map((item) => [item.id, item])).values()];
}

function Plus({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
  );
}

function CampaignCard({ campaign, index, changeRun }: { campaign: SavedCampaignSummary; index: number; changeRun?: ChangeRun }) {
  const { name, description, agentCount, status, kanban } = campaign;
  const look = looks[index % looks.length];
  const running = status === "Running";
  const delay = { animationDelay: `${index * -0.8}s` } as CSSProperties;
  // Paused campaigns move slowly; running ones at full speed.
  const pace = running ? "" : " camp-slow";
  return (
    <article className="camp-card">
      <div className="camp-band" data-clay={look.tone}>
        <span className="camp-status">
          {running
            ? <span className="camp-pill" data-state="running"><span className="camp-live" />Running</span>
            : <span className="camp-pill">{status}</span>}
        </span>
        <span aria-hidden="true" className={"camp-shade" + pace}
          style={{ ...delay, width: Math.round(look.width * 1.1), marginLeft: -Math.round(look.width * 0.55) }} />
        <span className="camp-hop">
          {look.beam && <>
            <span aria-hidden="true" className={"camp-beam" + pace} />
            <span aria-hidden="true" className={"camp-glow" + pace} />
          </>}
          {/* Decorative clay objects from public/; next/image would add nothing here. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={`camp-object camp-${look.motion}${pace}`} src={objects[look.object].src ?? undefined} alt=""
            style={{ ...delay, width: look.width }} />
        </span>
      </div>
      <div className="camp-body">
        <h3>{name}</h3>
        {description && <p className="camp-description">{description}</p>}
        <span className="camp-crew">
          {agentCount > 0 && (
            <span className="camp-faces" aria-hidden="true">
              {crewFaces.map((face, faceIndex) => (
                <span key={faceIndex} className="camp-face" data-clay={face.tone}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={face.src ?? undefined} alt="" style={{ width: face.width, marginLeft: -Math.floor(face.width / 2) }} />
                </span>
              ))}
            </span>
          )}
          <span>{agentCount === 0 ? "No agents yet" : `${agentCount} ${agentCount === 1 ? "agent" : "agents"}`}</span>
        </span>
        <TaskBar kanban={kanban} />
        <div className="camp-actions">
          {changeRun && campaign.revision ? <RunControl campaign={campaign} changeRun={changeRun} /> : null}
          <Cushion asChild tone="navy" size="sm" className="camp-open"><Link href={"/campaigns/" + campaign.id}>Open campaign</Link></Cushion>
        </div>
      </div>
    </article>
  );
}

const kanbanMessages = {
  unconfigured: "No board configured", missing: "Board not found", ambiguous: "Board name matches multiple boards",
  unavailable: "Status unavailable",
};

/** The campaign's Kanban as one bar: done, blocked, in progress, and still to do. */
function TaskBar({ kanban }: { kanban?: CampaignKanbanStatus }) {
  if (!kanban) return null;
  if (kanban.state !== "ready") return <span className="camp-note">{kanbanMessages[kanban.state]}</span>;
  const counts = kanban.counts;
  const count = (...stages: string[]) => stages.reduce((sum, stage) => sum + (counts[stage] ?? 0), 0);
  const named = ["done", "blocked", "running", "review"];
  const other = Object.keys(counts).filter((stage) => !named.includes(stage));
  const parts = [
    { label: "done", tone: "mint", value: count("done") },
    { label: "blocked", tone: "peach", value: count("blocked") },
    { label: "in progress", tone: "lemon", value: count("running", "review") },
    { label: "to do", tone: "sky", value: count(...other) },
  ].filter(({ value }) => value > 0);
  if (!parts.length) return <span className="camp-note">No tasks yet</span>;
  return (
    <div className="camp-tasks">
      <div className="camp-bar" role="img" aria-label={parts.map(({ value, label }) => `${value} ${label}`).join(", ")}>
        {parts.map(({ label, tone, value }) => <span key={label} data-clay={tone} style={{ flex: value }} />)}
      </div>
      <div className="camp-legend" aria-hidden="true">
        {parts.map(({ label, tone, value }) => <span key={label}><span data-clay={tone} />{value} {label}</span>)}
      </div>
    </div>
  );
}

/** Pause for a running campaign; Resume (or Start) for one that isn't. Its result shows under the card's buttons. */
function RunControl({ campaign, changeRun }: { campaign: SavedCampaignSummary; changeRun: ChangeRun }) {
  const { id, status, installed, revision, blocked } = campaign;
  const [result, action, pending] = useActionState(changeRun.bind(null, id), {});
  const running = status === "Running";
  const pausing = status === "Pausing…";
  if (!running && blocked && !pausing) {
    return <Cushion asChild tone="mint" size="sm"><Link href={`/campaigns/${id}?view=tools`}>Set up tools</Link></Cushion>;
  }
  return (
    <form action={action}>
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="state" value={running ? "paused" : "resumed"} />
      <Cushion type="submit" tone={running || pausing ? "white" : "mint"} size="sm" disabled={pending || pausing}>
        {!running && !pausing && <svg width="11" height="13" viewBox="0 0 12 14" aria-hidden="true"><path d="M1 1.5v11l10-5.5z" fill="currentColor" /></svg>}
        {pending ? (running ? "Pausing…" : "Starting…") : pausing ? "Pausing…" : running ? "Pause" : installed ? "Resume" : "Start"}
      </Cushion>
      {result.error && !pending && <p className="camp-error" role="alert">{result.error}</p>}
      {result.warning && !result.error && !pending && <p className="camp-note" role="status">{result.warning}</p>}
    </form>
  );
}

function ProjectSetup({ needsRetry }: { needsRetry: boolean }) {
  return (
    <section className="campaign-setup" aria-labelledby="campaign-setup-heading">
      <div>
        <h2 id="campaign-setup-heading">{needsRetry ? "Finish sending your project" : "Start with your project"}</h2>
        <p>{needsRetry
          ? "Your project links are saved. Reopen setup to send them to oma-agent."
          : "Share a website or GitHub repository so oma-agent has context to plan your campaigns."}</p>
        <Button asChild size="lg"><Link href="/onboarding">
          {needsRetry ? "Finish project setup" : "Set up your project"}<ArrowRight size={16} aria-hidden="true" />
        </Link></Button>
      </div>
      <ol aria-label="Campaign workflow">
        <li><Link2 size={18} aria-hidden="true" />{needsRetry ? "Project links saved" : "Share your project links"}</li>
        <li><ClipboardList size={18} aria-hidden="true" />Review the saved campaign plan</li>
        <li><Bot size={18} aria-hidden="true" />Configure agents and deploy</li>
      </ol>
    </section>
  );
}

function CampaignSuggestionCard({ suggestion }: { suggestion: CampaignSuggestion }) {
  return <section className="max-w-3xl" aria-labelledby="geo-suggestion-heading">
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
