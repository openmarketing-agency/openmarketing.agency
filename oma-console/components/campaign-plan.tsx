/** The Plan tab: the campaign's plan as the team lead wrote it: its flow, the whole plan laid out, and its tools. */

"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";

import { objects } from "@/components/design-system";
import { PlanDesign } from "@/components/plan-design";
import { PlanFlowView } from "@/components/plan-flow";
import { PlanHistory } from "@/components/plan-history";
import { ToolLogo } from "@/components/tool-logo";
import { MarkdownInline } from "@/components/workspace-document";
import { flowAgents } from "@/lib/campaign-plan";
import { readSavedPlanFlow } from "@/lib/plan-flow";
import type { SavedCampaign } from "@/lib/server/agent-workspace";
import type { DocumentLayoutState } from "@/lib/server/document-layout";

export function CampaignPlan({ campaign, agentIds, original, planLayout }: {
  campaign: Pick<SavedCampaign, "id" | "description" | "goals" | "plans" | "orchestrator" | "requiredIntegrations" | "flow">
    & Partial<Pick<SavedCampaign, "learnings" | "planChanges">>;
  /** The campaign's agents, which the steps name by role. */
  agentIds: string[];
  /** The goals and steps exactly as written, shown beside the plan. */
  original: ReactNode;
  /** The saved OpenUI layout of the whole plan, read on the server. */
  planLayout?: DocumentLayoutState;
}) {
  const [showOriginal, setShowOriginal] = useState(false);
  const tools = campaign.requiredIntegrations ?? [];
  // The team lead's flow, when it saved one that reads, including one in the format before the overview.
  const read = campaign.flow === undefined ? null : readSavedPlanFlow(campaign.flow);
  const flow = read?.ok ? read.flow : null;
  return (
    <div className="pln" data-original={showOriginal || undefined}>
      <div className="pln-main">
        <div className="pln-bar">
          <span>Drawn from the plan the team lead wrote</span>
          <div className="pln-seg" role="group" aria-label="Show">
            <button type="button" aria-pressed={!showOriginal} onClick={() => setShowOriginal(false)}>Plan</button>
            <button type="button" aria-pressed={showOriginal} onClick={() => setShowOriginal(true)}>
              <FileText size={14} strokeWidth={2.2} aria-hidden="true" />Original
            </button>
          </div>
        </div>
        <section className="pln-intro" aria-labelledby="pln-title">
          <h2 id="pln-title">The plan</h2>
          {campaign.description && <p>{campaign.description}</p>}
        </section>
        {/* The plan in full shows the goals with the steps; without steps, they stand alone. */}
        {campaign.goals.length > 0 && !campaign.plans.length && (
          <div className="pln-callout" data-tone="sky">
            {/* eslint-disable-next-line @next/next/no-img-element -- a small picture from the design system */}
            <img src={objects.lighthouse.src ?? undefined} alt="" aria-hidden="true" />
            <div>
              <strong>{campaign.goals.length === 1 ? "Goal" : "Goals"}</strong>
              {campaign.goals.length === 1 ? <p><MarkdownInline text={campaign.goals[0]} /></p>
                : <ul>{campaign.goals.map((goal, index) => <li key={index}><MarkdownInline text={goal} /></li>)}</ul>}
            </div>
          </div>
        )}
        {flow && (
          <section className="pln-card" aria-labelledby="pln-steps">
            <div className="pln-head"><h2 id="pln-steps">What it does</h2><span>The campaign at a glance. Open a step to see that part of the plan.</span></div>
            <PlanFlowView flow={flow} plans={campaign.plans} agents={flowAgents(agentIds, campaign.orchestrator)}
              tools={Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }]))} />
          </section>
        )}
        {campaign.plans.length > 0 && (
          <section className="pln-card" aria-labelledby="pln-full">
            <div className="pln-head"><h2 id="pln-full">The plan in full</h2><span>Every step as the team lead wrote it, with who does it and when.</span></div>
            <PlanDesign campaignId={campaign.id} goals={campaign.goals} plans={campaign.plans} agentIds={agentIds}
              orchestrator={campaign.orchestrator} state={planLayout} />
          </section>
        )}
        {tools.length > 0 && (
          <section className="pln-card" aria-labelledby="pln-tools">
            <div className="pln-head">
              <h2 id="pln-tools">Tools</h2>
              <span>What the agents work with. Connect them in <Link href={`/campaigns/${campaign.id}?view=tools`}>Setup</Link>.</span>
            </div>
            <ul className="pln-tools">
              {tools.map((tool) => (
                <li key={tool.id} className="pln-tag" data-kind="who">
                  <span className="pln-tool-logo"><ToolLogo row={{ id: tool.id, name: tool.name, composio: tool.slug }} letterClass="pln-tool-letter" /></span>
                  {tool.name}
                </li>
              ))}
            </ul>
          </section>
        )}
        <PlanHistory learnings={campaign.learnings} changes={campaign.planChanges} />
        {!campaign.description && !campaign.goals.length && !campaign.plans.length && (
          <p className="pln-empty">No plan saved yet. Use Edit plan to add goals and steps.</p>
        )}
      </div>
      {showOriginal && <aside className="pln-src" aria-label="The plan as written">{original}</aside>}
    </div>
  );
}
