/**
 * Step 2: the research as it happens. The hero shows a boat sailing a trail of six stops while oma-agent works;
 * below it, one card per step goes from "up next" to working to what it found. Once everything is done the page
 * says so and sends the user on to review the plan.
 */

"use client";

import { ArrowRight, Check, ChevronDown, Heart, Image as ImageIcon, MessageCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";

import { retryProjectSetup } from "@/app/actions/project-setup";
import {
  ChannelChip, CrewStack, Cushion, mascots, objects, Scene, type ClayTone, type ObjectName,
} from "@/components/design-system";
import { MarkdownContent } from "@/components/workspace-document";
import { remainingLabel, researchRemaining } from "@/lib/onboarding-eta";
import type { CampaignPreview, Finding, FindingStep, PostPreview } from "@/lib/onboarding-findings";
import { mergeActivity, stepCard, type FeedItem, type ResearchStep, type StepId } from "@/lib/onboarding-progress";
import type { OnboardingProgress } from "@/lib/server/onboarding-progress";

import { campaignCount, campaignLook } from "../campaign-look";
import { OnboardingHeader } from "../onboarding-header";
import { useNow, useOnboardingProgress, useTabTitle } from "../use-onboarding-progress";

type StepLook = { title: string; promise: string; tone: ClayTone; object: ObjectName };

const looks: Record<StepId, StepLook> = {
  brand: { title: "Your brand", promise: "What you sell, who it’s for, and where you show up", tone: "lemon", object: "brand" },
  market: { title: "Your market", promise: "Market size, who buys and why, and what it means for you", tone: "peach", object: "market" },
  search: { title: "Your search footprint", promise: "Your pages, the demand around them, and who ranks", tone: "lilac", object: "search" },
  posts: { title: "Your social posts", promise: "Your recent posts, what each one does, and which ones work", tone: "sky", object: "posts" },
  playbook: { title: "Your playbook", promise: "Your positioning and the priorities that follow from it", tone: "mint", object: "playbook" },
  campaigns: { title: "Your campaigns", promise: "The campaigns to run first, each with its own agents", tone: "lilac", object: "campaigns" },
};

const reportLabel: Record<FindingStep, string> = {
  brand: "Read the full brand profile", market: "Read the full market report", search: "Read the full search report",
  posts: "Read the full social analysis", playbook: "Read the full strategy",
};

const shownPosts = 6;
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function elapsed(since: number | null, now: number | null) {
  if (since === null || now === null) return "";
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function took(step: ResearchStep) {
  if (step.startedAt === null || step.completedAt === null) return "";
  return `${Math.max(1, Math.round((step.completedAt - step.startedAt) / 60_000))} min`;
}

const number = (index: number) => String(index + 1).padStart(2, "0");

const placeholderSteps: ResearchStep[] = (["brand", "market", "search", "posts", "playbook", "campaigns"] as const).map((id) => ({
  id, label: { brand: "Brand", market: "Market", search: "Search", posts: "Social posts", playbook: "Playbook", campaigns: "Campaigns" }[id],
  state: "waiting", now: "", startedAt: null, completedAt: null, problem: "",
}));

export function ProgressView({ initial, site }: { initial?: OnboardingProgress; site: string }) {
  const router = useRouter();
  const { progress, offline } = useOnboardingProgress(initial);
  const now = useNow();
  const ready = progress?.phase === "review";
  const confirmed = progress?.phase === "launching" || progress?.phase === "saved";

  // Confirmed from another tab: the second stage is followed on the dashboard.
  useEffect(() => {
    if (confirmed) router.replace("/dashboard");
  }, [confirmed, router]);

  const steps = progress?.steps.length ? progress.steps : placeholderSteps;
  const done = steps.filter(({ state }) => state === "done").length;
  const name = progress?.brandName ?? site;
  useTabTitle(ready ? `✓ Your plan is ready · ${name}` : `(${done}/${steps.length}) Researching ${name}`);

  const findings = new Map((progress?.findings ?? []).map((finding) => [finding.step, finding]));
  const activity = progress?.activity?.items ?? [];
  const campaigns = findings.get("playbook")?.campaigns ?? [];

  return (
    <>
      <Scene scene="research" className="flow-research-hero">
        <OnboardingHeader current={2} planHref={ready ? "/onboarding/plan" : undefined} />
        <ResearchHead progress={progress} steps={steps} ready={ready} offline={offline} now={now} site={site} name={name} />
        <Voyage steps={steps} ready={ready} started={Boolean(progress && progress.phase !== "starting")} />
        <span className="flow-research-fade" aria-hidden="true" />
      </Scene>

      <main id="main-content" tabIndex={-1} className="flow-research">
        {steps.map((step, index) => (
          <StepCard key={step.id} step={step} index={index} now={now}
            finding={findings.get(step.id === "campaigns" ? "playbook" : step.id as FindingStep)}
            source={latestActivity(activity, step.id)} />
        ))}
        {ready && <ActivityLog items={mergeActivity(progress?.feed ?? [], progress?.activity)} showTimes={now !== null} />}
        {ready && (
          <div className="flow-nextbar" role="region" aria-label="Next step">
            <span className="flow-nextbar-ok" aria-hidden="true"><Check size={20} strokeWidth={3} /></span>
            <div className="flow-nextbar-copy">
              <strong>Your plan is ready.</strong>
              <span>A playbook{campaigns.length ? ` and ${campaignCount(campaigns.length).toLowerCase()}` : ""}. Nothing runs until you say so.</span>
            </div>
            <Cushion asChild tone="navy">
              <Link href="/onboarding/plan">Review your plan<ArrowRight size={18} strokeWidth={2.6} aria-hidden="true" /></Link>
            </Cushion>
          </div>
        )}
      </main>
    </>
  );
}

/** The newest thing a research worker did for this step, such as "Read example.com/pricing". */
function latestActivity(items: NonNullable<OnboardingProgress["activity"]>["items"], step: StepId) {
  const card = stepCard[step];
  for (let index = items.length - 1; index >= 0; index--) if (items[index].card === card) return items[index].text;
  return "";
}

function ResearchHead({ progress, steps, ready, offline, now, site, name }: {
  progress?: OnboardingProgress; steps: ResearchStep[]; ready: boolean; offline: boolean; now: number | null; site: string; name: string;
}) {
  const done = steps.filter(({ state }) => state === "done").length;
  const running = steps.find(({ state }) => state === "running");
  const left = progress?.phase === "researching" && now !== null ? remainingLabel(researchRemaining(steps, now)) : "";
  const eta = ready ? "done" : !progress || progress.phase === "starting" ? "about 15 min"
    : left ? left[0].toLowerCase() + left.slice(1) : "";
  const doing = !progress ? "Connecting to oma-agent…" : progress.phase === "starting" ? "Lining up the first step…"
    : running?.now ?? "Lining up the next step…";

  return (
    <div className="flow-research-head">
      {ready
        ? <h1 key="ready" className="ds-card-in">Your plan <span>is ready.</span></h1>
        : <h1 key="working" className="ds-card-in">Getting to know <span>{name}</span></h1>}
      <div className="flow-research-status ds-glass" role="status">
        {ready
          ? <span className="flow-research-now"><span className="ds-tick" style={{ "--tick-size": "24px" } as CSSProperties}>
            <Check size={13} strokeWidth={3} aria-hidden="true" /></span>All {steps.length === 6 ? "six" : steps.length} steps done</span>
          : <span className="flow-research-now"><span className="ds-ring" style={{ "--ring-size": "15px" } as CSSProperties} aria-hidden="true" />{doing}</span>}
        {running && now !== null && <span className="flow-research-clock">{elapsed(running.startedAt, now)}</span>}
        <span className="flow-research-count">{done} of {steps.length}{eta && ` · ${eta}`}</span>
        {ready && (
          <Cushion asChild tone="navy" size="sm" className="flow-research-review">
            <Link href="/onboarding/plan">Review your plan<ArrowRight size={16} strokeWidth={2.6} aria-hidden="true" /></Link>
          </Cushion>
        )}
      </div>
      <Alerts progress={progress} offline={offline} site={site} />
    </div>
  );
}

/** Everything that needs the user: a lost connection, a question before the research starts, or a stuck step. */
function Alerts({ progress, offline, site }: { progress?: OnboardingProgress; offline: boolean; site: string }) {
  const [retry, retryAction, retrying] = useActionState(retryProjectSetup, {});
  const lines: ReactNode[] = [];
  if (offline) lines.push(<p key="offline">Can’t reach oma-agent right now. Checking again in a few seconds.</p>);
  if (progress?.phase === "starting" && progress.setupRun === "question") {
    lines.push(<p key="question">oma-agent has a question before it starts reading {site}. <Link href="/chat">Answer in Chat</Link></p>);
  }
  if (progress?.phase === "starting" && (progress.setupRun === "stopped" || progress.setupRun === "finished")) {
    lines.push(
      <form key="stopped" action={retryAction}>
        {retry.error ?? "Onboarding stopped before the research began."}
        <button type="submit" disabled={retrying}>{retrying ? "Starting again…" : "Try again"}</button>
      </form>,
    );
  }
  for (const step of progress?.steps ?? []) {
    if (step.state === "blocked") {
      lines.push(<p key={step.id}><strong>{step.label}</strong> needs attention: {step.problem} <Link href="/tasks">Open Tasks</Link></p>);
    }
  }
  if (!lines.length) return null;
  return (
    <div className="flow-research-alerts ds-glass" role="alert">
      <TriangleAlert size={16} aria-hidden="true" />
      <div>{lines}</div>
    </div>
  );
}

/** The trail of stops across the hero, with the boat at the step being worked on. */
function Voyage({ steps, ready, started }: { steps: ResearchStep[]; ready: boolean; started: boolean }) {
  const span = steps.length > 1 ? 75 / (steps.length - 1) : 0;
  const xs = steps.map((_, index) => 10 + index * span);
  const at = steps.findIndex(({ state }) => state !== "done");
  const boatX = ready ? 76 : !started || at < 0 ? 4 : xs[at];
  const boat = {
    "--boat-x": `${boatX}%`, "--boat-y": ready ? "266px" : "298px", "--boat-scale": ready ? 0.4 : 1,
  } as CSSProperties;
  return (
    <div className="flow-voyage">
      <span className="flow-voyage-line" aria-hidden="true" />
      <span className="flow-voyage-trail" aria-hidden="true"
        style={{ "--trail": `${ready ? 87 : Math.max(0, boatX - 4)}%` } as CSSProperties} />
      <ol className="flow-voyage-stops" aria-label="Research progress">
        {steps.map((step, index) => {
          const state = step.state === "done" ? "done" : step.state === "running" || step.state === "blocked" ? "run" : "up";
          return (
            <li key={step.id} data-state={state} style={{ "--x": `${xs[index]}%` } as CSSProperties}>
              <span className="flow-voyage-dot" aria-hidden="true">
                {state === "done" && <Check key="done" className="ds-pop" size={14} strokeWidth={3} />}
              </span>
              <span className="flow-voyage-label">{step.label}</span>
              <span className="sr-only">, {state === "done" ? "done" : state === "run" ? "in progress" : "up next"}</span>
            </li>
          );
        })}
      </ol>
      <span className="flow-voyage-boat" style={boat} aria-hidden="true">
        <span className="flow-voyage-wake" /><span className="flow-voyage-wake" />
        {/* eslint-disable-next-line @next/next/no-img-element -- a decorative mascot from public/ */}
        <img className="ds-sway" src={mascots.boat.src ?? undefined} alt="" />
      </span>
    </div>
  );
}

function StepObject({ name, motion }: { name: ObjectName; motion: "ds-bob" | "ds-pop" }) {
  // eslint-disable-next-line @next/next/no-img-element -- a decorative clay object from public/
  return <img className={`flow-step-object ${motion}`} src={objects[name].src ?? undefined} alt="" aria-hidden="true" />;
}

function StepCard({ step, index, now, finding, source }: {
  step: ResearchStep; index: number; now: number | null; finding?: Finding; source: string;
}) {
  const look = looks[step.id];
  if (step.state === "waiting") {
    return (
      <article key="waiting" className="flow-step ds-well ds-card-in" data-state="waiting">
        <span className="flow-step-thumb" aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- a decorative clay object from public/ */}
          <img src={objects[look.object].src ?? undefined} alt="" />
        </span>
        <div className="flow-step-titles">
          <span className="flow-step-number">{number(index)}</span>
          <h2>{look.title}</h2>
          <span className="flow-step-promise">{look.promise}</span>
        </div>
        <span className="flow-step-next">Up next</span>
      </article>
    );
  }

  if (step.state === "running") {
    return (
      <article key="running" className="flow-step ds-card ds-card-in" data-state="running" aria-busy="true">
        <header className="ds-band" data-clay={look.tone}>
          <span className="ds-sheen" aria-hidden="true" />
          <StepObject name={look.object} motion="ds-bob" />
          <div className="flow-step-titles">
            <span className="flow-step-number">{number(index)} · Working</span>
            <h2>{look.title}</h2>
          </div>
          <span className="ds-pill">
            <span className="ds-ring" style={{ "--ring-size": "12px" } as CSSProperties} aria-hidden="true" />
            <span className="flow-tnum">{elapsed(step.startedAt, now)}</span>
          </span>
        </header>
        <div className="flow-step-body">
          <p className="flow-step-promise">{look.promise}</p>
          <div className="flow-step-source ds-well" role="status"><span className="ds-live" aria-hidden="true" />{source || step.now}</div>
          <div className="flow-step-skeleton" aria-hidden="true">
            <span className="ds-skeleton" /><span className="ds-skeleton" /><span className="ds-skeleton" />
          </div>
        </div>
      </article>
    );
  }

  if (step.state === "blocked") {
    return (
      <article key="blocked" className="flow-step ds-card ds-card-in" data-state="blocked">
        <header className="ds-band" data-clay={look.tone}>
          <StepObject name={look.object} motion="ds-pop" />
          <div className="flow-step-titles">
            <span className="flow-step-number">{number(index)}</span>
            <h2>{look.title}</h2>
          </div>
          <span className="ds-pill"><TriangleAlert size={14} aria-hidden="true" />Needs attention</span>
        </header>
        <div className="flow-step-body">
          <p>{step.problem} <Link href="/tasks">Open Tasks</Link></p>
        </div>
      </article>
    );
  }

  const length = took(step);
  return (
    <article key="done" className="flow-step ds-card" data-state="done">
      <header className="ds-band" data-clay={look.tone}>
        <StepObject name={look.object} motion="ds-pop" />
        <div className="flow-step-titles">
          <span className="flow-step-number">{number(index)}</span>
          <h2>{look.title}</h2>
        </div>
        <span className="ds-pill ds-pop"><span className="ds-tick"><Check size={11} strokeWidth={3.2} aria-hidden="true" /></span>
          Done{length && ` · ${length}`}</span>
      </header>
      <div className="flow-step-body ds-reveal">
        <Findings id={step.id} finding={finding} />
      </div>
    </article>
  );
}

const firstSentence = /^(.{20,160}?[.!?])\s+(.+)$/s;

/** What a finished step found. A step whose preview hasn't loaded says so instead. */
function Findings({ id, finding }: { id: StepId; finding?: Finding }) {
  if (!finding || (id === "campaigns" && !finding.campaigns?.length)) {
    return <p className="flow-step-promise">Saved. Preparing the preview…</p>;
  }
  if (id === "campaigns") return <CampaignRows campaigns={finding.campaigns!} />;

  const groups = finding.groups.filter(({ items }) => items.length);
  if (id === "search") {
    const tones: ClayTone[] = ["lilac", "sky", "lemon"];
    return (
      <>
        <p className={finding.summary ? "flow-lead" : undefined}>
          {finding.summary || "Saved your pages, the search demand around them, and who ranks. Every search campaign plans from it."}
        </p>
        {finding.stats && finding.stats.length > 0 && (
          <Section label="Your pages">
            <ul className="flow-grid">
              {finding.stats.map((stat, index) => (
                <li key={stat.label} className="flow-stat" data-clay={tones[index % tones.length]}>
                  <strong>{stat.value}</strong><span>{stat.label}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {finding.themes && finding.themes.length > 0 && (
          <Section label="What buyers search for">
            <ul className="flow-grid">
              {finding.themes.map((theme) => (
                <li key={theme.name} className="flow-fact flow-query ds-well">
                  <strong>{theme.name}</strong>
                  {(theme.intent || theme.seeds[0]) && (
                    <span>{[theme.intent, theme.seeds[0] && `“${theme.seeds[0]}”`].filter(Boolean).join(" · ")}</span>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {finding.tags.length > 0 && (
          <Section label="Who ranks today">
            <div className="flow-chips">{finding.tags.map((domain) => <ChannelChip key={domain} name={domain} />)}</div>
          </Section>
        )}
        {groups.map((group) => <Section key={group.label} label={group.label}><Beads items={group.items} /></Section>)}
        {finding.report && <FullReport step="search" />}
      </>
    );
  }

  if (id === "brand") {
    const [, lead, rest] = firstSentence.exec(finding.summary) ?? [null, finding.summary, ""];
    return (
      <>
        {lead && <p className="flow-lead">{lead}</p>}
        {rest && <p>{rest}</p>}
        {finding.tags.length > 0 && (
          <Section label="Where you show up">
            <div className="flow-chips">{finding.tags.map((tag) => <ChannelChip key={tag} name={tag} />)}</div>
          </Section>
        )}
        {groups.length > 0 && (
          <div className="flow-columns">
            {groups.map((group) => <Section key={group.label} label={group.label}><Beads items={group.items} /></Section>)}
          </div>
        )}
        {finding.report && <FullReport step="brand" />}
      </>
    );
  }

  if (id === "market") {
    const facts = groups.find(({ label }) => label === "Key facts")?.items ?? [];
    const meaning = groups.find(({ label }) => label !== "Key facts")?.items ?? [];
    const tones: ClayTone[] = ["sky", "lemon", "lilac"];
    return (
      <>
        {finding.summary && <p className="flow-lead">{finding.summary}</p>}
        {finding.stats && finding.stats.length > 0 && (
          <Section label="Market size">
            <ul className="flow-grid">
              {finding.stats.map((stat, index) => (
                <li key={stat.label} className="flow-stat" data-clay={tones[index % tones.length]}>
                  <strong>{stat.value}</strong><span>{stat.label}</span>{stat.note && <em>{stat.note}</em>}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {facts.length > 0 && (
          <Section label="Key facts">
            <ul className="flow-grid">{facts.map((fact) => <li key={fact} className="flow-fact ds-well">{fact}</li>)}</ul>
          </Section>
        )}
        {meaning.length > 0 && <Section label="What it means for you"><Beads items={meaning} /></Section>}
        {finding.report && <FullReport step="market" />}
      </>
    );
  }

  if (id === "posts") {
    return (
      <>
        {finding.summary && <p>{finding.summary}</p>}
        {finding.posts && finding.posts.length > 0 && (
          <ul className="flow-posts" aria-label="Your recent posts">
            {finding.posts.slice(0, shownPosts).map((post) => <PostTile key={post.key} post={post} />)}
          </ul>
        )}
        {groups.map((group) => <Section key={group.label} label={group.label}><Beads items={group.items} /></Section>)}
        {finding.report && <FullReport step="posts" />}
      </>
    );
  }

  const priorities = groups.find(({ label }) => label === "Priorities")?.items ?? [];
  return (
    <>
      <p className="flow-lead">{finding.title}</p>
      {finding.summary && <Section label="Positioning"><p className="flow-positioning">{finding.summary}</p></Section>}
      {priorities.length > 0 && (
        <Section label="Priorities">
          <ol className="flow-grid">
            {priorities.map((item, index) => (
              <li key={item} className="flow-priority ds-well"><span>{number(index)}</span>{item}</li>
            ))}
          </ol>
        </Section>
      )}
      {finding.report && <FullReport step="playbook" />}
    </>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return <section className="flow-section"><h3 className="ds-eyebrow">{label}</h3>{children}</section>;
}

function Beads({ items }: { items: string[] }) {
  return <ul className="ds-beads">{items.map((item) => <li key={item}><span>{item}</span></li>)}</ul>;
}

function CampaignRows({ campaigns }: { campaigns: CampaignPreview[] }) {
  return (
    <>
      <p className="flow-lead">{campaignCount(campaigns.length)}, each with its own agents.</p>
      <p>You’ll look them over on the next screen. Nothing runs until you confirm and resume them.</p>
      <ol className="flow-campaign-rows">
        {campaigns.map((campaign, index) => {
          const look = campaignLook(index);
          return (
            <li key={campaign.id}>
              <span className="flow-campaign-tile" data-clay={look.tone} aria-hidden="true">
                {/* eslint-disable-next-line @next/next/no-img-element -- a decorative clay object from public/ */}
                <img src={objects[look.object].src ?? undefined} alt="" />
              </span>
              <div>
                <strong><span>{number(index)}</span>&nbsp; {campaign.name}</strong>
                {campaign.description && <span>{campaign.description}</span>}
              </div>
              {campaign.team.length > 0 && (
                <CrewStack roles={campaign.team.map(({ role, lead }) => lead ? "Team lead" : role)}
                  label={`${campaign.name} team: ${campaign.team.map(({ role, lead }) => lead ? "Team lead" : role).join(", ")}`} />
              )}
            </li>
          );
        })}
      </ol>
    </>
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
        {post.winner && <span className="flow-post-top">Top post</span>}
      </span>
      <span className="flow-post-title" title={post.title}>{post.title || "Untitled post"}</span>
      <span className="flow-post-metrics">
        {post.likes !== null && <span><Heart size={13} aria-hidden="true" />{post.likes}<span className="sr-only"> likes</span></span>}
        {post.comments !== null && <span><MessageCircle size={13} aria-hidden="true" />{post.comments}<span className="sr-only"> comments</span></span>}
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
    <div className="flow-more" data-open={open || undefined}>
      <button type="button" className="flow-more-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
        {open ? "Hide the full report" : reportLabel[step]}<ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" />
      </button>
      {open && (
        <div id={id} className="flow-more-body">
          {report === null ? <p className="flow-step-promise"><span className="ds-ring" style={{ "--ring-size": "13px" } as CSSProperties} aria-hidden="true" /> Opening…</p>
            : report.error ? <p className="flow-step-promise">{report.error}</p>
              : <MarkdownContent text={report.markdown!} />}
        </div>
      )}
    </div>
  );
}

/** Every milestone and action, newest first, once the research is done. */
function ActivityLog({ items, showTimes }: { items: FeedItem[]; showTimes: boolean }) {
  if (!items.length) return null;
  return (
    <details className="flow-log">
      <summary>See everything oma-agent did<ChevronDown size={16} strokeWidth={2.4} aria-hidden="true" /></summary>
      <ol>
        {[...items].reverse().map((item, index) => (
          <li key={item.id} data-new={index === 0 || undefined}>
            <time dateTime={new Date(item.at).toISOString()}>{showTimes ? clock.format(item.at) : ""}</time>
            <span>{item.text}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
