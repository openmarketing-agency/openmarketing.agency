import { Suspense } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { answerBlockedTask, operateTask } from "@/app/actions/tasks";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { campaignTone } from "@/app/onboarding/campaign-look";
import { CampaignDetail } from "@/components/campaign-detail";
import { CampaignOverviewPanel } from "@/components/campaign-overview";
import { CampaignAgentsPanel } from "@/components/campaign-agents";
import { CampaignPlan } from "@/components/campaign-plan";
import { roleLabel } from "@/components/design-system";
import { Conversation, type ConversationParams } from "@/app/(console)/@conversation/conversation";
import { campaignAgentIds, campaignLifecycleLabel, CampaignOverview } from "@/components/workspace-records";
import { agentDisplayName } from "@/lib/agent-name";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { agentRole } from "@/lib/onboarding-progress";
import { listingAsk, publicationIssues, waitingForYou } from "@/lib/campaign-overview";
import { needsConnectStep, unconnectedTools } from "@/lib/campaign-tools-view";
import { campaignPath } from "@/lib/console-links";
import { listCampaignPublications, type CampaignPublication } from "@/lib/server/agent-publications";
import { readDocumentLayout } from "@/lib/server/document-layout";
import { planLayoutMessage } from "@/lib/plan-layout";
import { readCampaignBlockers } from "@/lib/server/campaign-blockers";
import { toolsLaterCampaigns, toolsLaterCookie } from "@/lib/tools-later";
import {
  loadAgentWorkspace, readCampaignKanbanStatus, refreshCampaignToolConnections, workspaceId, WorkspaceRequestError,
} from "@/lib/server/agent-workspace";
import "@/components/campaign-pages.css";
import "@/components/publication-editor.css";
import "@/components/native-preview.css";
import "@/components/plan-flow.css";
import "@/components/plan-page.css";
import "@/components/workspace-document.css";
import "./campaign.css";

type Props = {
  params: Promise<{ id: string }>;
  /** The chat's own parameters, and `ask`: a draft to open the chat on. */
  searchParams: Promise<Awaited<ConversationParams> & { ask?: string | string[] }>;
};

export default function Page(props: Props) {
  return <Suspense fallback={<Loading label="Loading campaign…" />}><Detail {...props} /></Suspense>;
}

async function Detail({ params, searchParams }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  const { ask } = await searchParams;
  const user = await requireUser();
  // Refreshing saves Composio for a toolkit that already works, such as one that needs no sign-in, so it runs before
  // the campaign is read and the page gets the revision that includes that choice.
  const tools = await refreshCampaignToolConnections(id).catch(() => undefined);
  const later = toolsLaterCampaigns((await cookies()).get(toolsLaterCookie)?.value).includes(id);

  const { records, error } = await loadAgentWorkspace();
  const saved = records?.campaigns.find((item) => item.id === id);
  if (!saved || !records) {
    if (!error) notFound();
    return (
      <div className="agent-playbook-page campaign-page">
        <Link className="back-link" href="/dashboard"><ArrowLeft size={14} aria-hidden="true" /> Campaigns</Link>
        <header className="campaign-heading"><h1>Campaign unavailable</h1></header>
        <p className="form-error" role="alert">{error}</p>
      </div>
    );
  }

  // Before it first starts, the connect step stands in front of the campaign while a tool isn't connected, until the
  // person chooses to continue without it. A started campaign, running or paused, always opens.
  const started = saved.installationState === "installed";
  if (tools && needsConnectStep({ started, later, unconnected: unconnectedTools(tools).length })) redirect(`/campaigns/${id}/connect`);

  const [kanban, published, blockers] = await Promise.all([
    readCampaignKanbanStatus(saved), readPublications(saved.id), readCampaignBlockers(saved)]);
  const agents = campaignAgentIds(records, saved);
  const waiting = waitingForYou(published.items).length;
  // The Overview tab counts everything there that waits on the reviewer: the listings' details are one card in its deck.
  const attention = waiting + (listingAsk(published.items) ? 1 : 0) + blockers.items.length + blockers.more
    + publicationIssues(published.items).length;
  const running = campaignLifecycleLabel(saved) === "Running";
  const agentNames = Object.fromEntries(agents.map((id) => [id, agentDisplayName(records.agents.find((agent) => agent.id === id) ?? { id, name: id })]));

  return (
    <CampaignDetail
      key={saved.id}
      campaign={saved}
      kanban={kanban}
      overview={<CampaignPlan campaign={saved} agentIds={agents} original={<CampaignOverview workspace={records} campaign={saved} />}
        planLayout={saved.plans.length ? readPlanLayout(user.id, saved) : undefined} />}
      agents={<CampaignAgentsPanel waiting={waiting}
        agents={agents.flatMap((agent) => records.agents.find(({ id, campaignId }) => id === agent && campaignId === saved.id) ?? [])}
        missing={agents.filter((agent) => !records.agents.some(({ id, campaignId }) => id === agent && campaignId === saved.id))}
        campaign={{
          id: saved.id, orchestrator: saved.orchestrator, running,
          approves: saved.mode !== "yolo",
          // Schedules belong to the campaign's own agents; its analyst's are managed for it.
          editable: saved.agentIds.filter((agent) => agent !== `${saved.id}__analyst`),
          scheduleNote: saved.installationState !== "installed" ? "This schedule will be used when the campaign starts."
            : saved.mode === "control" ? "Scheduled work is on hold in Control mode."
              : saved.lifecycleState === "paused" ? "Scheduled work stays paused until the campaign resumes." : undefined,
        }} />}
      dashboard={<CampaignOverviewPanel campaignId={saved.id} publications={published.items} publicationsError={published.error}
        running={running} approves={saved.mode !== "yolo"}
        missingTools={tools ? unconnectedTools(tools).map(({ id: tool, name }) => ({ id: tool, name })) : []}
        connectHref={started ? campaignPath(saved.id, "tools") : `/campaigns/${saved.id}/connect`}
        agents={agentNames} update={updateCampaignPublicationAction} askDraft={typeof ask === "string" ? ask : undefined}
        blockers={blockers} taskCounts={kanban} tasks={{ answer: answerBlockedTask, operate: operateTask }}
        // The campaign's own chat sits in its Overview, as "Ask the agents"; the console shell leaves it out here.
        chat={<Conversation searchParams={searchParams} campaignParams={params} />}
        crew={[...agents.filter((agent) => agent === saved.orchestrator), ...agents.filter((agent) => agent !== saved.orchestrator)]
          .map((agent) => agent === saved.orchestrator ? "Team lead" : roleLabel(agentRole(agent)))} />}
      agentNames={agentNames}
      tone={campaignTone(records.campaigns.indexOf(saved))}
      waiting={attention}
      tools={tools}
    />
  );
}

/** The campaign's newest publications, for what's waiting on the reviewer. A failed read shows, without hiding the page. */
async function readPublications(id: string): Promise<{ items: CampaignPublication[]; error?: string }> {
  try {
    return { items: (await listCampaignPublications(id, undefined, 50)).publications };
  } catch (error) {
    const old = error instanceof WorkspaceRequestError && error.status === 404 && error.message === "Unknown workspace request.";
    return { items: [], error: old ? "Reviewing drafts here needs a newer oma-agent." : "Couldn’t load the drafts waiting for you. Refresh to try again." };
  }
}

/** The saved arrangement of the campaign's whole plan. Without the layout store the plan still shows, unarranged. */
function readPlanLayout(userId: string, campaign: Parameters<typeof planLayoutMessage>[0]) {
  try {
    const { contentHash, generating, layout } = readDocumentLayout(userId, planLayoutMessage(campaign), "plan");
    // The page needs the program only, never the prompts that made it.
    return { contentHash, generating, layout: layout && { source: layout.source, generatedAt: layout.generatedAt } };
  } catch {
    return undefined;
  }
}
