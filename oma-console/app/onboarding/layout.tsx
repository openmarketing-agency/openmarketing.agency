/** Holds the onboarding screens. Each screen draws its own header, so it can show where it sits in the three steps. */

import type { ReactNode } from "react";

import "./flow.css";

export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return <div className="flow-entry">{children}</div>;
}
