/** Follows the first onboarding stage live: five animated steps, a fading activity feed, and what is happening now. */

"use client";

import {
  BookOpen, Check, Fingerprint, LoaderCircle, Megaphone, MessagesSquare, TrendingUp, TriangleAlert, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type CSSProperties } from "react";

import { retryProjectSetup } from "@/app/actions/project-setup";
import type { Finding } from "@/lib/onboarding-findings";
import type { FeedItem, ResearchStep, StepId } from "@/lib/onboarding-progress";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

const icons: Record<StepId, LucideIcon> = {
  brand: Fingerprint, market: TrendingUp, posts: MessagesSquare, playbook: BookOpen, campaigns: Megaphone,
};
const stateLabel = { waiting: "Waiting", running: "In progress", done: "Done", blocked: "Needs attention" } as const;
const pollMs = 3_000;
const handoffMs = 1_800;
const visibleFeed = 6;
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function elapsed(since: number | null, now: number | null) {
  if (since === null || now === null) return "";
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function ProgressView({ initial, site }: { initial?: OnboardingProgress; site: string }) {
  const router = useRouter();
  const [progress, setProgress] = useState(initial);
  const [offline, setOffline] = useState(!initial);
  // Clock times and timers use the browser's clock and time zone, so they appear after hydration.
  const [now, setNow] = useState<number | null>(null);
  const ready = progress?.phase === "review";
  const confirmed = progress?.phase === "launching" || progress?.phase === "live";

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (disposed) return;
      if (!document.hidden) {
        try {
          const response = await fetch("/api/onboarding", { cache: "no-store" });
          if (response.status === 401) return router.replace("/login");
          if (!disposed && response.ok) {
            setProgress(await response.json() as OnboardingProgress);
            setOffline(false);
          } else if (!disposed) setOffline(true);
        } catch {
          if (!disposed) setOffline(true);
        }
      }
      if (!disposed) timer = setTimeout(poll, pollMs);
    }
    timer = setTimeout(poll, pollMs);
    const resume = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [router]);

  useEffect(() => {
    const update = () => setNow(Date.now());
    const first = setTimeout(update, 0);
    const tick = setInterval(update, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(tick);
    };
  }, []);

  // Confirmed from another tab: the second stage is followed on the dashboard.
  useEffect(() => {
    if (confirmed) router.replace("/dashboard");
  }, [confirmed, router]);

  // Let the last step land before the plan opens.
  useEffect(() => {
    if (!ready) return;
    router.prefetch("/onboarding/review");
    const timer = setTimeout(() => router.push("/onboarding/review"), handoffMs);
    return () => clearTimeout(timer);
  }, [ready, router]);

  const steps = progress?.steps ?? [];
  const done = steps.filter(({ state }) => state === "done").length;
  const name = progress?.brandName ?? site;
  const heading = ready ? "Your plan is ready" : progress?.phase === "researching" ? `Getting to know ${name}` : "Getting started";

  return (
    <main id="main-content" tabIndex={-1} className="flow-progress" data-ready={ready || undefined}>
      <p className="flow-eyebrow flow-rise">Step 2 of 3</p>
      <h1 className="flow-rise flow-rise-1" key={heading}>{heading}</h1>
      <div className="flow-meter flow-rise flow-rise-2" role="progressbar" aria-label="Research progress"
        aria-valuemin={0} aria-valuemax={5} aria-valuenow={done} aria-valuetext={`${done} of 5 steps done`}>
        <span className="flow-meter-site">{site}</span>
        <span className="flow-meter-count">{ready ? "All 5 steps done" : `${done} of 5 steps done`}</span>
        <span className="flow-meter-track" aria-hidden="true">
          <span className="flow-meter-fill" style={{ "--fill": done / 5 } as CSSProperties} />
        </span>
      </div>

      <ol className="flow-steps flow-rise flow-rise-3" aria-label="Research steps">
        {(steps.length ? steps : placeholderSteps).map((step, index) => <Step key={step.id} step={step} index={index} />)}
      </ol>

      <Findings findings={progress?.findings ?? []} />

      <section className="flow-feed flow-rise flow-rise-4" aria-label="Activity">
        <Feed items={progress?.feed ?? []} showTimes={now !== null} />
        <div className="flow-now" aria-live="polite">
          {offline && <p className="flow-now-line is-warning"><TriangleAlert size={16} aria-hidden="true" />
            Can’t reach oma-agent right now. Checking again in a few seconds.</p>}
          {ready
            ? <p className="flow-now-line is-done"><Check size={16} aria-hidden="true" />Opening your playbook and campaigns…</p>
            : <Now progress={progress} now={now} />}
        </div>
      </section>

      <p className="flow-footnote flow-rise flow-rise-5">
        {ready ? "Next, review what oma-agent found and confirm the campaigns you want to run."
          : "This usually takes 10 to 15 minutes. You can close this tab. oma-agent keeps working, and this page picks up where it left off."}
      </p>
    </main>
  );
}

const placeholderSteps: ResearchStep[] = (["brand", "market", "posts", "playbook", "campaigns"] as const).map((id) => ({
  id, label: { brand: "Brand", market: "Market", posts: "Social posts", playbook: "Playbook", campaigns: "Campaigns" }[id],
  state: "waiting", now: "", startedAt: null, problem: "",
}));

function Step({ step, index }: { step: ResearchStep; index: number }) {
  const Icon = icons[step.id];
  return (
    <li className="flow-step" data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}
      style={{ "--index": index } as CSSProperties}>
      <span className="flow-step-icon">
        <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
        {step.state === "done" && <span className="flow-step-badge"><Check size={12} strokeWidth={3} aria-hidden="true" /></span>}
        {step.state === "blocked" && <span className="flow-step-badge is-warning"><TriangleAlert size={11} strokeWidth={2.5} aria-hidden="true" /></span>}
      </span>
      <span className="flow-step-label">{step.label}</span>
      <span className="sr-only">: {stateLabel[step.state]}</span>
    </li>
  );
}

/** What each finished step found, newest first, so the wait shows the research as it lands. */
function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) return null;
  return (
    <section className="flow-findings" aria-label="What oma-agent found so far">
      <h2 className="flow-findings-heading">What oma-agent found so far</h2>
      <ol className="flow-findings-list">
        {[...findings].reverse().map((finding) => {
          const Icon = icons[finding.step];
          return (
            <li key={finding.step} className="flow-finding" data-step={finding.step}>
              <span className="flow-finding-icon"><Icon size={18} strokeWidth={1.75} aria-hidden="true" /></span>
              <div className="flow-finding-body">
                <h3>{finding.title}</h3>
                {finding.summary && <p>{finding.summary}</p>}
                {finding.tags.length > 0 && (
                  <ul className="flow-finding-tags" aria-label={finding.step === "posts" ? "Platforms with posts" : "Channels"}>
                    {finding.tags.map((tag) => <li key={tag}>{tag}</li>)}
                  </ul>
                )}
                {finding.points.length > 0 && (
                  <ul className="flow-finding-points">
                    {finding.points.map((point) => <li key={point}>{point}</li>)}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Feed({ items, showTimes }: { items: FeedItem[]; showTimes: boolean }) {
  const recent = items.slice(-visibleFeed);
  if (!recent.length) return null;
  return (
    <ol className="flow-feed-list">
      {recent.map((item, index) => (
        <li key={item.id} className="flow-feed-item" data-tone={item.tone}
          style={{ "--age": recent.length - index } as CSSProperties}>
          <time dateTime={new Date(item.at).toISOString()}>{showTimes ? clock.format(item.at) : ""}</time>
          <span>{item.text}</span>
        </li>
      ))}
    </ol>
  );
}

function Now({ progress, now }: { progress?: OnboardingProgress; now: number | null }) {
  const [retry, retryAction, retrying] = useActionState(retryProjectSetup, {});
  if (!progress) return <p className="flow-now-line"><LoaderCircle className="flow-spin" size={16} aria-hidden="true" />Connecting to oma-agent…</p>;

  if (progress.phase === "starting") {
    if (progress.setupRun === "question") {
      return <p className="flow-now-line is-warning"><TriangleAlert size={16} aria-hidden="true" />
        oma-agent has a question before it starts. <Link href="/chat">Answer in Chat</Link></p>;
    }
    if (progress.setupRun === "stopped" || progress.setupRun === "finished") {
      return (
        <form className="flow-now-line is-warning" action={retryAction}>
          <TriangleAlert size={16} aria-hidden="true" />
          {retry.error ?? "Onboarding stopped before the research began."}
          <button type="submit" className="flow-inline-action" disabled={retrying}>{retrying ? "Starting again…" : "Try again"}</button>
        </form>
      );
    }
    return <p className="flow-now-line"><LoaderCircle className="flow-spin" size={16} aria-hidden="true" />
      Reading {progress.site} and planning the research…</p>;
  }

  const running = progress.steps.filter(({ state }) => state === "running");
  const blocked = progress.steps.filter(({ state }) => state === "blocked");
  return (
    <>
      {blocked.map((step) => (
        <p key={step.id} className="flow-now-line is-warning"><TriangleAlert size={16} aria-hidden="true" />
          <span><strong>{step.label}</strong> needs attention: {step.problem} <Link href="/tasks">Open Tasks</Link></span></p>
      ))}
      {running.map((step) => (
        <p key={step.id} className="flow-now-line"><LoaderCircle className="flow-spin" size={16} aria-hidden="true" />
          <span>{step.now}</span>
          {step.startedAt !== null && now !== null && <span className="flow-now-time">{elapsed(step.startedAt, now)}</span>}
        </p>
      ))}
      {!running.length && !blocked.length && <p className="flow-now-line">
        <LoaderCircle className="flow-spin" size={16} aria-hidden="true" />Lining up the next step…</p>}
    </>
  );
}
