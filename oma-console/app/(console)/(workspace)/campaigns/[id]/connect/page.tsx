/**
 * The step before a campaign first starts: connect every tool the campaign needs, or remove the ones it shouldn't use.
 * Once they're all connected, or once the campaign has started (running or paused), it goes on to the campaign, which
 * connects tools from its Setup tab.
 */

import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { changeCampaignRunAction, saveCampaignIntegrationConnectionAction, updateCampaignToolAction } from "@/app/actions/workspace";
import { CampaignConnect } from "@/components/campaign-connect";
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
  if (campaign.installationState === "installed") redirect(`/campaigns/${id}`);
  let tools: CampaignToolConnections | undefined;
  try {
    tools = await refreshCampaignToolConnections(id);
  } catch {
    // The page checks again in the browser, and offers a retry if the agent can't answer.
  }
  if (tools && !unconnectedTools(tools).length) redirect(`/campaigns/${id}`);

  return (
    <CampaignConnect key={id} initial={tools}
      campaign={{
        id, name: campaign.name, revision: campaign.configuration?.revision,
        // A started campaign went on to its page above.
        installed: false, running: false,
      }}
      save={saveCampaignIntegrationConnectionAction} remove={updateCampaignToolAction} startRun={changeCampaignRunAction} />
  );
}
