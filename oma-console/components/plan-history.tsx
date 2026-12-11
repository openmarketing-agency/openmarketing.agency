/** What the team lead learned running the campaign, and each time it revised the goals or plan from that. */

"use client";

import { createContext, useContext } from "react";
import { RotateCcw } from "lucide-react";

import { MarkdownContent, MarkdownInline } from "@/components/workspace-document";
import type { SavedCampaign } from "@/lib/server/agent-workspace";

export type PlanChange = NonNullable<SavedCampaign["planChanges"]>[number];

/** Opens the plan editor holding what a change replaced; absent where the plan can't be edited. */
export const PlanRestore = createContext<((change: PlanChange) => void) | undefined>(undefined);

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function PlanHistory({ learnings, changes = [] }: { learnings?: string; changes?: PlanChange[] }) {
  const restore = useContext(PlanRestore);
  return <>
    {learnings && (
      <section className="pln-card" aria-labelledby="pln-learned">
        <div className="pln-head">
          <h2 id="pln-learned">What the team lead learned</h2>
          <span>Findings from running the campaign. The team lead adapts the goals and plan from them.</span>
        </div>
        <MarkdownContent text={learnings} className="pln-learned" />
      </section>
    )}
    {changes.length > 0 && (
      <section className="pln-card" aria-labelledby="pln-changes">
        <div className="pln-head">
          <h2 id="pln-changes">Changes by the team lead</h2>
          <span>When it revised the goals or plan, and why.{restore ? " Restore opens the editor with what a change replaced." : ""}</span>
        </div>
        <ol className="pln-changes">
          {changes.map((change, index) => (
            <li key={change.at + index}>
              <time dateTime={change.at} suppressHydrationWarning>{day.format(new Date(change.at))}</time>
              <p><MarkdownInline text={change.reason} /></p>
              {restore && (
                <button type="button" className="ds-quiet" onClick={() => restore(change)}>
                  <RotateCcw size={14} strokeWidth={2.4} aria-hidden="true" />Restore
                </button>
              )}
            </li>
          ))}
        </ol>
      </section>
    )}
  </>;
}
