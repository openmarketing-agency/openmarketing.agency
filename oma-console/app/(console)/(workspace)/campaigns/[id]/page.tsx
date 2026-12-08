import { Suspense } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { CampaignDetail } from "@/components/campaign-detail";
import { campaignAgentIds, CampaignAgents, CampaignOverview } from "@/components/workspace-records";
import { agentDisplayName } from "@/lib/agent-name";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { unconnectedTools } from "@/lib/campaign-tools-view";
import { toolsLaterCampaigns, toolsLaterCookie } from "@/lib/tools-later";
import { loadAgentWorkspace, readCampaignKanbanStatus, refreshCampaignToolConnections, workspaceId } from "@/lib/server/agent-workspace";
import "@/components/campaign-pages.css";
import "@/components/workspace-document.css";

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

  const kanban = await readCampaignKanbanStatus(saved);
  const agents = campaignAgentIds(records, saved);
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
      agentNames={Object.fromEntries(agents.map((id) => [id, agentDisplayName(records.agents.find((agent) => agent.id === id) ?? { id, name: id })]))}
      agentToolsets={agentToolsets}
    />
  );
}
