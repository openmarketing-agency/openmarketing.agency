/** Lets the user move between the brand, playbook, and campaigns, then confirm to start the second stage. */

"use client";

import { BookOpen, Fingerprint, Megaphone, Pause, Rocket, type LucideIcon } from "lucide-react";
import { useActionState, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import { confirmPlan, type ConfirmState } from "@/app/actions/onboarding";

export type ReviewSection = {
  id: "brand" | "playbook" | "campaigns";
  label: string;
  title: string;
  summary: string;
  parts: { id: string; label: string; content: ReactNode }[];
};

const icons: Record<ReviewSection["id"], LucideIcon> = { brand: Fingerprint, playbook: BookOpen, campaigns: Megaphone };
const noError: ConfirmState = {};

export function ReviewView({ sections }: { sections: ReviewSection[] }) {
  const baseId = useId();
  const [active, setActive] = useState(0);
  const [parts, setParts] = useState<Record<string, number>>({});
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [state, confirm, confirming] = useActionState(confirmPlan, noError);

  function select(index: number) {
    const next = (index + sections.length) % sections.length;
    setActive(next);
    tabs.current[next]?.focus();
  }

  function onKey(event: KeyboardEvent) {
    const moves: Record<string, number> = { ArrowDown: active + 1, ArrowRight: active + 1, ArrowUp: active - 1, ArrowLeft: active - 1, Home: 0, End: sections.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    select(moves[event.key]);
  }

  return (
    <div className="flow-review-body flow-rise flow-rise-2">
      <div className="flow-rail" role="tablist" aria-label="Plan" aria-orientation="vertical" onKeyDown={onKey}
        style={{ "--active": active } as CSSProperties}>
        <span className="flow-rail-marker" aria-hidden="true" />
        {sections.map((section, index) => {
          const Icon = icons[section.id];
          return (
            <button key={section.id} type="button" role="tab" ref={(node) => { tabs.current[index] = node; }}
              id={`${baseId}-tab-${section.id}`} aria-controls={`${baseId}-panel-${section.id}`}
              aria-selected={index === active} tabIndex={index === active ? 0 : -1} onClick={() => setActive(index)}
              className="flow-rail-tab">
              <span className="flow-rail-icon"><Icon size={22} strokeWidth={1.75} aria-hidden="true" /></span>
              <span>{section.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flow-panels">
        {/* Every panel stays rendered so its documents design in the background while another one is open. */}
        {sections.map((section, index) => {
          const part = parts[section.id] ?? 0;
          return (
            <section key={section.id} role="tabpanel" id={`${baseId}-panel-${section.id}`}
              aria-labelledby={`${baseId}-tab-${section.id}`} hidden={index !== active} className="flow-panel">
              <header className="flow-panel-heading">
                <h2>{section.title}</h2>
                <p>{section.summary}</p>
              </header>
              {section.parts.length > 1 && (
                <div className="flow-parts" role="group" aria-label={`${section.label} documents`}>
                  {section.parts.map((item, itemIndex) => (
                    <button key={item.id} type="button" aria-pressed={itemIndex === part}
                      onClick={() => setParts((current) => ({ ...current, [section.id]: itemIndex }))}>{item.label}</button>
                  ))}
                </div>
              )}
              {section.parts.map((item, itemIndex) => (
                <div key={item.id} hidden={itemIndex !== part} className="flow-part">{item.content}</div>
              ))}
            </section>
          );
        })}

        <form className="flow-confirm" action={confirm} aria-busy={confirming}>
          <div className="flow-confirm-copy">
            <h2>Ready to confirm your plan?</h2>
            <p>oma-agent will finish setting up your campaigns. You can start them automatically or keep them paused and resume them from Campaigns when you’re ready.</p>
            {confirming ? <p role="status">Saving your plan…</p>
              : state.error && <p className="flow-confirm-error" role="alert">{state.error}</p>}
          </div>
          <div className="flow-confirm-choices">
            <button type="submit" name="startCampaigns" value="paused" className="flow-confirm-button flow-confirm-secondary" disabled={confirming}>
              <Pause size={18} aria-hidden="true" />Confirm and keep campaigns paused
            </button>
            <button type="submit" name="startCampaigns" value="start" className="flow-confirm-button" disabled={confirming}>
              <Rocket size={18} aria-hidden="true" />Confirm and start running campaigns
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
