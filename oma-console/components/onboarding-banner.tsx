/** Shows where onboarding stands on the dashboard: research, a plan to review, or the second stage setting up campaigns. */

"use client";

import { ArrowRight, Check, LoaderCircle, Sparkles, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { OnboardingProgress } from "@/lib/server/onboarding-progress";
import "./onboarding-banner.css";

const pollMs = 5_000;

export function OnboardingBanner() {
  const router = useRouter();
  const [progress, setProgress] = useState<OnboardingProgress>();
  const [dismissed, setDismissed] = useState(false);
  // Completion is news only to someone who watched the campaigns being set up.
  const sawLaunch = useRef(false);
  const [launchSeen, setLaunchSeen] = useState(false);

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
            // Refresh the list when the campaigns finish installing, even if paused.
            if ((next.phase === "live" || next.phase === "saved") && sawLaunch.current) {
              sawLaunch.current = false;
              router.refresh();
            }
            phase = next.phase;
            setProgress(next);
          }
        } catch {
          // The next poll tries again; the banner keeps its last state.
        }
      }
      if (!disposed && phase !== "live" && phase !== "saved") timer = setTimeout(poll, pollMs);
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

  if (!progress || dismissed || ((progress.phase === "live" || progress.phase === "saved") && !launchSeen)) return null;
  const { phase, launch, steps } = progress;

  if (phase === "saved") {
    return (
      <Banner tone="done" icon={<Check size={18} aria-hidden="true" />} title="Your plan is saved"
        text="Your campaigns were set up paused. Open a campaign and choose Resume campaign when you’re ready."
        onDismiss={() => setDismissed(true)} />
    );
  }
  if (phase === "live") {
    return (
      <Banner tone="done" icon={<Check size={18} aria-hidden="true" />} title="Your campaigns are running"
        text="Every new post waits for you in Approvals before it goes out."
        action={{ href: "/approvals", label: "Open Approvals" }} onDismiss={() => setDismissed(true)} />
    );
  }
  if (phase === "review") {
    return (
      <Banner tone="ready" icon={<Sparkles size={18} aria-hidden="true" />} title="Your plan is ready to review"
        text="Look through your brand, playbook, and campaigns, then choose whether to start or keep them paused."
        action={{ href: "/onboarding/review", label: "Review and confirm" }} />
    );
  }
  if (phase === "launching") {
    const installing = progress.startCampaigns
      ? "Installing and starting your campaigns. This can take up to 10 minutes."
      : "Installing your campaigns without starting them. This can take up to 10 minutes.";
    const text = launch.problem || launch.current[0]
      || (launch.installing ? installing : "Lining up the next step…");
    return (
      <Banner tone={launch.problem ? "warning" : "busy"} title="Setting up your campaigns" text={text}
        icon={launch.problem ? <TriangleAlert size={18} aria-hidden="true" /> : <LoaderCircle className="flow-spin" size={18} aria-hidden="true" />}
        meter={{ done: launch.done, total: launch.total }}
        action={launch.problem ? { href: "/tasks", label: "Open Tasks" } : undefined} />
    );
  }
  const done = steps.filter(({ state }) => state === "done").length;
  return (
    <Banner tone="busy" icon={<LoaderCircle className="flow-spin" size={18} aria-hidden="true" />} title="Researching your brand"
      text={phase === "starting" ? `Reading ${progress.site} and planning the research.` : `${done} of 5 research steps done. Your playbook and campaigns come next.`}
      meter={phase === "researching" ? { done, total: 5 } : undefined}
      action={{ href: "/onboarding/progress", label: "View progress" }} />
  );
}

function Banner({ tone, icon, title, text, meter, action, onDismiss }: {
  tone: "busy" | "ready" | "warning" | "done";
  icon: ReactNode;
  title: string;
  text: string;
  meter?: { done: number; total: number };
  action?: { href: string; label: string };
  onDismiss?: () => void;
}) {
  return (
    <section className="onboarding-banner" data-tone={tone} aria-live="polite" aria-label="Onboarding">
      <span className="onboarding-banner-icon">{icon}</span>
      <div className="onboarding-banner-copy">
        <h2>{title}</h2>
        <p>{text}</p>
        {meter && meter.total > 0 && (
          <span className="onboarding-banner-meter" role="progressbar" aria-label={title} aria-valuemin={0}
            aria-valuemax={meter.total} aria-valuenow={meter.done} aria-valuetext={`${meter.done} of ${meter.total} steps done`}>
            <span style={{ "--fill": meter.done / meter.total } as CSSProperties} />
          </span>
        )}
      </div>
      {meter && meter.total > 0 && <span className="onboarding-banner-count">{meter.done} of {meter.total}</span>}
      {action && <Link className="onboarding-banner-action" href={action.href}>{action.label}<ArrowRight size={16} aria-hidden="true" /></Link>}
      {onDismiss && <button type="button" className="onboarding-banner-dismiss" onClick={onDismiss} aria-label="Dismiss">
        <X size={16} aria-hidden="true" /></button>}
    </section>
  );
}
