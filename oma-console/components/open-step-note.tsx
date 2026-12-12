/**
 * An empty page's pointer back to the first session: what will show up on the page, then the step still open on Home.
 * Pages render it only while a step is open, inside their own empty state.
 */

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Cushion } from "@/components/design-system";
import type { OpenStep } from "@/lib/first-session";

export function OpenStepNote({ step, children }: { step: OpenStep; children: ReactNode }) {
  return (
    <span className="ds-next-step">
      <span>{children}</span>
      <Cushion asChild size="xs" tone="white">
        <Link href="/home">{`Next step: ${step.label}`}<ArrowRight size={15} strokeWidth={2.6} aria-hidden="true" /></Link>
      </Cushion>
    </span>
  );
}
