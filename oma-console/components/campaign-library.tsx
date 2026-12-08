/** The campaigns page: every saved campaign as a clay card, filtered by whether it's running. */

"use client";

import { useActionState, useState, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowRight, Bot, ClipboardList, Link2 } from "lucide-react";

import type { changeCampaignRunAction } from "@/app/actions/workspace";
import { campaignWord } from "@/app/onboarding/campaign-look";
import { ClayWord, CrewStack, Cushion, type ClayTone } from "@/components/design-system";
import { OnboardingBanner } from "@/components/onboarding-banner";
import type { CampaignKanbanStatus } from "@/lib/server/agent-workspace";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";
import { Button } from "@/components/ui/button";

export type SavedCampaignSummary = {
  id: string;
  name: string;
  description: string;
  agentCount: number;
  /** Its agents' roles with the lead first, such as ["Team lead", "Outreach researcher"], as onboarding's plan shows them. */
  team?: string[];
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
type Draft = "preparing" | "briefed" | "waiting";
const draftText: Record<Draft, string> = {
  preparing: "Your agents are preparing this campaign.",
  briefed: "Its agents are briefed. It installs with the other campaigns.",
  waiting: "Waiting its turn in onboarding.",
};
/** Pauses or resumes a campaign: the server action, passed down by the page. */
type ChangeRun = typeof changeCampaignRunAction;

/** Each card's clay colour, in turn, so neighbours never match. */
const tones: ClayTone[] = ["lilac", "sky", "lemon", "peach", "mint"];

const newCampaign = "/dashboard?chat=new";

export function CampaignLibrary({ setup, onboarding, error, saved, changeRun }: {
  setup?: { needsRetry: boolean };
  /** Onboarding is underway or just finished: show its progress, and which campaigns are still drafts. */
  onboarding?: boolean;
  error?: string;
  saved?: SavedCampaignSummary[];
  changeRun?: ChangeRun;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [progress, setProgress] = useState<OnboardingProgress>();
  const drafts = draftCampaigns(progress);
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
          <Cushion asChild tone="peach">
            <Link href={newCampaign} scroll={false}><Plus size={18} />New campaign</Link>
          </Cushion>
        </div>
      </header>

      {onboarding && <OnboardingBanner campaignNames={Object.fromEntries((saved ?? []).map(({ id, name }) => [id, name]))}
        onProgress={setProgress} />}
      {setup && <ProjectSetup needsRetry={setup.needsRetry} />}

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
              <CampaignCard key={campaign.id} campaign={campaign} index={saved.indexOf(campaign)} changeRun={changeRun}
                draft={drafts?.get(campaign.id)} />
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

/**
 * While onboarding sets up campaigns, each one is a draft until its briefing is done and every campaign is installed.
 * Maps each draft to where it stands: being prepared now, briefed and waiting for the install, or waiting its turn.
 * Undefined once onboarding has nothing left to prepare.
 */
export function draftCampaigns(progress: OnboardingProgress | undefined) {
  if (!progress || progress.phase === "saved") return undefined;
  const drafts = new Map<string, Draft>();
  if (progress.phase !== "launching") {
    for (const id of progress.campaignIds) drafts.set(id, "waiting");
    return drafts;
  }
  const briefed = new Map(progress.launch.steps.filter(({ campaignId }) => campaignId).map(({ campaignId, state }) => [campaignId!, state]));
  for (const id of progress.campaignIds) {
    const state = briefed.get(id);
    drafts.set(id, state === "running" || progress.launch.installing ? "preparing" : state === "done" ? "briefed" : "waiting");
  }
  return drafts;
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

function CampaignCard({ campaign, index, changeRun, draft }: {
  campaign: SavedCampaignSummary; index: number; changeRun?: ChangeRun; draft?: Draft;
}) {
  const { name, description, agentCount, team, status, kanban } = campaign;
  const tone = tones[index % tones.length];
  const running = status === "Running";
  return (
    <article className="camp-card" data-draft={draft}>
      <div className="camp-band" data-clay={tone}>
        <span className="camp-status">
          {draft
            ? <span className="camp-pill" data-state="draft">
              {draft === "preparing" && <span className="ds-ring" style={{ "--ring-size": "11px" } as CSSProperties} aria-hidden="true" />}Draft
            </span>
            : running
              ? <span className="camp-pill" data-state="running"><span className="camp-live" />Running</span>
              : <span className="camp-pill">{status}</span>}
        </span>
        <span className="camp-hop"><span className="ds-wake"><ClayWord word={campaignWord(name, description)} tone={tone} /></span></span>
      </div>
      <div className="camp-body">
        <h3>{name}</h3>
        {description && <p className="camp-description">{description}</p>}
        {team?.length ? <CampaignTeam team={team} />
          : <span className="camp-crew">{agentCount === 0 ? "No agents yet" : `${agentCount} ${agentCount === 1 ? "agent" : "agents"}`}</span>}
        <TaskBar kanban={kanban} />
        {draft ? (
          <p className="camp-draft" role="status">
            {draftText[draft]} You can open it once it’s set up.
          </p>
        ) : (
          <div className="camp-actions">
            {changeRun && campaign.revision ? <RunControl campaign={campaign} changeRun={changeRun} /> : null}
            <Cushion asChild tone="navy" size="sm" className="camp-open"><Link href={"/campaigns/" + campaign.id}>Open campaign</Link></Cushion>
          </div>
        )}
      </div>
    </article>
  );
}

const kanbanMessages = {
  unconfigured: "No board configured", missing: "Board not found", ambiguous: "Board name matches multiple boards",
  unavailable: "Status unavailable",
};

/** The campaign's agents as up to three clay faces and a count, such as "5 agents". */
function CampaignTeam({ team }: { team: string[] }) {
  return (
    <span className="camp-team">
      <CrewStack roles={team.slice(0, 3)} label={team.join(", ")} />
      <span>{team.length} {team.length === 1 ? "agent" : "agents"}</span>
    </span>
  );
}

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
