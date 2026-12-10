/**
 * First setup screen: one link, website or GitHub, or a few words about a business without one, starts onboarding.
 * Returning users go to their current step.
 */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { Scene } from "@/components/design-system";
import { requireUser } from "@/lib/dal";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { onboardingHome } from "@/lib/server/onboarding-progress";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import { OnboardingHeader } from "./onboarding-header";
import { ProjectForm } from "./project-form";
import "./link.css";

export const metadata: Metadata = { title: "Get started" };

async function Start() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const project = readProjectSetup(user.id);
  if (project?.setup.status === "skipped") redirect("/dashboard");
  if (isProjectSetupComplete(project)) redirect(await onboardingHome(user.id));
  const saved = project?.setup.status === "done"
    ? project.setup.websiteUrl ?? project.setup.githubUrl ?? project.setup.description ?? "" : "";
  const files = project?.setup.status === "done" ? project.setup.files ?? [] : [];
  return <ProjectForm initialLink={saved} initialFiles={files} needsRetry={Boolean(project?.delivery)} />;
}

export default function OnboardingPage() {
  return (
    <Scene scene="harbour" className="flow-link-scene">
      <OnboardingHeader current={1} />
      <main id="main-content" tabIndex={-1} className="flow-start">
        <div className="flow-start-copy ds-rise">
          <h1>One link.<br /><span>We’ll do the reading.</span></h1>
          <p>Point oma-agent at your website or GitHub repo, or, if you don’t have one yet, tell it what your business does.
            Attach a deck, menu or logo too if you like.
            In about fifteen minutes you’ll have a read on your brand, your market and your posts, and a plan waiting for
            your review.</p>
        </div>
        <Suspense fallback={<div className="flow-start-skeleton ds-skeleton" aria-busy="true" />}>
          <Start />
        </Suspense>
      </main>
    </Scene>
  );
}
