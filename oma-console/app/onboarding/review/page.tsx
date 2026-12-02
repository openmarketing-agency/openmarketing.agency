/** Third setup screen: the brand, playbook, and campaign drafts to review before the second stage starts. */

import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense, type CSSProperties, type ReactNode } from "react";

import { DesignedDocument } from "@/components/designed-document";
import { requireUser } from "@/lib/dal";
import type { DocumentTarget } from "@/lib/document-target";
import { agentRole, phaseHome } from "@/lib/onboarding-progress";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { loadBrandDocument, WorkspaceRequestError, type SavedCampaign } from "@/lib/server/agent-workspace";
import { readDocumentLayout } from "@/lib/server/document-layout";
import { readOnboarding } from "@/lib/server/onboarding-progress";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import { ReviewView, type ReviewSection } from "./review-view";
import "@/components/workspace-document.css";
import "@openuidev/react-ui/components.css";
import "@/components/designed-document.css";
import "@/components/document-reader.css";

export const metadata: Metadata = { title: "Review your plan" };

function Document({ userId, markdown, target, name, empty }: {
  userId: string; markdown?: string; target: DocumentTarget; name: string; empty: string;
}) {
  if (!markdown?.trim()) return <p className="flow-empty">{empty}</p>;
  return <DesignedDocument target={target} markdown={markdown} name={name} empty={empty} {...readDocumentLayout(userId, markdown)} />;
}

function CampaignDrafts({ campaigns }: { campaigns: SavedCampaign[] }) {
  if (!campaigns.length) return <p className="flow-empty">The playbook didn’t draft any campaigns.</p>;
  return (
    <ol className="flow-campaigns">
      {campaigns.map((campaign, index) => {
        const lead = campaign.agentIds.filter((id) => id === campaign.orchestrator);
        const team = [...lead, ...campaign.agentIds.filter((id) => id !== campaign.orchestrator)];
        return (
          <li key={campaign.id} className="flow-campaign" style={{ "--index": index } as CSSProperties}>
            <span className="flow-campaign-number" aria-hidden="true">{index + 1}</span>
            <div>
              <h3>{campaign.name}</h3>
              <p>{campaign.description}</p>
              <ul className="flow-agents" aria-label={`${campaign.name} agents`}>
                {team.map((id) => <li key={id} data-lead={id === campaign.orchestrator || undefined}>{agentRole(id)}</li>)}
              </ul>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

async function Review() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const project = readProjectSetup(user.id);
  if (!isProjectSetupComplete(project) || project?.setup.status !== "done") redirect("/onboarding");
  let onboarding;
  try {
    onboarding = await readOnboarding(user.id);
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
    return <Unavailable message={error.message} />;
  }
  const { progress, records, campaignIds } = onboarding;
  if (progress.phase !== "review") redirect(phaseHome[progress.phase]);

  const brand = records.brands[0];
  const playbook = records.playbooks.find(({ brandId }) => brandId === brand?.id) ?? records.playbooks[0];
  const marketReport = brand?.documents?.find(({ title }) => title === "Market report");
  const market = brand && marketReport ? (await loadBrandDocument(brand.id, marketReport.id)).document : undefined;
  const campaignsById = new Map(records.campaigns.map((campaign) => [campaign.id, campaign]));
  const drafts = campaignIds.flatMap((id) => campaignsById.get(id) ?? []);
  const brandName = brand?.name ?? progress.site;

  const sections: ReviewSection[] = [
    {
      id: "brand", label: "Brand", title: brandName,
      summary: `What oma-agent learned from ${progress.site}: what you sell, who it’s for, how you sound, and the market you compete in.`,
      parts: [
        { id: "profile", label: "Brand profile", content: brand
          ? <Document userId={user.id} markdown={brand.knowledge} target={{ kind: "brand", id: brand.id }}
            name={brand.name} empty="The brand profile is empty." />
          : <p className="flow-empty">The brand profile isn’t saved yet.</p> },
        { id: "market", label: "Market", content: brand && marketReport
          ? <Document userId={user.id} markdown={market?.content} target={{ kind: "research", id: brand.id, documentId: marketReport.id }}
            name={brand.name} empty="The market report couldn’t be read." />
          : <p className="flow-empty">The market report isn’t saved yet.</p> },
      ],
    },
    {
      id: "playbook", label: "Playbook", title: playbook?.name ?? "Playbook",
      summary: "Your strategy: where to focus, what to say, and which campaigns to run first. It’s refreshed with your visuals after you confirm.",
      parts: [{ id: "strategy", label: "Strategy", content: playbook
        ? <Document userId={user.id} markdown={playbook.strategy} target={{ kind: "playbook", id: playbook.id }}
          name={playbook.name} empty="The playbook is empty." />
        : <p className="flow-empty">The playbook isn’t saved yet.</p> }],
    },
    {
      id: "campaigns", label: "Campaigns",
      title: drafts.length === 1 ? "1 campaign, ready to brief" : `${drafts.length} campaigns, ready to brief`,
      summary: "Each campaign has an orchestrator that plans the work, specialist agents that make it, and a publisher that posts only what you approve.",
      parts: [{ id: "drafts", label: "Drafts", content: <CampaignDrafts campaigns={drafts} /> }],
    },
  ];
  return <ReviewView sections={sections} />;
}

function Unavailable({ message }: { message: string }): ReactNode {
  return (
    <div className="flow-review-unavailable" role="alert">
      <p>{message}</p>
      <Link href="/onboarding/review">Try again</Link>
    </div>
  );
}

export default function ReviewPage() {
  return (
    <main id="main-content" tabIndex={-1} className="flow-review">
      <header className="flow-review-heading flow-rise">
        <p className="flow-eyebrow">Step 3 of 3</p>
        <h1>Review your plan</h1>
        <p>Here’s what oma-agent found and what it recommends. Review the plan, then choose whether to start your campaigns or keep them paused.</p>
      </header>
      <Suspense fallback={<div className="flow-skeleton flow-skeleton-tall" aria-busy="true" />}>
        <Review />
      </Suspense>
    </main>
  );
}
