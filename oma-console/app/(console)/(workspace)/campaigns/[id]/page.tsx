import { Suspense } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { campaignTone } from "@/app/onboarding/campaign-look";
import { CampaignDetail } from "@/components/campaign-detail";
import { CampaignOverviewPanel } from "@/components/campaign-overview";
import { campaignAgentIds, CampaignAgents, CampaignOverview } from "@/components/workspace-records";
import { agentDisplayName } from "@/lib/agent-name";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { waitingForYou } from "@/lib/campaign-overview";
import { unconnectedTools } from "@/lib/campaign-tools-view";
import { listCampaignPublications, type CampaignPublication } from "@/lib/server/agent-publications";
import { toolsLaterCampaigns, toolsLaterCookie } from "@/lib/tools-later";
import {
  loadAgentWorkspace, readCampaignKanbanStatus, refreshCampaignToolConnections, workspaceId, WorkspaceRequestError,
} from "@/lib/server/agent-workspace";
import "@/components/campaign-pages.css";
import "@/components/workspace-document.css";
import "./campaign.css";

type Props = {
  params: Promise<{ id: string }>;
};

export default function Page(props: Props) {
  return <Suspense fallback={<Loading label="Loading campaign…" />}><Detail {...props} /></Suspense>;
}

async function Detail({ params }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  await requireUser();
  // While a tool isn't connected, the connect step stands in front of the campaign page, until the user chooses to
  // continue without it. Refreshing saves Composio for a toolkit that already works, such as one that needs no
  // sign-in, so it runs before the campaign is read and the page gets the revision that includes that choice.
  const tools = await refreshCampaignToolConnections(id).catch(() => undefined);
  const later = toolsLaterCampaigns((await cookies()).get(toolsLaterCookie)?.value).includes(id);
  if (tools && !later && unconnectedTools(tools).length) redirect(`/campaigns/${id}/connect`);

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

  const [kanban, published] = await Promise.all([readCampaignKanbanStatus(saved), readPublications(saved.id)]);
  const agents = campaignAgentIds(records, saved);
  const agentNames = Object.fromEntries(agents.map((id) => [id, agentDisplayName(records.agents.find((agent) => agent.id === id) ?? { id, name: id })]));
  const agentToolsets = [...new Set(records.agents
    .filter((agent) => agent.campaignId === saved.id)
    .flatMap((agent) => agent.toolsets))].sort();

  return (
    <CampaignDetail
      key={saved.id}
      campaign={saved}
      kanban={kanban}
      overview={<CampaignOverview workspace={records} campaign={saved} />}
      agents={<CampaignAgents workspace={records} campaign={saved} ids={agents} />}
      dashboard={<CampaignOverviewPanel campaignId={saved.id} publications={published.items} publicationsError={published.error}
        missingTools={tools ? unconnectedTools(tools).map(({ id: tool, name }) => ({ id: tool, name })) : []}
        agents={agentNames} update={updateCampaignPublicationAction} />}
      agentNames={agentNames}
      agentToolsets={agentToolsets}
      tone={campaignTone(records.campaigns.indexOf(saved))}
      waiting={waitingForYou(published.items).length}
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
