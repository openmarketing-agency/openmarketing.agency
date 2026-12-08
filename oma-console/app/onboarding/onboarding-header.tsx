/** The bar above every onboarding screen: the wordmark, where you are in the three steps, and a way out. */

import Image from "next/image";
import Link from "next/link";

import { logoutAction } from "@/app/actions/auth";
import { StepPills } from "@/components/design-system";

/** `planHref` unlocks the third step from the research screen once the plan is ready. The plan links back to the research. */
export function OnboardingHeader({ current, planHref }: { current: 1 | 2 | 3; planHref?: string }) {
  return (
    <header className="flow-bar">
      <Link href="/dashboard" className="flow-bar-brand" aria-label="OMA home">
        <Image src="/oma-wordmark.svg" width={88} height={26} alt="" loading="eager" unoptimized />
      </Link>
      <StepPills label="Onboarding steps" current={current} steps={[
        { label: "Your link" },
        { label: "Research", locked: "Starts when you add your link", href: current === 3 ? "/onboarding/progress" : undefined },
        { label: "Your plan", locked: "Ready when the research is done", href: planHref },
      ]} />
      <form action={logoutAction} className="flow-bar-out">
        <button type="submit" className="flow-bar-link">Sign out</button>
      </form>
    </header>
  );
}
