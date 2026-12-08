/** A frosted pill of numbered steps: done steps get a tick, the current one is raised, unreached ones show a lock. */

import { Check, Lock } from "lucide-react";
import Link from "next/link";

export type PillStep = {
  label: string;
  /** Opens the step: one that's done, or one ahead of the current step that's ready early. */
  href?: string;
  /** Says why an unreached step is locked. */
  locked?: string;
};

export function StepPills({ steps, current, label }: { steps: PillStep[]; current: number; label: string }) {
  return (
    <nav className="ds-steps" aria-label={label}>
      {steps.map(({ label: name, href, locked }, index) => {
        const number = index + 1;
        if (number === current) {
          return <span key={name} className="ds-step" data-state="current" aria-current="step">
            <span className="ds-step-badge">{number}</span><span className="ds-step-label">{name}</span>
          </span>;
        }
        if (number < current) {
          const content = <>
            <span className="ds-step-badge"><Check size={12} strokeWidth={3.2} aria-hidden="true" /></span>
            <span className="ds-step-label">{name}<span className="sr-only">, done</span></span>
          </>;
          return href
            ? <Link key={name} href={href} className="ds-step" data-state="done">{content}</Link>
            : <span key={name} className="ds-step" data-state="done">{content}</span>;
        }
        if (href) {
          return <Link key={name} href={href} className="ds-step" data-state="next">
            <span className="ds-step-badge">{number}</span><span className="ds-step-label">{name}</span>
          </Link>;
        }
        return <span key={name} className="ds-step" data-state="locked" aria-disabled="true" title={locked}>
          <span className="ds-step-badge"><Lock size={12} strokeWidth={2.4} aria-hidden="true" /></span>
          <span className="ds-step-label">{name}<span className="sr-only">, locked{locked ? `. ${locked}` : ""}</span></span>
        </span>;
      })}
    </nav>
  );
}
