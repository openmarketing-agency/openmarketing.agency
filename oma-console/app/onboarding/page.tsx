/** First setup screen: one link, website or GitHub, starts onboarding. Returning users go to their current step. */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { onboardingHome } from "@/lib/server/onboarding-progress";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import { ProjectForm } from "./project-form";

export const metadata: Metadata = { title: "Get started" };

async function Start() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const project = readProjectSetup(user.id);
  if (project?.setup.status === "skipped") redirect("/dashboard");
  if (isProjectSetupComplete(project)) redirect(await onboardingHome(user.id));
  const saved = project?.setup.status === "done" ? project.setup.websiteUrl ?? project.setup.githubUrl ?? "" : "";
  return <ProjectForm initialLink={saved} needsRetry={Boolean(project?.delivery)} />;
}

export default function OnboardingPage() {
  return (
    <main id="main-content" tabIndex={-1} className="flow-start">
      <div className="flow-start-copy flow-rise">
        <p className="flow-eyebrow">Step 1 of 2</p>
        <h1>Let’s get to know your brand</h1>
        <p>Share your website or GitHub link. oma-agent researches your brand, your market, and your recent posts, then drafts a playbook and campaigns for you to review.</p>
      </div>
      <Suspense fallback={<div className="flow-start-form flow-skeleton" aria-busy="true" />}>
        <Start />
      </Suspense>
    </main>
  );
}
