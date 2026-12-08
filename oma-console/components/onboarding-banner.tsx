/** Shows where onboarding stands on the dashboard: research, a plan to review, or the second stage setting up campaigns. */

"use client";

import { ArrowRight, Check, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Cushion, objects, type ClayTone, type ObjectName } from "@/components/design-system";
import type { StepState } from "@/lib/onboarding-progress";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

const pollMs = 5_000;

type Step = { key: string; label: string; state: StepState };
type Look = { tone: ClayTone; art: ObjectName; eyebrow: string };

const looks = {
  research: { tone: "sky", art: "search", eyebrow: "Researching" },
  review: { tone: "lemon", art: "playbook", eyebrow: "Plan ready" },
  launching: { tone: "lilac", art: "campaigns", eyebrow: "Setting up" },
  problem: { tone: "peach", art: "beacon", eyebrow: "Needs attention" },
  saved: { tone: "mint", art: "lighthouse", eyebrow: "Ready" },
} satisfies Record<string, Look>;

const stateText: Record<StepState, string> = { done: "done", running: "in progress", blocked: "needs attention", waiting: "waiting" };

export function OnboardingBanner({ campaignNames = {}, onProgress }: {
  /** Campaign names by ID, so a briefing step says which campaign it prepares. */
  campaignNames?: Record<string, string>;
  /** Called with each update, so the campaign list can mark the campaigns still being prepared. */
  onProgress?: (progress: OnboardingProgress) => void;
}) {
  const router = useRouter();
  const [progress, setProgress] = useState<OnboardingProgress>();
  const [dismissed, setDismissed] = useState(false);
  // Completion is news only to someone who watched the campaigns being set up.
  const sawLaunch = useRef(false);
  const [launchSeen, setLaunchSeen] = useState(false);
  const report = useRef(onProgress);
  useEffect(() => { report.current = onProgress; }, [onProgress]);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (disposed) return;
      let phase: OnboardingProgress["phase"] | undefined;
      if (!document.hidden) {
        try {
          const response = await fetch("/api/onboarding", { cache: "no-store" });
          if (response.ok && !disposed) {
            const next = await response.json() as OnboardingProgress;
            if (next.phase === "launching") {
              sawLaunch.current = true;
              setLaunchSeen(true);
            }
            // Refresh the list when the paused campaigns finish installing.
            if (next.phase === "saved" && sawLaunch.current) {
              sawLaunch.current = false;
              router.refresh();
            }
            phase = next.phase;
            setProgress(next);
            report.current?.(next);
          }
        } catch {
          // The next poll tries again; the banner keeps its last state.
        }
      }
      if (!disposed && phase !== "saved") timer = setTimeout(poll, pollMs);
    }
    void poll();
    const resume = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [router]);

  if (!progress || dismissed || (progress.phase === "saved" && !launchSeen)) return null;
  return <OnboardingStatus progress={progress} campaignNames={campaignNames} onDismiss={() => setDismissed(true)} />;
}

/** The banner for one onboarding update, apart from the polling so it renders on its own. */
export function OnboardingStatus({ progress, campaignNames = {}, onDismiss }: {
  progress: OnboardingProgress; campaignNames?: Record<string, string>; onDismiss?: () => void;
}) {
  const { phase, launch, steps } = progress;

  if (phase === "saved") {
    return <Banner look={looks.saved} title="Your campaigns are ready"
      text="Each one is set up and paused. Open a campaign to connect its tools and start it." onDismiss={onDismiss} />;
  }
  if (phase === "review") {
    return <Banner look={looks.review} title="Your plan is ready"
      text="Review the plan and confirm to set up your campaigns. They stay as drafts until you confirm."
      action={{ href: "/onboarding/progress", label: "Review and confirm" }} />;
  }
  if (phase === "launching") {
    const list: Step[] = [
      ...launch.steps.map(({ key, label, state, campaignId }) => ({ key, label: (campaignId && campaignNames[campaignId]) || label, state })),
      { key: "install", label: "Install campaigns",
        state: launch.installing ? "running" : launch.problem && launch.done === launch.total ? "blocked" : "waiting" },
    ];
    // Name the campaign being briefed, rather than its number.
    const briefing = launch.steps.find(({ state, campaignId }) => state === "running" && campaignId && campaignNames[campaignId]);
    const text = launch.problem || (briefing && `Briefing the agents for ${campaignNames[briefing.campaignId!]}`) || launch.current[0]
      || (launch.installing ? "Installing your campaigns without starting them. This can take up to 10 minutes." : "Lining up the next step…");
    return <Banner look={launch.problem ? looks.problem : looks.launching} title="Setting up your campaigns" text={text}
      count={{ done: list.filter(({ state }) => state === "done").length, total: list.length }} steps={list}
      action={launch.problem ? { href: "/tasks", label: "Open Tasks" } : undefined} />;
  }
  const researching = phase === "researching";
  return <Banner look={looks.research} title="Researching your brand"
    text={researching ? "Your playbook and campaigns come next." : `Reading ${progress.site} and planning the research.`}
    count={researching ? { done: steps.filter(({ state }) => state === "done").length, total: steps.length } : undefined}
    steps={researching ? steps.map(({ id, label, state }) => ({ key: id, label, state })) : undefined}
    action={{ href: "/onboarding/progress", label: "View progress" }} />;
}

function Banner({ look, title, text, count, steps, action, onDismiss }: {
  look: Look;
  title: string;
  text: string;
  count?: { done: number; total: number };
  steps?: Step[];
  action?: { href: string; label: string };
  onDismiss?: () => void;
}) {
  return (
    <section className="onb" data-clay={look.tone} aria-live="polite" aria-label="Onboarding">
      <span className="onb-art" aria-hidden="true">
        {/* A decorative clay object from public/; next/image would add nothing here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="ds-bob" src={objects[look.art].src ?? undefined} alt="" />
      </span>
      <div className="onb-copy">
        <span className="onb-eyebrow">{look.eyebrow}{count && count.total > 0 && ` · ${count.done} of ${count.total} done`}</span>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      {action && (
        <Cushion asChild tone="navy" className="onb-action">
          <Link href={action.href}>{action.label}<ArrowRight size={16} strokeWidth={2.4} aria-hidden="true" /></Link>
        </Cushion>
      )}
      {onDismiss && <button type="button" className="onb-dismiss" onClick={onDismiss} aria-label="Dismiss"><X size={16} aria-hidden="true" /></button>}
      {steps && steps.length > 0 && (
        <ol className="onb-steps" aria-label="Steps">
          {steps.map(({ key, label, state }) => (
            <li key={key} className="onb-step" data-state={state}>
              <span className="onb-step-mark" aria-hidden="true">
                {state === "done" ? <Check size={11} strokeWidth={3.2} />
                  : state === "running" ? <span className="ds-ring" style={{ "--ring-size": "12px" } as CSSProperties} />
                    : state === "blocked" ? <TriangleAlert size={12} strokeWidth={2.6} /> : null}
              </span>
              <span className="onb-step-label">{label}</span>
              <span className="sr-only">, {stateText[state]}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
