/** Displays linked brands, playbooks, and agent records from the mounted workspace. */

import Link from "next/link";
import { ArrowRight, BookOpen, Tag } from "lucide-react";

import type { AgentWorkspace, SavedCampaign } from "@/lib/server/agent-workspace";
import { describeSchedule } from "@/lib/job-schedule";
import { CampaignJobEditor } from "@/components/campaign-job-editor";
import { MarkdownInline } from "@/components/workspace-document";
import { agentDisplayName, agentInitials } from "@/lib/agent-name";

export function WorkspaceIndex({ workspace }: { workspace: AgentWorkspace }) {
  return (
    <div className="workspace-index">
      {(["brands", "playbooks"] as const).map((collection) => (
        <section key={collection} aria-labelledby={"workspace-" + collection}>
          <h2 id={"workspace-" + collection}>{collection === "brands" ? <><Tag size={16} aria-hidden="true" />Brands</> : <><BookOpen size={16} aria-hidden="true" />Playbooks</>}</h2>
          {workspace[collection].length ? (
            <ul className="workspace-link-list">
              {workspace[collection].map((item) => (
                <li key={item.id}>
                  <Link href={"/workspace/" + collection + "/" + item.id}>
                    {item.name}<ArrowRight size={15} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p>No {collection} saved yet.</p>}
        </section>
      ))}
      {workspace.skipped > 0 && (
        <p role="status">{workspace.skipped} workspace {workspace.skipped === 1 ? "record could" : "records could"} not be read.</p>
      )}
    </div>
  );
}

/** Includes both the campaign's declared agents and any additional agent records saved for it. */
export function campaignAgentIds(workspace: AgentWorkspace, campaign: SavedCampaign) {
  return [...new Set([
    ...campaign.agentIds,
    ...workspace.agents.filter((agent) => agent.campaignId === campaign.id).map((agent) => agent.id),
  ])];
}

export function campaignLifecycleLabel(campaign: SavedCampaign) {
  if (campaign.installationState === "installing") return "Setup incomplete";
  if (campaign.lifecycleState === "pausing") return "Pausing…";
  if (campaign.lifecycleState === "resumed" || (!campaign.lifecycleState && campaign.installationState === "installed")) return "Running";
  return campaign.installationState === "installed" ? "Paused" : "Draft";
}

export function CampaignOverview({ workspace, campaign }: { workspace: AgentWorkspace; campaign: SavedCampaign }) {
  const playbook = workspace.playbooks.find((item) => item.id === campaign.playbookId);
  const brand = workspace.brands.find((item) => item.id === playbook?.brandId);
  const { toolPlan, suggestedIntegrations = [], requiredIntegrations = [], integrationCategories = [] } = campaign;
  const hasPlan = campaign.goals.length > 0 || campaign.plans.length > 0 || Boolean(toolPlan) ||
    suggestedIntegrations.length > 0 || integrationCategories.length > 0;
  const hasDetails = Boolean(playbook?.brandId || campaign.playbookId || campaign.board || campaign.model);
  const agentNames = new Map(workspace.agents.map((agent) => [agent.id, agentDisplayName(agent)]));
  const connectorNames = new Map([...suggestedIntegrations, ...requiredIntegrations].map(({ id, name }) => [id, name]));
  const channels = Object.entries(toolPlan?.channels ?? {});
  const showToolLink = Boolean(suggestedIntegrations.length || requiredIntegrations.length ||
    toolPlan?.tasks.some(({ connectors }) => connectors.length > 0));
  return (
    <div className="campaign-overview">
      {hasPlan && (
        <div className="campaign-reading campaign-plan-reading">
          {campaign.goals.length > 0 && (
            <section aria-labelledby="campaign-goals-heading">
              <h2 id="campaign-goals-heading">Goals</h2>
              <ul className="campaign-goal-list">{campaign.goals.map((goal, index) => (
                <li key={index}><MarkdownInline text={goal} /></li>
              ))}</ul>
            </section>
          )}
          {campaign.plans.length > 0 && (
            <section aria-labelledby="campaign-steps-heading">
              <h2 id="campaign-steps-heading">Plan steps</h2>
              <ol className="campaign-step-list">{campaign.plans.map((plan, index) => (
                <li key={index}><span><MarkdownInline text={plan} /></span></li>
              ))}</ol>
            </section>
          )}
          {toolPlan && (
            <section aria-labelledby="campaign-tasks-heading">
              <h2 id="campaign-tasks-heading">Planned tasks</h2>
              <ol className="campaign-step-list" role="list">
                {toolPlan.tasks.map(({ task, agent, toolsets, connectors, work, verification, fallback }) => (
                  <li key={task}>
                    <div className="grid min-w-0 gap-1">
                      <h3 className="font-semibold">{task}</h3>
                      <p className="text-sm text-muted-foreground">
                        {agentNames.get(agent) ?? agent} · {toolsets.join(", ")}
                      </p>
                      {work && <p>{work}</p>}
                      {connectors.length > 0 && <p className="text-sm">
                        <strong>Integration options</strong> {connectors.map((id) => connectorNames.get(id) ?? id).join(", ")}
                      </p>}
                      {verification && <p className="text-sm"><strong>Verify</strong> {verification}</p>}
                      {fallback && <p className="text-sm"><strong>Fallback</strong> {fallback}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {channels.length > 0 && (
            <section aria-labelledby="campaign-channels-heading">
              <h2 id="campaign-channels-heading">Social channels</h2>
              <ul className="campaign-goal-list">
                {channels.map(([channel, { mode, reason, task }]) => (
                  <li key={channel}>
                    <strong>{connectorNames.get(channel) ?? channel} · {mode}</strong> {reason}
                    {task && <p className="text-sm text-muted-foreground">{task}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(suggestedIntegrations.length > 0 || integrationCategories.length > 0) && (
            <section aria-labelledby="campaign-suggested-tools-heading">
              <h2 id="campaign-suggested-tools-heading">Suggested integrations</h2>
              {suggestedIntegrations.length > 0 ? (
                <ul className="campaign-goal-list">
                  {suggestedIntegrations.map(({ id, name }) => <li key={id}>{name}</li>)}
                </ul>
              ) : <p>Ask campaign chat for tool suggestions for {integrationCategories.join(", ")}.</p>}
            </section>
          )}
          {showToolLink && <p className="mt-4">
            <Link href={`/campaigns/${campaign.id}?view=tools`}>Manage tool connections</Link>
          </p>}
        </div>
      )}
      {hasDetails && (
        <aside className="campaign-context" aria-labelledby="campaign-context-heading">
          <h2 id="campaign-context-heading">Campaign details</h2>
          <dl>
            {playbook?.brandId && <div><dt>Brand</dt><dd>{brand ? (
              <Link href={"/workspace/brands/" + brand.id}>{brand.name}<ArrowRight size={15} aria-hidden="true" /></Link>
            ) : playbook.brandId}</dd></div>}
            {campaign.playbookId && <div><dt>Playbook</dt><dd>{playbook ? (
              <Link href={"/workspace/playbooks/" + playbook.id}>{playbook.name}<ArrowRight size={15} aria-hidden="true" /></Link>
            ) : campaign.playbookId}</dd></div>}
            {campaign.board && <div><dt>Board</dt><dd>{campaign.board}</dd></div>}
            {campaign.model && <div><dt>Campaign model</dt><dd>{campaign.model}</dd></div>}
          </dl>
        </aside>
      )}
      {!hasPlan && !hasDetails && <p className="campaign-placeholder">No campaign details saved yet.</p>}
    </div>
  );
}

type CampaignAgent = AgentWorkspace["agents"][number];

function plural(count: number, word: string) {
  return count + " " + word + (count === 1 ? "" : "s");
}

function AgentChips({ items }: { items: string[] }) {
  return <ul className="campaign-agent-chips">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
}

function CampaignAgentCard({ id, agent, campaign }: { id: string; agent?: CampaignAgent; campaign: SavedCampaign }) {
  const name = agent ? agentDisplayName(agent) : agentDisplayName({ id, name: id });
  const skills = agent?.skills ?? [];
  const toolsets = agent?.toolsets ?? [];
  const coordinator = id === campaign.orchestrator;
  const canEditSchedules = campaign.agentIds.includes(id) && id !== `${campaign.id}__analyst`;
  const scheduleNote = campaign.installationState !== "installed" ? "This schedule will be used when the campaign starts."
    : campaign.mode === "control" ? "Scheduled work is on hold in Control mode."
    : campaign.lifecycleState === "paused" ? "Scheduled work stays paused until the campaign resumes."
    : undefined;
  return (
    <li className="campaign-agent-card" data-coordinator={coordinator || undefined} data-missing={agent ? undefined : true}>
      <div className="campaign-agent-head">
        <span className="campaign-agent-avatar" aria-hidden="true">{agentInitials(name)}</span>
        <div className="campaign-agent-title">
          <h3>{agent
            ? <Link href={"/workspace/agents/" + agent.id}>{name}<ArrowRight size={15} aria-hidden="true" /></Link>
            : name}</h3>
          <code>{id}</code>
        </div>
        {coordinator && <span className="campaign-coordinator">Coordinator</span>}
      </div>
      {agent?.description
        ? <div className="campaign-agent-description"><MarkdownInline text={agent.description} /></div>
        : !agent && <p className="campaign-agent-description">No profile is saved for this agent yet.</p>}
      {(agent?.model || skills.length > 0 || toolsets.length > 0) && (
        <dl className="campaign-agent-facts">
          {agent?.model && <div><dt>Model</dt><dd><code>{agent.model}</code></dd></div>}
          {skills.length > 0 && <div><dt>Skills</dt><dd><AgentChips items={skills} /></dd></div>}
          {toolsets.length > 0 && <div><dt>Tools</dt><dd><AgentChips items={toolsets} /></dd></div>}
        </dl>
      )}
      {!!agent?.jobs.length && (
        <div className="campaign-agent-jobs">
          <h4>Scheduled work</h4>
          <ul>
            {agent.jobs.map((job, index) => {
              const { id: jobId, name: jobName, schedule, timezone, repeat } = job;
              return <li key={jobId ?? index}>
                <div className="campaign-agent-job-summary">
                  <strong>{jobName || "Scheduled job"}</strong>
                  <span title={schedule || undefined}>{[schedule && describeSchedule(schedule), timezone, repeat && repeat + (repeat === 1 ? " run" : " runs")].filter(Boolean).join(" · ")}</span>
                </div>
                {canEditSchedules && jobId && agent.revision && <CampaignJobEditor campaignId={campaign.id} agentId={id} agentName={name}
                  job={{ ...job, id: jobId }} revision={agent.revision} note={scheduleNote} />}
              </li>;
            })}
          </ul>
        </div>
      )}
    </li>
  );
}

export function CampaignAgents({ workspace, campaign, ids }: {
  workspace: AgentWorkspace;
  campaign: SavedCampaign;
  ids: string[];
}) {
  const agentsById = new Map(workspace.agents.filter(({ campaignId }) => campaignId === campaign.id).map((agent) => [agent.id, agent]));
  // The coordinator leads the team, so it comes first; the rest keep their saved order.
  const ordered = [...ids.filter((id) => id === campaign.orchestrator), ...ids.filter((id) => id !== campaign.orchestrator)];
  const jobs = ids.reduce((total, id) => total + (agentsById.get(id)?.jobs.length ?? 0), 0);
  const legacySchedules = [...agentsById.values()].some((agent) => agent.jobs.length > 0 && !agent.revision);
  return (
    <section className="campaign-roster" aria-labelledby="campaign-agents-heading">
      <header className="campaign-roster-heading">
        <h2 id="campaign-agents-heading">Campaign agents</h2>
        {ids.length > 0 && <p>{plural(ids.length, "agent")} · {plural(jobs, "scheduled job")}</p>}
      </header>
      {legacySchedules && <p className="notice">Update the agent runtime to edit saved schedules here.</p>}
      {ids.length === 0 ? <p className="campaign-placeholder">No agents saved for this campaign yet.</p> : (
        <ul className="campaign-agent-grid">
          {ordered.map((id) => <CampaignAgentCard key={id} id={id} agent={agentsById.get(id)} campaign={campaign} />)}
        </ul>
      )}
    </section>
  );
}
