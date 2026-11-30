/** Collects the shared provider, model and API key before the account opens its agent workspace. */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { logoutAction } from "@/app/actions/auth";
import { Brand } from "@/components/brand";
import { StandaloneModelSettings } from "@/components/standalone-model-settings";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/dal";
import { needsAgentSetup } from "@/lib/server/agent-setup";
import { loadAgentWorkspace } from "@/lib/server/agent-workspace";
import { isProjectSetupComplete, readProjectSetup } from "@/lib/server/project-setup";

import "./agent-setup.css";

export const metadata: Metadata = { title: "Set up your agents" };

async function AgentSetup() {
  const user = await requireUser();
  if (!needsAgentSetup(user.id)) {
    redirect(isProjectSetupComplete(readProjectSetup(user.id)) ? "/dashboard" : "/onboarding");
  }
  const { records, error } = await loadAgentWorkspace();
  if (!records?.standaloneModels) {
    return (
      <div className="agent-setup-message">
        <p className="form-error" role="alert">{error ?? "Both agents must be available. Check that oma-agent is running and reload this page."}</p>
      </div>
    );
  }
  return <StandaloneModelSettings setup models={records.standaloneModels} />;
}

export default function AgentSetupPage() {
  return (
    <div className="workspace-entry">
      <header className="workspace-entry-bar">
        <Brand href="/dashboard" />
        <form action={logoutAction}><Button type="submit" variant="ghost">Sign out</Button></form>
      </header>
      <main id="main-content" tabIndex={-1} className="agent-setup-layout">
        <header className="agent-setup-heading">
          <h1>Set up your agents</h1>
          <p>Choose a shared model before setting up your project. Composio and the Camofox research browser are optional and can be configured here or later in Settings.</p>
        </header>
        <div className="agent-setup-panel">
          <Suspense fallback={<p className="agent-setup-message" role="status">Loading agent settings…</p>}>
            <AgentSetup />
          </Suspense>
        </div>
      </main>
    </div>
  );
}
