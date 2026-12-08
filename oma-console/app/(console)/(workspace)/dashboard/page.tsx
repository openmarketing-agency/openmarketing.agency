import type { Metadata } from "next";
import { Suspense } from "react";

import { changeCampaignRunAction } from "@/app/actions/workspace";
import { CampaignLibrary } from "@/components/campaign-library";
import { OnboardingBanner } from "@/components/onboarding-banner";
import { Loading } from "@/components/ui";
import { campaignAgentIds, campaignLifecycleLabel } from "@/components/workspace-records";
import { requireUser } from "@/lib/dal";
import { loadAgentWorkspace, readCampaignKanbanStatus } from "@/lib/server/agent-workspace";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";
import "@/components/campaign-pages.css";
import "@/components/workspace-document.css";
import "./campaigns.css";

export const metadata: Metadata = { title: "Campaigns" };

export default function DashboardPage() {
  return (
    <Suspense fallback={<Loading label="Loading campaigns…" />}>
      <Dashboard />
    </Suspense>
  );
}

async function Dashboard() {
  const user = await requireUser();
  const project = readProjectSetup(user.id);
  const { records, error } = await loadAgentWorkspace();
  const saved = records && await Promise.all(records.campaigns.map(async (campaign) => {
    const playbook = records.playbooks.find((item) => item.id === campaign.playbookId);
    const brand = records.brands.find((item) => item.id === playbook?.brandId);
    return {
      id: campaign.id, name: campaign.name, description: campaign.description,
      status: campaignLifecycleLabel(campaign),
      installed: campaign.installationState === "installed",
      revision: campaign.configuration?.revision,
      blocked: Boolean(campaign.integrationConfigInvalid),
      kanban: await readCampaignKanbanStatus(campaign),
      agentCount: campaignAgentIds(records, campaign).length, playbook: playbook && { id: playbook.id, name: playbook.name },
      brand: brand && { id: brand.id, name: brand.name },
    };
  }));
  return (
    <CampaignLibrary
      saved={saved}
      suggestion={records?.campaignSuggestion ?? undefined}
      setup={isProjectSetupComplete(project) ? undefined : { needsRetry: project?.setup.status === "done" }}
      onboarding={project?.setup.status === "done" && isProjectSetupComplete(project) ? <OnboardingBanner /> : undefined}
      error={error}
      changeRun={changeCampaignRunAction}
    />
  );
}
