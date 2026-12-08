/**
 * A campaign's Agents tab: how work passes through the team, then each agent with what it's doing now, when it runs
 * and its status. Choosing an agent opens its page: who it is, its schedule and everything it did, newest first.
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Clock3, LoaderCircle, Wrench } from "lucide-react";

import { CampaignJobEditor } from "@/components/campaign-job-editor";
import { Trace } from "@/components/campaign-overview";
import { CrewAvatar, CrewFigure, crew, crewFace } from "@/components/design-system";
import { useCampaignFeed } from "@/components/use-campaign-feed";
import {
  agentFaceRole, agentFlow, agentLabel, agentNow, agentRuns, agentTools, statusLabels, type AgentStatus, type TeamAgent,
} from "@/lib/campaign-agents";
import { activityDays, type ActivityRow } from "@/lib/campaign-overview";
import type { CampaignProgressSnapshot } from "@/lib/server/campaign-progress";
import type { CampaignActivityIndex } from "@/lib/server/campaign-activity";

export type AgentsCampaign = {
  id: string;
  orchestrator?: string;
  running: boolean;
  /** Whether drafts wait for the reviewer's approval before they're published. */
  approves: boolean;
  /** A note for schedule editors while scheduled work is on hold. */
  scheduleNote?: string;
  /** Agents whose schedules can be edited here. */
  editable: string[];
};

export function CampaignAgentsPanel({ campaign, agents, missing, waiting }: {
  campaign: AgentsCampaign;
  agents: TeamAgent[];
  /** Agents the campaign names that have no saved profile. */
  missing: string[];
  waiting: number;
}) {
  const query = useSearchParams();
  const [refresh, setRefresh] = useState(0);
  const progress = useCampaignFeed<CampaignProgressSnapshot>(`/api/campaigns/${encodeURIComponent(campaign.id)}/progress`, refresh);
  const snapshot = progress?.data;
  // The coordinator leads the team, so it comes first; the rest keep their saved order.
  const team = [...agents.filter(({ id }) => id === campaign.orchestrator), ...agents.filter(({ id }) => id !== campaign.orchestrator)];
  const selected = team.find(({ id }) => id === query.get("agent"));
  const context = { snapshot, running: campaign.running, waiting, orchestrator: campaign.orchestrator };
  const link = (agent?: string) => {
    const params = new URLSearchParams(query.toString());
    params.set("view", "agents");
    if (agent) params.set("agent", agent);
    else params.delete("agent");
    return { href: `/campaigns/${encodeURIComponent(campaign.id)}?${params}`, scroll: false, prefetch: false };
  };

  if (selected) {
    return <AgentPage key={selected.id} agent={selected} team={team} campaign={campaign} context={context} link={link}
      onRefresh={() => setRefresh((value) => value + 1)} />;
  }
  if (!team.length && !missing.length) return <p className="cmp-note">No agents are saved for this campaign yet.</p>;
  const flow = agentFlow(team, campaign.orchestrator, campaign.approves);
  return (
    <div className="agt">
      {team.length > 1 && (
        <section className="agt-flow-section" aria-labelledby="agt-flow-h">
          <h2 id="agt-flow-h" className="cmp-h2">How the work gets done</h2>
          <div className="agt-flow">
            <ol className="agt-steps">
              {flow.steps.map((step) => step.kind === "approve" ? (
                <li key="approve" className="agt-step">
                  <span className="agt-you" aria-hidden="true">You</span>
                  <strong>You approve</strong>
                  <span>{waiting ? `${waiting} waiting` : "Nothing waiting"}</span>
                </li>
              ) : (
                <li key={step.agent.id} className="agt-step">
                  <Link {...link(step.agent.id)} className="agt-step-link" aria-label={`Open ${agentLabel(step.agent.id, campaign.orchestrator)}’s activity`}>
                    <CrewFigure role={agentFaceRole(step.agent.id, campaign.orchestrator)} height={72} className="ds-bob" />
                    <strong>{agentLabel(step.agent.id, campaign.orchestrator)}</strong>
                    {step.agent.description && <span>{step.agent.description}</span>}
                  </Link>
                </li>
              ))}
            </ol>
            {flow.aside.map((agent) => (
              <Link key={agent.id} {...link(agent.id)} className="agt-aside">
                <CrewAvatar role={agentFaceRole(agent.id, campaign.orchestrator)} size={28} title="" />
                <span><strong>{agentLabel(agent.id, campaign.orchestrator)}</strong> {lowerFirst(agent.description)}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
      <section className="agt-table" aria-label="Agents">
        <div className="agt-row agt-head" aria-hidden="true"><span /><span>Agent</span><span>Doing now</span><span>Runs</span><span>Status</span></div>
        {progress?.error && <p className="cmp-problem" role="status">{progress.error}</p>}
        <ul>
          {team.map((agent) => {
            const label = agentLabel(agent.id, campaign.orchestrator);
            const { status, now } = agentNow(agent, context);
            return (
              <li key={agent.id} className="agt-row">
                <Link {...link(agent.id)} className="agt-row-open" aria-label={`Open ${label}’s activity`} />
                <CrewAvatar role={agentFaceRole(agent.id, campaign.orchestrator)} size={40} title={agent.name} />
                <span className="agt-who"><strong>{label}</strong>{agent.description && <span>{agent.description}</span>}</span>
                <span className="agt-now">{snapshot || progress?.error ? now : "…"}</span>
                <span className="agt-runs">{agentRuns(agent, campaign.orchestrator, campaign.approves)}</span>
                <Status status={status} />
              </li>
            );
          })}
          {missing.map((id) => (
            <li key={id} className="agt-row" data-missing="">
              <CrewAvatar role={agentFaceRole(id, campaign.orchestrator)} size={40} title={id} />
              <span className="agt-who"><strong>{agentLabel(id, campaign.orchestrator)}</strong><span>No profile is saved for this agent yet.</span></span>
              <span className="agt-now">—</span><span className="agt-runs">—</span><span />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function lowerFirst(text: string) {
  return text ? text[0].toLowerCase() + text.slice(1) : "";
}

function Status({ status, pill }: { status: AgentStatus; pill?: boolean }) {
  return <span className={pill ? "agt-pill" : "agt-status"} data-status={status}><i aria-hidden="true" />{statusLabels[status]}</span>;
}

type Context = Parameters<typeof agentNow>[1];
type MakeLink = (agent?: string) => { href: string; scroll: boolean; prefetch: boolean };

function AgentPage({ agent, team, campaign, context, link, onRefresh }: {
  agent: TeamAgent; team: TeamAgent[]; campaign: AgentsCampaign; context: Context; link: MakeLink; onRefresh: () => void;
}) {
  const [trace, setTrace] = useState<ActivityRow>();
  const label = agentLabel(agent.id, campaign.orchestrator);
  const role = agentFaceRole(agent.id, campaign.orchestrator);
  const { status, now } = agentNow(agent, context);
  const tools = agentTools(agent.toolsets);
  const feed = useCampaignFeed<CampaignActivityIndex>(
    `/api/campaigns/${encodeURIComponent(campaign.id)}/activity?${new URLSearchParams({ agent: agent.id, offset: "0" })}`, 0);
  const days = feed?.data ? activityDays(feed.data.entries, { [agent.id]: label }) : [];
  // A session still open is work in progress even when the board shows no running task.
  const live = days.flatMap(({ rows }) => rows).find(({ live: open }) => open);
  const current = live && campaign.running && status === "idle" ? { status: "working" as const, now: live.what } : { status, now };
  const editable = campaign.editable.includes(agent.id) && agent.revision;

  if (trace) return <Trace row={trace} campaignId={campaign.id} onBack={() => setTrace(undefined)} />;
  return (
    <div className="agt-page">
      <div className="agt-nav">
        <Link {...link()} className="cmp-q"><ArrowLeft size={15} strokeWidth={2.4} aria-hidden="true" />All agents</Link>
        <span className="agt-crumb">Agents <span aria-hidden="true">/</span> <strong>{label}</strong></span>
        <span className="agt-switch" role="group" aria-label="Switch agent">
          {team.map(({ id }) => (
            <Link key={id} {...link(id)} className="agt-switch-item" aria-current={id === agent.id ? "true" : undefined}>
              <CrewFigure role={agentFaceRole(id, campaign.orchestrator)} height={24} />{agentLabel(id, campaign.orchestrator)}
            </Link>
          ))}
        </span>
      </div>
      <article className="agt-card agt-hero" aria-labelledby="agt-h">
        <span className="agt-fig" data-clay={crew[crewFace(role)].tone}><CrewFigure role={role} height={112} /></span>
        <div className="agt-hero-copy">
          <h2 id="agt-h" className="agt-h">{label}<Status status={current.status} pill /></h2>
          {agent.description && <p className="agt-d">{agent.description}</p>}
          <div className="agt-chips">
            <span className="agt-chip"><LoaderCircle size={14} aria-hidden="true" />Now: {context.snapshot || live ? current.now : "…"}</span>
            <span className="agt-chip"><Clock3 size={14} aria-hidden="true" />Runs: {agentRuns(agent, campaign.orchestrator, campaign.approves)}</span>
            {tools.length > 0 && <span className="agt-chip"><Wrench size={14} aria-hidden="true" />Uses: {tools.join(", ")}</span>}
          </div>
          <Link className="cmp-link agt-profile" href={`/workspace/agents/${encodeURIComponent(agent.id)}`}>
            Open {agent.name}’s profile
          </Link>
        </div>
      </article>
      {editable && agent.jobs.some(({ id }) => id) && (
        <section className="agt-card agt-schedules" aria-labelledby="agt-schedules-h">
          <h2 id="agt-schedules-h" className="cmp-h2" style={{ fontSize: 16 }}>Schedule</h2>
          {agent.jobs.map((job) => job.id && (
            <div key={job.id} className="agt-schedule">
              <strong>{job.name || "Scheduled job"}</strong>
              <CampaignJobEditor campaignId={campaign.id} agentId={agent.id} agentName={label}
                job={{ ...job, id: job.id }} revision={agent.revision!} note={campaign.scheduleNote} onRefresh={onRefresh} />
            </div>
          ))}
        </section>
      )}
      <section className="agt-card agt-activity" aria-labelledby="agt-activity-h">
        <div className="agt-activity-head">
          <h2 id="agt-activity-h" className="cmp-h2" style={{ fontSize: 16 }}>Activity</h2>
          <span>Everything {label} did, newest first</span>
        </div>
        {!feed && <p className="cmp-note" role="status">Loading activity…</p>}
        {feed?.error && <p className="cmp-problem" role="status">{feed.error}</p>}
        {feed?.data && !days.length && <p className="cmp-note">{label}’s work shows up here once it starts.</p>}
        {days.map((day) => (
          <div key={day.label}>
            <div className="agt-day">{day.label}</div>
            <ol className="agt-log">
              {day.rows.map((row) => {
                const opens = row.entry.kind === "session";
                return (
                  <li key={`${row.entry.kind}:${row.entry.ref}`} className="agt-entry" data-opens={opens || undefined}>
                    {opens && <button type="button" className="agt-entry-open" onClick={() => setTrace(row)} aria-label={`Open the trace, ${row.time}`} />}
                    <span className="agt-t" data-now={row.live || undefined}>{row.time}</span>
                    <span className="agt-dot" data-now={row.live || undefined} aria-hidden="true" />
                    <div className="agt-entry-body">
                      {row.stuck && <span className="cmp-wchip" data-bad="">Stuck</span>}
                      <span className="agt-w">{row.what}</span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </section>
    </div>
  );
}
