/** Second setup screen: the research as it happens, then the finished plan to confirm. */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { requireUser } from "@/lib/dal";
import { phaseHome } from "@/lib/onboarding-progress";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { onboardingSite, readOnboardingProgress, type OnboardingProgress } from "@/lib/server/onboarding-progress";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import { ProgressView } from "./progress-view";
import "@/components/workspace-document.css";
import "./research.css";

export const metadata: Metadata = { title: "Researching your brand" };

async function Progress() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const project = readProjectSetup(user.id);
  if (!isProjectSetupComplete(project) || project?.setup.status !== "done") redirect("/onboarding");
  let initial: OnboardingProgress | undefined;
  try {
    initial = await readOnboardingProgress(user.id);
  } catch (error) {
    if (!(error instanceof WorkspaceRequestError)) throw error;
  }
  if (initial && initial.phase !== "starting" && initial.phase !== "researching" && initial.phase !== "review") redirect(phaseHome[initial.phase]);
  return <ProgressView initial={initial} site={onboardingSite(user.id)} />;
}

export default function ProgressPage() {
  return (
    <Suspense fallback={<div className="flow-research-hero ds-scene" data-scene="research" aria-busy="true" />}>
      <Progress />
    </Suspense>
  );
}
