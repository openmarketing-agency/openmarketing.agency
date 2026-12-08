/** Hosts the signed-in workspace’s shared settings for its two built-in agents. */

import type { Metadata } from "next";
import { Suspense } from "react";

import { SettingsNavigation } from "@/components/settings-navigation";
import { StandaloneModelSettings } from "@/components/standalone-model-settings";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { loadAgentWorkspace } from "@/lib/server/agent-workspace";

import "./settings.css";

export const metadata: Metadata = { title: "Settings" };

async function AgentSettings() {
  await requireUser();
  const { records, error } = await loadAgentWorkspace();
  if (!records?.standaloneModels) {
    return <p className="ds-warn" role={error ? "alert" : "status"}>
      {error ?? "Start the full Open Marketing Agency stack to configure the default and maintenance agents."}
    </p>;
  }
  return <StandaloneModelSettings models={records.standaloneModels} />;
}

export default function SettingsPage() {
  return (
    <div className="ds-page" data-width="narrow">
      <SettingsNavigation current="agents" />
      <Suspense fallback={<Loading label="Loading agent settings…" />}>
        <AgentSettings />
      </Suspense>
    </div>
  );
}
