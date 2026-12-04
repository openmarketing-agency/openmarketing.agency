/**
 * Follows the first onboarding stage live. A sticky rail shows the steps, the time left, and what oma-agent is doing;
 * beside it, a dossier of the brand fills in as each step saves its research. Once the plan is drafted, the same page
 * is where the user reads it and confirms it.
 */

"use client";

import {
  BookOpen, Check, ChevronDown, FileText, Fingerprint, Globe, Heart, Image as ImageIcon, LoaderCircle, Megaphone,
  MessageCircle, MessagesSquare, Search, Sparkles, Star, TrendingUp, TriangleAlert, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState, type CSSProperties } from "react";

import { confirmPlan, type ConfirmState } from "@/app/actions/onboarding";
import { retryProjectSetup } from "@/app/actions/project-setup";
import { MarkdownContent } from "@/components/workspace-document";
import { remainingLabel, researchRemaining } from "@/lib/onboarding-eta";
import type { CampaignPreview, Finding, FindingStep, PostPreview } from "@/lib/onboarding-findings";
import { mergeActivity, type ActivityKind, type FeedItem, type ResearchActivity, type ResearchStep, type StepId } from "@/lib/onboarding-progress";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

const icons: Record<StepId, LucideIcon> = {
  brand: Fingerprint, market: TrendingUp, search: Search, posts: MessagesSquare, playbook: BookOpen, campaigns: Megaphone,
};
const activityIcons: Record<ActivityKind, LucideIcon> = { page: Globe, search: Search, file: FileText, image: ImageIcon, step: Sparkles };
const stateLabel = { waiting: "Waiting", running: "In progress", done: "Done", blocked: "Needs attention" } as const;
const pollMs = 3_000;
const visibleFeed = 5;
const shownPosts = 6;
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** The dossier's sections, in the order the research produces them. */
const sections: { step: FindingStep; title: string; promise: string }[] = [
  { step: "brand", title: "Your brand", promise: "What you sell, who it’s for, and where you show up" },
  { step: "market", title: "Your market", promise: "Market size, who buys and why, and what it means for you" },
  { step: "posts", title: "Your social posts", promise: "Your recent posts, what each one does, and which ones work" },
  { step: "playbook", title: "Your playbook and campaigns", promise: "Positioning, priorities, and the campaigns to run first" },
];
const reportLabel: Record<FindingStep, string> = {
  brand: "Read the full brand profile", market: "Read the full market report", posts: "Read the full social analysis",
  playbook: "Read the full strategy",
};

function elapsed(since: number | null, now: number | null) {
  if (since === null || now === null) return "";
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function took(step: ResearchStep) {
  if (step.startedAt === null || step.completedAt === null) return "";
  const minutes = Math.max(1, Math.round((step.completedAt - step.startedAt) / 60_000));
  return `in ${minutes} min`;
}

export function ProgressView({ initial, site }: { initial?: OnboardingProgress; site: string }) {
  const router = useRouter();
  const [progress, setProgress] = useState(initial);
  const [offline, setOffline] = useState(!initial);
  // Clock times and timers use the browser's clock and time zone, so they appear after hydration.
  const [now, setNow] = useState<number | null>(null);
  // Sections already on screen at load aren't news; ones that land while the page is open are.
  const [seen] = useState(() => new Set(initial?.findings?.map(({ step }) => step) ?? []));
  const ready = progress?.phase === "review";
  const confirmed = progress?.phase === "launching" || progress?.phase === "saved";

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

  const steps = progress?.steps ?? [];
  const done = steps.filter(({ state }) => state === "done").length;
  const name = progress?.brandName ?? site;
  const heading = ready ? "Your plan is ready" : progress?.phase === "researching" ? `Getting to know ${name}` : "Getting started";
  const left = progress?.phase === "researching" && now !== null ? remainingLabel(researchRemaining(steps, now)) : "";

  useTabTitle(ready ? `✓ Your plan is ready · ${name}` : `(${done}/5) Researching ${name}`);

  const findings = new Map((progress?.findings ?? []).map((finding) => [finding.step, finding]));
  const stepOf = (id: StepId) => steps.find((step) => step.id === id);

  return (
    <main id="main-content" tabIndex={-1} className="flow-progress flow-live" data-ready={ready || undefined}>
      <aside className="flow-live-rail" aria-label="Research progress">
        <p className="flow-eyebrow">Step 2 of 2</p>
        <div className="flow-meter" role="progressbar" aria-label="Research progress"
          aria-valuemin={0} aria-valuemax={5} aria-valuenow={done} aria-valuetext={`${done} of 5 steps done`}>
          <span className="flow-meter-site">{site}</span>
          <span className="flow-meter-count">{ready ? "All 5 done" : `${done} of 5 done`}</span>
          <span className="flow-meter-track" aria-hidden="true">
            <span className="flow-meter-fill" style={{ "--fill": done / 5 } as CSSProperties} />
          </span>
          {left && <span className="flow-meter-eta">{left}</span>}
          {!ready && <Totals totals={progress?.activity?.totals} />}
        </div>

        <ol className="flow-rail-steps" aria-label="Research steps">
          {(steps.length ? steps : placeholderSteps).map((step) => <RailStep key={step.id} step={step} now={now} />)}
        </ol>

        <section className="flow-live-feed" aria-label="Live activity">
          <h2><span className="flow-live-dot" aria-hidden="true" />Live</h2>
          <Feed items={mergeActivity(progress?.feed ?? [], progress?.activity)} showTimes={now !== null} />
          <div className="flow-now" aria-live="polite">
            {offline && <p className="flow-now-line is-warning"><TriangleAlert size={16} aria-hidden="true" />
              Can’t reach oma-agent right now. Checking again in a few seconds.</p>}
            {ready
              ? <p className="flow-now-line is-done"><Check size={16} aria-hidden="true" />Your plan is ready. Look it over, then confirm.</p>
              : <Now progress={progress} now={now} />}
          </div>
        </section>

        {ready ? <Confirm compact /> : (
          <p className="flow-footnote">You can close this tab. oma-agent keeps working, and this page picks up where it left off.</p>
        )}
      </aside>

      <section className="flow-dossier" aria-labelledby="flow-dossier-heading">
        <header className="flow-dossier-header">
          <h1 id="flow-dossier-heading" key={heading}>{heading}</h1>
          <p>{ready ? "Here’s what oma-agent found and the campaigns it plans to run. Look it over, then confirm to set up your campaigns."
            : "Everything here comes from public sources, and it fills in as oma-agent finds it."}</p>
        </header>
        {sections.map(({ step, title, promise }) => {
          const finding = findings.get(step);
          return finding
            ? <FindingCard key={step} finding={finding} fresh={!seen.has(finding.step)} drafting={step === "playbook" ? stepOf("campaigns") : undefined} />
            : <PendingCard key={step} step={stepOf(step)} id={step} title={title} promise={promise} now={now} />;
        })}
        {ready && <Confirm />}
      </section>
    </main>
  );
}

const placeholderSteps: ResearchStep[] = (["brand", "market", "search", "posts", "playbook", "campaigns"] as const).map((id) => ({
  id, label: { brand: "Brand", market: "Market", search: "Search", posts: "Social posts", playbook: "Playbook", campaigns: "Campaigns" }[id],
  state: "waiting", now: "", startedAt: null, completedAt: null, problem: "",
}));

/** Shows progress in the browser tab, so a background tab still says how far along the research is. The next page sets its own title. */
function useTabTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}

function RailStep({ step, now }: { step: ResearchStep; now: number | null }) {
  const Icon = icons[step.id];
  const status = step.state === "done" ? ["Done", took(step)].filter(Boolean).join(" ")
    : step.state === "running" ? `In progress ${elapsed(step.startedAt, now)}`.trim()
      : step.state === "blocked" ? "Needs attention" : "Up next";
  return (
    <li className="flow-rail-step" data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}>
      <span className="flow-rail-step-icon">
        {step.state === "done" ? <Check size={15} strokeWidth={2.5} aria-hidden="true" />
          : step.state === "blocked" ? <TriangleAlert size={15} aria-hidden="true" />
            : <Icon size={15} strokeWidth={1.9} aria-hidden="true" />}
      </span>
      <span className="flow-rail-step-label">{step.label}</span>
      <span className="flow-rail-step-status">{status}<span className="sr-only">: {stateLabel[step.state]}</span></span>
    </li>
  );
}

/** A dossier section whose research hasn't landed yet: what it will hold, and how far along it is. */
function PendingCard({ id, step, title, promise, now }: {
  id: FindingStep; step?: ResearchStep; title: string; promise: string; now: number | null;
}) {
  const Icon = icons[id];
  const state = step?.state ?? "waiting";
  const status = state === "running" ? `oma-agent is working on this · ${elapsed(step?.startedAt ?? null, now)}`
    : state === "blocked" ? "This step needs attention" : state === "done" ? "Saved. Preparing the preview…" : "Starts soon";
  return (
    <article className="flow-card is-pending" data-state={state} aria-busy={state === "running" || undefined}>
      <header className="flow-card-header">
        <span className="flow-card-icon"><Icon size={18} strokeWidth={1.75} aria-hidden="true" /></span>
        <div>
          <h2>{title}</h2>
          <p className="flow-card-status">
            {state === "running" && <LoaderCircle className="flow-spin" size={13} aria-hidden="true" />}{status}
          </p>
        </div>
      </header>
      <p className="flow-card-promise">{promise}</p>
      {state === "running" && <div className="flow-card-skeleton" aria-hidden="true"><span /><span /><span /></div>}
    </article>
  );
}

/** `drafting` is the campaigns step, for the playbook card that lists the campaigns as they're drafted. */
function FindingCard({ finding, fresh, drafting }: { finding: Finding; fresh: boolean; drafting?: ResearchStep }) {
  const Icon = icons[finding.step];
  return (
    <article className="flow-card" data-step={finding.step} data-fresh={fresh || undefined}>
      <header className="flow-card-header">
        <span className="flow-card-icon is-done"><Icon size={18} strokeWidth={1.75} aria-hidden="true" /></span>
        <div>
          <h2>{finding.title}{fresh && <span className="flow-card-new">Just in</span>}</h2>
          {finding.summary && <p className="flow-card-summary">{finding.summary}</p>}
        </div>
      </header>

      {finding.stats && finding.stats.length > 0 && (
        <ul className="flow-stats" aria-label="Market size">
          {finding.stats.map((stat) => (
            <li key={stat.label}>
              <strong>{stat.value}</strong>
              <span>{stat.label}</span>
              {stat.note && <em>{stat.note}</em>}
            </li>
          ))}
        </ul>
      )}

      {finding.posts && finding.posts.length > 0 && <Posts posts={finding.posts} />}

      {finding.tags.length > 0 && (
        <ul className="flow-finding-tags" aria-label={finding.step === "posts" ? "Platforms with posts" : "Channels"}>
          {finding.tags.map((tag) => <li key={tag}>{tag}</li>)}
        </ul>
      )}

      {finding.groups.map((group) => (
        <div key={group.label || "highlights"} className="flow-finding-group">
          {group.label && <h3>{group.label}</h3>}
          <ul className="flow-finding-points">
            {group.items.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      ))}

      {finding.campaigns && finding.campaigns.length > 0 && <Campaigns campaigns={finding.campaigns} />}
      {drafting && drafting.state !== "done" && (
        <p className="flow-card-status">
          {drafting.state === "blocked" ? <><TriangleAlert size={13} aria-hidden="true" />Drafting the campaigns needs attention</>
            : <><LoaderCircle className="flow-spin" size={13} aria-hidden="true" />Drafting your campaigns…</>}
        </p>
      )}

      {finding.report && <FullReport step={finding.step} />}
    </article>
  );
}

function Campaigns({ campaigns }: { campaigns: CampaignPreview[] }) {
  return (
    <div className="flow-finding-group">
      <h3>{campaigns.length === 1 ? "1 campaign to start with" : `${campaigns.length} campaigns to start with`}</h3>
      <ol className="flow-campaigns">
        {campaigns.map((campaign, index) => (
          <li key={campaign.id} className="flow-campaign">
            <span className="flow-campaign-number" aria-hidden="true">{index + 1}</span>
            <div>
              <h4>{campaign.name}</h4>
              {campaign.description && <p>{campaign.description}</p>}
              {campaign.team.length > 0 && (
                <ul className="flow-agents" aria-label={`${campaign.name} agents`}>
                  {campaign.team.map(({ role, lead }, member) => <li key={member} data-lead={lead || undefined}>{role}</li>)}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const noError: ConfirmState = {};

/** Starts the second stage, which sets up the campaigns paused. The rail keeps a short one in view; the full one ends the dossier. */
function Confirm({ compact = false }: { compact?: boolean }) {
  const [state, confirm, confirming] = useActionState(confirmPlan, noError);
  return (
    <form className="flow-confirm" data-compact={compact || undefined} action={confirm} aria-busy={confirming}>
      <div>
        <h2>Ready to confirm your plan?</h2>
        <p>{compact ? "Your campaigns stay paused until you resume them."
          : "oma-agent will set up your campaigns and leave them paused. Connect any tools you need, then resume each campaign when you’re ready."}</p>
        {state.error && <p className="flow-confirm-error" role="alert">{state.error}</p>}
      </div>
      <button type="submit" className="flow-confirm-button" disabled={confirming}>
        {confirming
          ? <><LoaderCircle className="flow-spin" size={18} aria-hidden="true" />Saving your plan…</>
          : <><Check size={18} aria-hidden="true" />Confirm plan</>}
      </button>
    </form>
  );
}

function Posts({ posts }: { posts: PostPreview[] }) {
  return (
    <ul className="flow-posts" aria-label="Your recent posts">
      {posts.slice(0, shownPosts).map((post) => <PostTile key={post.key} post={post} />)}
    </ul>
  );
}

function PostTile({ post }: { post: PostPreview }) {
  const [broken, setBroken] = useState(false);
  const body = (
    <>
      <span className="flow-post-media">
        {post.media && !broken
          // Same-origin images from the agent's research folder; next/image would add nothing here.
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={post.media} alt="" loading="lazy" onError={() => setBroken(true)} />
          : <ImageIcon size={22} aria-hidden="true" />}
        {post.winner && <span className="flow-post-winner"><Star size={11} fill="currentColor" aria-hidden="true" />Top post</span>}
      </span>
      <span className="flow-post-title" title={post.title}>{post.title || "Untitled post"}</span>
      <span className="flow-post-metrics">
        {post.likes !== null && <span><Heart size={12} aria-hidden="true" />{post.likes}<span className="sr-only"> likes</span></span>}
        {post.comments !== null && <span><MessageCircle size={12} aria-hidden="true" />{post.comments}<span className="sr-only"> comments</span></span>}
      </span>
    </>
  );
  return (
    <li className="flow-post" data-winner={post.winner || undefined}>
      {post.url ? <a href={post.url} target="_blank" rel="noreferrer">{body}</a> : <div>{body}</div>}
    </li>
  );
}

/** Opens the step's whole report in place, loading it the first time. */
function FullReport({ step }: { step: FindingStep }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<{ markdown?: string; error?: string } | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (!next || report?.markdown) return;
    setReport(null);
    try {
      const response = await fetch(`/api/onboarding/report/${step}`, { cache: "no-store" });
      const body = await response.json() as { markdown?: string; error?: string };
      setReport(response.ok && body.markdown ? { markdown: body.markdown } : { error: body.error ?? "This report couldn’t be opened." });
    } catch {
      setReport({ error: "This report couldn’t be opened. Try again in a moment." });
    }
  }

  return (
    <div className="flow-report" data-open={open || undefined}>
      <button type="button" className="flow-report-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {open ? "Hide the full report" : reportLabel[step]}<ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div id={id} className="flow-report-body">
          {report === null ? <p className="flow-card-status"><LoaderCircle className="flow-spin" size={13} aria-hidden="true" />Opening…</p>
            : report.error ? <p className="flow-card-status is-warning">{report.error}</p>
              : <MarkdownContent text={report.markdown!} />}
        </div>
      )}
    </div>
  );
}

/** Running counts of what oma-agent has looked at, so the work is visible between milestones. */
function Totals({ totals }: { totals?: ResearchActivity["totals"] }) {
  if (!totals) return null;
  const counts = [
    [totals.pages, "page read", "pages read"], [totals.searches, "search", "searches"],
    [totals.files, "note written", "notes written"], [totals.images, "image viewed", "images viewed"],
  ] as const;
  const shown = counts.filter(([count]) => count > 0);
  if (!shown.length) return null;
  return (
    <ul className="flow-meter-totals" aria-label="Research so far">
      {shown.map(([count, one, many]) => (
        <li key={many}><strong key={count}>{count}</strong> {count === 1 ? one : many}</li>
      ))}
    </ul>
  );
}

function Feed({ items, showTimes }: { items: FeedItem[]; showTimes: boolean }) {
  const recent = items.slice(-visibleFeed).reverse();
  if (!recent.length) return null;
  return (
    <ol className="flow-feed-list">
      {recent.map((item, index) => {
        const Icon = item.kind ? activityIcons[item.kind] : item.tone === "done" ? Check : item.tone === "warning" ? TriangleAlert : Sparkles;
        return (
          <li key={item.id} className="flow-feed-item" data-tone={item.tone} style={{ "--age": index } as CSSProperties}>
            <Icon size={14} strokeWidth={2} aria-hidden="true" />
            <span>{item.text}</span>
            <time dateTime={new Date(item.at).toISOString()}>{showTimes ? clock.format(item.at) : ""}</time>
          </li>
        );
      })}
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
