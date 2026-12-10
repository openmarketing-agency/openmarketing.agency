/** The Plan tab: the campaign's plan as the team lead wrote it, laid out as a goal, numbered steps and tools. */

"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Clock3, FileText } from "lucide-react";

import { CrewAvatar, objects } from "@/components/design-system";
import { PlanFlowView } from "@/components/plan-flow";
import { ToolLogo } from "@/components/tool-logo";
import { MarkdownInline } from "@/components/workspace-document";
import { flowAgents, planStep, stepCount } from "@/lib/campaign-plan";
import { parsePlanFlow } from "@/lib/plan-flow";
import type { SavedCampaign } from "@/lib/server/agent-workspace";

export function CampaignPlan({ campaign, agentIds, original }: {
  campaign: Pick<SavedCampaign, "id" | "description" | "goals" | "plans" | "orchestrator" | "requiredIntegrations" | "flow">;
  /** The campaign's agents, which the steps name by role. */
  agentIds: string[];
  /** The goals and steps exactly as written, shown beside the plan. */
  original: ReactNode;
}) {
  const [showOriginal, setShowOriginal] = useState(false);
  const steps = campaign.plans.map((text) => planStep(text, agentIds, campaign.orchestrator));
  const tools = campaign.requiredIntegrations ?? [];
  // The team lead's short flow, when it saved one that reads; otherwise the plan's steps as written.
  const read = campaign.flow === undefined ? null : parsePlanFlow(campaign.flow);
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
        {campaign.goals.length > 0 && !flow && (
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
        {flow ? (
          <section className="pln-card" aria-labelledby="pln-steps">
            <div className="pln-head"><h2 id="pln-steps">How it runs</h2><span>Open a step to see who does it and that part of the plan.</span></div>
            <PlanFlowView flow={flow} plans={campaign.plans} agents={flowAgents(agentIds, campaign.orchestrator)}
              tools={Object.fromEntries(tools.map((tool) => [tool.id, { name: tool.name, slug: tool.slug }]))} />
          </section>
        ) : steps.length > 0 && (
          <section className="pln-card" aria-labelledby="pln-steps">
            <div className="pln-head"><h2 id="pln-steps">How it runs</h2><span>{stepCount(steps.length)}, in the order the team works</span></div>
            <ol className="pln-steps">
              {steps.map((item, index) => (
                <li key={index} className="pln-step">
                  <span className="pln-num" aria-hidden="true">{index + 1}</span>
                  <div>
                    {item.title && <h3><MarkdownInline text={item.title} /></h3>}
                    <p data-untitled={item.title ? undefined : ""}><MarkdownInline text={item.body} /></p>
                    {(item.times.length > 0 || item.who.length > 0) && (
                      <div className="pln-tags">
                        {item.times.map((time) => (
                          <span key={time} className="pln-tag" data-kind="time"><Clock3 size={13} strokeWidth={2.4} aria-hidden="true" />{time}</span>
                        ))}
                        {item.who.map(({ id, label, face }) => (
                          <span key={id} className="pln-tag" data-kind="who"><CrewAvatar role={face} size={22} title={label} />{label}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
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
        {!campaign.description && !campaign.goals.length && !steps.length && (
          <p className="pln-empty">No plan saved yet. Use Edit plan to add goals and steps.</p>
        )}
      </div>
      {showOriginal && <aside className="pln-src" aria-label="The plan as written">{original}</aside>}
    </div>
  );
}
