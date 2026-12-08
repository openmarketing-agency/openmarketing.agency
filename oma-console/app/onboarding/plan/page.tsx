/** Third setup screen: the plan oma-agent drafted, to change or confirm. */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { requireUser } from "@/lib/dal";
import { phaseHome } from "@/lib/onboarding-progress";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { onboardingSite, readOnboardingProgress } from "@/lib/server/onboarding-progress";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import { PlanView } from "./plan-view";
import "./plan.css";

export const metadata: Metadata = { title: "Review your plan" };

async function Plan() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const project = readProjectSetup(user.id);
  if (!isProjectSetupComplete(project) || project?.setup.status !== "done") redirect("/onboarding");
  let progress;
  try {
    progress = await readOnboardingProgress(user.id);
  } catch (error) {
    // The research screen explains a lost connection and keeps checking.
    if (error instanceof WorkspaceRequestError) redirect("/onboarding/progress");
    throw error;
  }
  if (progress.phase !== "review") redirect(phaseHome[progress.phase]);
  return <PlanView initial={progress} site={onboardingSite(user.id)} />;
}

export default function PlanPage() {
  return (
    <Suspense fallback={<div className="flow-plan-hero ds-scene" data-scene="plan" aria-busy="true" />}>
      <Plan />
    </Suspense>
  );
}
