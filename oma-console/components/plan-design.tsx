"use client";

/**
 * The campaign's full plan as an OpenUI page. The plan reads at once in a plain layout drawn from its own structure;
 * the default agent then arranges it (phases, notes, pairings) and that saved design takes its place. A design that
 * fails, or a model that isn't reachable, leaves the plain layout, so the plan is never hidden behind an error.
 */

import { Renderer } from "@openuidev/react-lang";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useMemo, type ContextType } from "react";

import { Cushion } from "@/components/design-system";
import { useDocumentDesign } from "@/components/designed-document";
import { planStep } from "@/lib/campaign-plan";
import { PlanContent, planLibrary } from "@/lib/plan-library";
import { fallbackPlanProgram } from "@/lib/plan-layout";
import type { DocumentLayoutState } from "@/lib/server/document-layout";

export function PlanDesign({ campaignId, goals, plans, agentIds, orchestrator, state }: {
  campaignId: string;
  goals: string[];
  plans: string[];
  agentIds: string[];
  orchestrator?: string;
  /** The saved design for this plan, read on the server; absent where the console can't read layouts. */
  state?: DocumentLayoutState;
}) {
  const content = useMemo(() => ({ goals, items: plans.map((plan) => planStep(plan, agentIds, orchestrator)) }), [goals, plans, agentIds, orchestrator]);
  const plain = useMemo(() => fallbackPlanProgram({ goals, plans }, agentIds, orchestrator), [goals, plans, agentIds, orchestrator]);
  return state
    ? <Designed key={state.contentHash} campaignId={campaignId} state={state} plain={plain} content={content} />
    : <Page source={plain} content={content} />;
}

function Page({ source, content, onFailure }: { source: string; content: ContextType<typeof PlanContent>; onFailure?: () => void }) {
  return (
    <PlanContent value={content}>
      <Renderer response={source} library={planLibrary} isStreaming={false} publishObservability={false}
        onError={(errors) => { if (onFailure && errors.some(({ severity }) => severity !== "warning")) onFailure(); }} />
    </PlanContent>
  );
}

function Designed({ campaignId, state, plain, content }: {
  campaignId: string; state: DocumentLayoutState; plain: string; content: ContextType<typeof PlanContent>;
}) {
  const { layout, request, error, renderFailed, start } = useDocumentDesign({
    target: { kind: "plan", id: campaignId }, contentHash: state.contentHash, layout: state.layout, generating: state.generating,
  });
  const designed = layout && !error ? layout.source : null;
  return (
    <div className="pp" data-designed={designed ? "" : undefined}>
      <div className="pp-bar">
        {request ? (
          <span className="pp-status" role="status"><LoaderCircle size={14} aria-hidden="true" />
            {layout ? "Rearranging the plan…" : "Arranging the plan…"}</span>
        ) : error ? (
          <span className="pp-status" role="status">Couldn’t arrange the plan, so it shows as written.</span>
        ) : <span />}
        {!request && (
          <Cushion size="xs" type="button" onClick={() => start(error ? "retry" : layout ? "regenerate" : "reuse")}>
            <RefreshCw size={14} aria-hidden="true" />{error ? "Try again" : layout ? "Rearrange" : "Arrange"}
          </Cushion>
        )}
      </div>
      <Page source={designed ?? plain} content={content} onFailure={designed ? renderFailed : undefined} />
    </div>
  );
}
