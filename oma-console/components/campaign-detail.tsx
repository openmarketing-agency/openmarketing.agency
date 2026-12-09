/** Shows a saved campaign: its Overview first, then its plan, results, agents and setup. */

"use client";

import { useActionState, useEffect, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Bot, ChartNoAxesColumn, LayoutGrid, Map as MapIcon, Pause, Play, Settings } from "lucide-react";

import { changeCampaignRunAction, syncCampaignAgentsAction } from "@/app/actions/workspace";
import { campaignWord } from "@/app/onboarding/campaign-look";
import { CampaignAgentSync, CampaignPlanEditor } from "@/components/campaign-editors";
import { CampaignProgress } from "@/components/campaign-progress";
import { CampaignModeSettings } from "@/components/campaign-mode-settings";
import { CampaignSettings } from "@/components/campaign-settings";
import { CampaignTools } from "@/components/campaign-tools";
import { ToolsChip } from "@/components/campaign-tool-sync";
import { HarborWord, Cushion, type HarborTone } from "@/components/design-system";
import { WorkspaceAnalytics } from "@/components/workspace-analytics";
import { campaignLifecycleLabel } from "@/components/workspace-records";
import { CampaignToolsContext, useCampaignToolsState } from "@/lib/use-campaign-tools-state";
import { parseTaskGroup } from "@/lib/campaign-task-groups";
import type { CampaignKanbanStatus, CampaignToolConnections, SavedCampaign } from "@/lib/server/agent-workspace";

// The URL names stay as they were, so links the agent builds (?view=overview for the plan) keep working.
const views = ["progress", "overview", "analytics", "agents", "tools", "settings", "activity", "tasks"] as const;
type View = typeof views[number];

const tabs: { label: string; view: View; also?: View[]; icon: typeof LayoutGrid }[] = [
  { label: "Overview", view: "progress", also: ["activity", "tasks"], icon: LayoutGrid },
  { label: "Plan", view: "overview", icon: MapIcon },
  { label: "Results", view: "analytics", icon: ChartNoAxesColumn },
  { label: "Agents", view: "agents", icon: Bot },
  { label: "Setup", view: "tools", also: ["settings"], icon: Settings },
];

export function CampaignDetail({
  campaign,
  kanban,
  overview,
  dashboard,
  agents,
  agentNames,
  tone,
  waiting,
  tools,
}: {
  campaign: SavedCampaign;
  kanban: CampaignKanbanStatus;
  /** The plan, shown on the Plan tab. */
  overview: ReactNode;
  /** The Overview tab: what's waiting for the reviewer and the agents' activity. */
  dashboard: ReactNode;
  agents: ReactNode;
  agentNames: Record<string, string>;
  /** The campaign's colour, the same as its card on the dashboard. */
  tone: HarborTone;
  /** How many drafts wait for approval, shown on the Overview tab. */
  waiting: number;
  /** The page's check of the campaign's tools, which the campaign's shared tools state starts from. */
  tools?: CampaignToolConnections;
}) {
  const query = useSearchParams();
  const router = useRouter();
  const { id: campaignId, lifecycleState } = campaign;

  useEffect(() => {
    if (lifecycleState !== "pausing") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function checkPause() {
      if (!controller.signal.aborted) {
        try {
          if (!document.hidden) {
            const response = await fetch(`/api/campaigns/${campaignId}/lifecycle`, {
              signal: controller.signal, cache: "no-store",
            });
            if (response.ok) {
              const { state } = await response.json();
              if (!controller.signal.aborted && (state === "paused" || state === "resumed")) router.refresh();
            }
          }
        } catch {
          // The workspace may be temporarily unreachable while the VM restarts.
        } finally {
          if (!controller.signal.aborted) timer = setTimeout(() => void checkPause(), 4000);
        }
      }
    }
    void checkPause();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [campaignId, lifecycleState, router]);

  const requestedView = query.get("view");
  const view: View = requestedView === "deploy" || requestedView === "mcp" ? "settings"
    : views.find((id) => id === requestedView)
      ?? (requestedView === "team" || query.has("agent") ? "tools" : "progress");
  // `?view=tasks&status=done` opens the task list on one group, such as from the Overview's tally.
  const taskFilter = view === "tasks" ? parseTaskGroup(query.get("status")) : undefined;
  const path = "/campaigns/" + campaign.id;
  const [runResult, runAction, runPending] = useActionState(changeCampaignRunAction.bind(null, campaign.id), {});
  const installed = campaign.installationState === "installed";
  const deploymentState = campaignLifecycleLabel(campaign);
  const running = deploymentState === "Running";
  const pausing = deploymentState === "Pausing…";
  const { configuration, name, description } = campaign;
  // The server checks the selected sources at start; a legacy MCP record may no longer be active.
  const blocked = Boolean(campaign.integrationConfigInvalid);
  // One check of the campaign's tools for every tab, which also syncs saved tool changes while the campaign is open.
  const toolsState = useCampaignToolsState({ campaign, initial: tools, busy: runPending || pausing || blocked, sync: syncCampaignAgentsAction });
  // Starting or resuming needs every tool connected; the server checks too, this says so before the click.
  const toolsMissing = !running && toolsState.missing.length > 0;
  const runBlocked = blocked || toolsMissing;
  const runLabel = running ? "Pause" : installed ? "Resume" : "Start";

  function viewLink(nextView: View) {
    const params = new URLSearchParams(query.toString());
    params.set("view", nextView);
    params.delete("agent");
    return { href: path + "?" + params.toString(), prefetch: false, scroll: false };
  }

  return (
    <CampaignToolsContext.Provider value={toolsState}>
    {/* As drawn: the breadcrumb in a bar across the page, ruled off above the campaign. */}
    <header className="cmp-topbar">
      <nav className="cmp-crumb" aria-label="Breadcrumb">
        <Link href="/dashboard">Campaigns</Link> <span aria-hidden="true">/</span> <strong className="cmp-crumb-name">{name}</strong>
        {/* Shown while the Overview's chat takes the page. */}
        <span className="cmp-crumb-ask"> <span aria-hidden="true">/</span> <strong>Ask the agents</strong></span>
      </nav>
    </header>
    <div className="cmp-page campaign-detail">
      <div className="cmp-top">
        <div className="cmp-head">
          <span className="cmp-word" data-tint={tone}><span className="ds-wake"><HarborWord word={campaignWord(name, description)} tone={tone} /></span></span>
          <h1>{name}</h1>
          <span className="cmp-status" data-state={deploymentState}>
            {running && <i className="ds-live" aria-hidden="true" />}{deploymentState}
          </span>
          <ToolsChip tools={toolsState} href={viewLink("tools").href} />
          {configuration && (!running && runBlocked && !pausing && view !== "tools" ? (
            <Cushion asChild tone="navy" className="cmp-run"><Link {...viewLink("tools")}>
              {blocked ? "Set up required tools" : `Connect tools to ${installed ? "resume" : "start"}`}
            </Link></Cushion>
          ) : (
            <form action={runAction} className="cmp-run-form">
              <input type="hidden" name="revision" value={configuration.revision} />
              <input type="hidden" name="state" value={running ? "paused" : "resumed"} />
              <Cushion type="submit" tone={running || pausing ? "white" : "navy"} className="cmp-run"
                disabled={runPending || pausing || (!running && runBlocked)}>
                {running ? <Pause size={15} strokeWidth={2.6} aria-hidden="true" /> : <Play size={15} strokeWidth={2.6} aria-hidden="true" />}
                {runPending ? (running ? "Pausing…" : "Starting…") : pausing ? "Pausing…" : runLabel}
              </Cushion>
            </form>
          ))}
        </div>
        {runResult.error && !runPending && <p className="cmp-problem" role="alert">{runResult.error}</p>}
        <nav className="cmp-tabs" aria-label="Campaign sections">
          {tabs.map(({ label, view: id, also, icon: Icon }) => {
            const current = view === id || Boolean(also?.includes(view));
            return (
              <Link key={id} {...viewLink(id)} className="cmp-tab" aria-current={current ? "page" : undefined}>
                <Icon size={17} strokeWidth={2.2} aria-hidden="true" />{label}
                {id === "progress" && waiting > 0 && <span className="cmp-badge" aria-label={`${waiting} need you`}>{waiting}</span>}
              </Link>
            );
          })}
        </nav>
      </div>

      {view === "progress" && dashboard}
      {(view === "activity" || view === "tasks") && <>
        <Link className="cmp-link" {...viewLink("progress")}>Back to Overview</Link>
        {/* Keyed by the group, so a link to another group opens on it. */}
        <CampaignProgress key={taskFilter ?? "all"} campaign={campaign.id} agents={agentNames} kanban={kanban} group={taskFilter} />
      </>}
      {view === "overview" && <>
        {configuration
          ? <CampaignPlanEditor campaign={campaign} revision={configuration.revision}>
            {overview}
          </CampaignPlanEditor>
          : overview}
      </>}
      {view === "analytics" && <WorkspaceAnalytics key={campaign.id} id={campaign.id} />}
      {view === "agents" && <>
        {agents}
        {configuration && !query.get("agent") && <CampaignAgentSync campaignId={campaign.id} revision={configuration.revision} />}
      </>}
      {(view === "tools" || view === "settings") && (
        <div className="set-page">
          <CampaignTools key={campaign.id} campaign={campaign} disabled={pausing || runPending || blocked} />
          {configuration ? <>
            <CampaignSettings key={configuration.mode ?? "approve"} campaignId={campaign.id} configuration={configuration}
              firstStart={!installed} canStart={!runBlocked && !runPending} running={running} />
            <CampaignModeSettings campaignId={campaign.id} configuration={configuration} installed={installed} running={running} />
          </> : <p className="cmp-problem">Campaign settings are unavailable. Check the agent workspace and reload.</p>}
        </div>
      )}
    </div>
    </CampaignToolsContext.Provider>
  );
}
