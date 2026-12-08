/** The step before a campaign page: connect every tool the campaign needs. Once they're all connected it goes on to the campaign. */

import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { changeCampaignRunAction, saveCampaignIntegrationConnectionAction } from "@/app/actions/workspace";
import { CampaignConnect } from "@/components/campaign-connect";
import { campaignLifecycleLabel } from "@/components/workspace-records";
import { Loading } from "@/components/ui";
import { unconnectedTools } from "@/lib/campaign-tools-view";
import { requireUser } from "@/lib/dal";
import {
  loadAgentWorkspace, refreshCampaignToolConnections, workspaceId, type CampaignToolConnections,
} from "@/lib/server/agent-workspace";
import "./connect.css";

type Props = { params: Promise<{ id: string }> };

export default function Page(props: Props) {
  return <Suspense fallback={<Loading label="Checking the campaign’s tools…" />}><Connect {...props} /></Suspense>;
}

async function Connect({ params }: Props) {
  const { id } = await params;
  if (!workspaceId.safeParse(id).success) notFound();
  await requireUser();
  const { records, error } = await loadAgentWorkspace();
  const campaign = records?.campaigns.find((item) => item.id === id);
  if (!campaign) {
    if (!error) notFound();
    return (
      <div className="cnx-page">
        <header className="cnx-top"><Link href="/dashboard">Back to campaigns</Link></header>
        <main className="cnx-main"><p className="cnx-problem" role="alert">{error}</p></main>
      </div>
    );
  }
  let tools: CampaignToolConnections | undefined;
  try {
    tools = await refreshCampaignToolConnections(id);
  } catch {
    // The page checks again in the browser, and offers a retry if the agent can't answer.
  }
  if (tools && !unconnectedTools(tools).length) redirect(`/campaigns/${id}`);

  const status = campaignLifecycleLabel(campaign);
  return (
    <CampaignConnect key={id} initial={tools}
      campaign={{
        id, name: campaign.name, revision: campaign.configuration?.revision,
        installed: campaign.installationState === "installed", running: status === "Running",
      }}
      save={saveCampaignIntegrationConnectionAction} startRun={changeCampaignRunAction} />
  );
}
