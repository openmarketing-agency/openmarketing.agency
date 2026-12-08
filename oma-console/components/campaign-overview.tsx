/**
 * A campaign's Overview: what needs the reviewer (tools to connect, details for directory listings, drafts to
 * approve) above a timeline of the agents' recent work, whose sessions open as a trace.
 */

"use client";

import { useActionState, useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronDown, Pencil, Send, Sparkles, TriangleAlert } from "lucide-react";

import type { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { CrewAvatar, Cushion, logos, objects } from "@/components/design-system";
import { RunView } from "@/components/campaign-run-view";
import { useCampaignFeed } from "@/components/use-campaign-feed";
import { activityDays, draftLabels, listingAsk, waitingForYou, type ActivityRow, type ListingAsk } from "@/lib/campaign-overview";
import { approvalPath, campaignPath } from "@/lib/console-links";
import type { CampaignPublication } from "@/lib/server/agent-publications";
import type { CampaignActivityIndex } from "@/lib/server/campaign-activity";

type UpdatePublication = typeof updateCampaignPublicationAction;

export function CampaignOverviewPanel({ campaignId, publications, publicationsError, missingTools, agents, update }: {
  campaignId: string;
  publications: CampaignPublication[];
  publicationsError?: string;
  /** Tools the campaign uses that aren't connected. */
  missingTools: { id: string; name: string }[];
  agents: Record<string, string>;
  update: UpdatePublication;
}) {
  const [trace, setTrace] = useState<ActivityRow>();
  const waiting = waitingForYou(publications);
  const ask = listingAsk(publications);

  if (trace) return <Trace row={trace} campaignId={campaignId} onBack={() => setTrace(undefined)} />;
  return (
    <div className="cmp-overview">
      {missingTools.length > 0 && <ToolsAlert campaignId={campaignId} tools={missingTools} />}
      {ask && <ListingQuestions key={ask.listings.map(({ id, revision }) => `${id}:${revision}`).join()} campaignId={campaignId} ask={ask} update={update} />}
      <section className="cmp-waiting" aria-labelledby="cmp-waiting-h">
        <div className="cmp-section-head">
          {/* Decorative clay objects from public/; next/image would add nothing here. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={objects.boat.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 36 }} />
          <h2 id="cmp-waiting-h" className="cmp-h2">Waiting for you</h2>
        </div>
        {publicationsError && <p className="cmp-problem" role="alert">{publicationsError}</p>}
        {waiting.length > 0
          ? <WaitingDeck key={waiting.map(({ id }) => id).join()} campaignId={campaignId} items={waiting} update={update} />
          : !publicationsError && <CaughtUp />}
      </section>
      <Activities campaignId={campaignId} agents={agents} onOpen={setTrace} />
    </div>
  );
}

function ToolsAlert({ campaignId, tools }: { campaignId: string; tools: { id: string; name: string }[] }) {
  const names = tools.length === 1 ? tools[0].name : `${tools.length} tools`;
  return (
    <section className="cmp-alert" role="alert">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="ds-wake" src={objects.lifebuoy.src ?? undefined} alt="" aria-hidden="true" />
      <div>
        <strong>{tools.length === 1 ? `${names} isn’t connected` : `${names} aren’t connected`}</strong>
        <span>{tools.length === 1 ? "Tasks that need it" : `${tools.map(({ name }) => name).join(", ")}. Tasks that need them`} may fail or give weaker results.</span>
      </div>
      <Cushion asChild tone="navy" className="cmp-alert-go"><Link href={`/campaigns/${campaignId}/connect`}>Connect</Link></Cushion>
    </section>
  );
}

/** Brand details the directory listings asked for. Answers go to every listing that asked, and each is queued again. */
function ListingQuestions({ campaignId, ask, update }: { campaignId: string; ask: ListingAsk; update: UpdatePublication }) {
  const router = useRouter();
  const prefix = useId();
  const [state, setState] = useState<"open" | "later" | "sending" | "sent">("open");
  const [error, setError] = useState("");
  const count = ask.questions.length;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const answers = new Map(ask.questions.map((question, index) => [question, String(form.get(`answer-${index}`) ?? "").trim()]));
    if ([...answers.values()].some((answer) => !answer)) {
      setError("Answer every question.");
      return;
    }
    setState("sending");
    setError("");
    for (const listing of ask.listings) {
      const body = new FormData();
      body.set("operation", "answer");
      body.set("revision", String(listing.revision));
      for (const question of listing.questions) {
        body.append("question", question);
        body.append("answer", answers.get(question) ?? "");
      }
      const result = await update(campaignId, listing.id, {}, body).catch(() => ({ error: "Couldn’t send the answers. Try again." }));
      if (result.error) {
        setError(result.error);
        setState("open");
        return;
      }
    }
    setState("sent");
    router.refresh();
  }

  if (state === "later") {
    return (
      <div className="cmp-dq-mini" role="status">
        <TriangleAlert size={16} aria-hidden="true" />
        <span>Publisher is waiting on {count} {count === 1 ? "detail" : "details"} for directory listings.</span>
        <button type="button" className="cmp-q" onClick={() => setState("open")}>Answer now</button>
      </div>
    );
  }
  if (state === "sent") {
    return (
      <section className="cmp-dq" data-done="" role="status">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={44} /></span>
        <div className="cmp-dq-copy">
          <strong>Thanks. Publisher is submitting the listings again.</strong>
          <span>Each listing’s progress shows in Approvals.</span>
        </div>
      </section>
    );
  }
  return (
    <form className="cmp-dq" aria-labelledby={`${prefix}-h`} onSubmit={send}>
      <div className="cmp-dq-head">
        <span className="cmp-dq-face" aria-hidden="true"><CrewAvatar role="publisher" size={44} /></span>
        <div className="cmp-dq-copy">
          <strong id={`${prefix}-h`}>Publisher needs a few details</strong>
          <span>{ask.message}</span>
        </div>
        <span className="cmp-dq-count">{count} needed</span>
      </div>
      {ask.directories.length > 0 && (
        <ul className="cmp-dq-dirs" aria-label="Directories">
          {ask.directories.map(({ id, name, state: where }) => (
            <li key={id} className="cmp-dq-dir" data-state={where}>{name}<em>{directoryStates[where]}</em></li>
          ))}
        </ul>
      )}
      <div className="cmp-dq-grid">
        {ask.questions.map((question, index) => (
          <div key={question} className="cmp-dq-field">
            <label htmlFor={`${prefix}-${index}`}>{question}<span className="cmp-dq-tag">Needed</span></label>
            <input id={`${prefix}-${index}`} name={`answer-${index}`} className="cmp-dq-input" required maxLength={1000}
              disabled={state === "sending"} />
          </div>
        ))}
      </div>
      {error && <p className="cmp-dq-error" role="alert"><TriangleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
      <div className="cmp-dq-actions">
        <Cushion type="submit" tone="navy" className="cmp-dq-send" disabled={state === "sending"}>
          <Send size={16} strokeWidth={2.4} aria-hidden="true" />{state === "sending" ? "Sending…" : "Send to Publisher"}
        </Cushion>
        <button type="button" className="cmp-q" onClick={() => setState("later")} disabled={state === "sending"}>Later</button>
        <span>Saved for the campaign’s other listings too.</span>
      </div>
    </form>
  );
}

const directoryStates = { done: "Listed", you: "Needs you", queued: "Queued", failed: "Failed" } as const;

function platformLogo(platform: string) {
  const key = platform === "twitter" ? "x" : platform;
  return (logos as Record<string, { src: string | null } | undefined>)[key]?.src ?? undefined;
}

function PlatformMark({ platform, size }: { platform: string; size: number }) {
  const src = platformLogo(platform);
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt="" className="cmp-logo" style={{ height: size }} /> : <Sparkles size={size} aria-hidden="true" />;
}

/** The drafts waiting for approval as a deck: one tab per draft, the chosen one open as a card. */
function WaitingDeck({ campaignId, items, update }: { campaignId: string; items: CampaignPublication[]; update: UpdatePublication }) {
  const [selected, setSelected] = useState(items[0].id);
  const index = Math.max(0, items.findIndex(({ id }) => id === selected));
  const current = items[index];
  const left = items.length - index - 1;
  return (
    <div className="cmp-deck">
      <div className="cmp-ftabs" role="tablist" aria-label="Waiting for you">
        {items.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={item.id === current.id} className="cmp-ftab"
            data-selected={item.id === current.id || undefined} onClick={() => setSelected(item.id)}>
            <PlatformMark platform={item.platform} size={15} /><span>{draftLabels(item).tab}</span>
          </button>
        ))}
      </div>
      {left > 1 && <span aria-hidden="true" className="cmp-dlayer" data-depth="2" />}
      {left > 0 && <span aria-hidden="true" className="cmp-dlayer" data-depth="1" />}
      <DraftCard key={current.id} campaignId={campaignId} item={current} position={index + 1} total={items.length}
        update={update} onDone={() => setSelected(items[index + 1]?.id ?? items[0].id)} />
    </div>
  );
}

function DraftCard({ campaignId, item, position, total, update, onDone }: {
  campaignId: string; item: CampaignPublication; position: number; total: number; update: UpdatePublication; onDone: () => void;
}) {
  const router = useRouter();
  const [result, action, pending] = useActionState(update.bind(null, campaignId, item.id), {});
  const approved = Boolean(result.message) && !result.error;
  // Move on once per approval; the refresh it triggers re-renders this card with a new onDone.
  const handled = useRef(false);
  useEffect(() => {
    if (!approved || handled.current) return;
    handled.current = true;
    onDone();
    router.refresh();
  }, [approved, onDone, router]);
  const { title } = draftLabels(item);
  const review = approvalPath(campaignId, item.id);
  const when = item.scheduledAt ? `goes out ${new Date(item.scheduledAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "";
  return (
    <article className="cmp-dcard" aria-live="polite">
      <div className="cmp-dcard-head">
        <PlatformMark platform={item.platform} size={18} />
        <strong>{title}</strong>
        {when && <span>{when}</span>}
        <span className="cmp-dcard-pos">{position} of {total}</span>
      </div>
      <NativePreview item={item} />
      <div className="cmp-dcard-actions">
        {result.error && !pending && <p className="cmp-problem" role="alert">{result.error}</p>}
        <span className="cmp-dcard-buttons">
          <Cushion asChild tone="white" className="cmp-act"><Link href={review}><Pencil size={15} aria-hidden="true" />Edit</Link></Cushion>
          <Cushion asChild tone="white" className="cmp-act"><Link href={`${review}#approval-chat`}>Ask for changes</Link></Cushion>
          {item.accountChoice === "choose"
            ? <Cushion asChild tone="navy" className="cmp-act"><Link href={review}>Choose account</Link></Cushion>
            : (
              <form action={action}>
                <input type="hidden" name="operation" value="approve" />
                <input type="hidden" name="revision" value={item.revision} />
                <input type="hidden" name="schedule_version" value={item.scheduleVersion} />
                <input type="hidden" name="status" value={item.status} />
                <Cushion type="submit" tone="navy" className="cmp-act" disabled={pending || approved}>
                  <Check size={16} strokeWidth={2.6} aria-hidden="true" />{pending ? "Approving…" : "Approve"}
                </Cushion>
              </form>
            )}
        </span>
      </div>
    </article>
  );
}

function host(url: string) {
  return URL.parse(url)?.host.replace(/^www\./, "") ?? "";
}

/** The draft the way it will look where it's posted: the post it answers, then the reply, or the post itself. */
function NativePreview({ item }: { item: CampaignPublication }) {
  const { account, content, target, platform } = item;
  const name = account.displayName || account.handle || platformLogoName(platform);
  const media = content.media.find(({ kind, url }) => kind === "image" && url);
  return (
    <article className="cmp-native">
      {target && (
        <div className="cmp-native-target">
          <div className="cmp-native-meta">
            <PlatformMark platform={platform} size={18} />
            {target.author && <strong>{target.author}</strong>}
            {target.url && <a href={target.url} target="_blank" rel="noreferrer">{host(target.url)}</a>}
          </div>
          {target.text && <p>{target.text}</p>}
        </div>
      )}
      <div className="cmp-native-post" data-reply={target ? "" : undefined}>
        <span className="cmp-native-avatar" aria-hidden="true">
          {/* Account pictures come from the publishing platform. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {account.avatar ? <img src={account.avatar} alt="" referrerPolicy="no-referrer" /> : name.slice(0, 1).toUpperCase()}
        </span>
        <div>
          <span className="cmp-native-who"><strong>{name}</strong>{account.handle && account.displayName && <> · @{account.handle.replace(/^@/, "")}</>}
            {target ? " · your reply" : ""}</span>
          {content.title && <h3>{content.title}</h3>}
          <p>{content.text}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {media && <img className="cmp-native-media" src={media.url} alt={media.alt} referrerPolicy="no-referrer" />}
        </div>
      </div>
    </article>
  );
}

function platformLogoName(platform: string) {
  return platform ? platform[0].toUpperCase() + platform.slice(1) : "Post";
}

function CaughtUp() {
  return (
    <div className="cmp-caught ds-pop">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="ds-bob" src={objects.bottle.src ?? undefined} alt="" aria-hidden="true" />
      <div><strong>All caught up</strong><span>Drafts that need your approval show up here.</span></div>
    </div>
  );
}

/** The agents' recent work, newest first and grouped by day; older days fold away. */
function Activities({ campaignId, agents, onOpen }: { campaignId: string; agents: Record<string, string>; onOpen: (row: ActivityRow) => void }) {
  const state = useCampaignFeed<CampaignActivityIndex>(`/api/campaigns/${encodeURIComponent(campaignId)}/activity?offset=0`, 0);
  const days = state?.data ? activityDays(state.data.entries, agents) : [];
  return (
    <section className="cmp-activities" aria-labelledby="cmp-activities-h">
      <div className="cmp-section-head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={objects.market.src ?? undefined} alt="" aria-hidden="true" className="cmp-head-art" style={{ height: 30 }} />
        <h2 id="cmp-activities-h" className="cmp-h2" style={{ fontSize: 16 }}>Activities</h2>
        {state?.data && !state.error && <span className="cmp-live"><i className="ds-live" />Live</span>}
        <Link className="cmp-link" href={campaignPath(campaignId, "activity")}>See all activity</Link>
      </div>
      {!state && <p className="cmp-note" role="status">Loading activity…</p>}
      {state?.error && <p className="cmp-problem" role="status">{state.error}</p>}
      {state?.data && !days.length && <p className="cmp-note">The agents’ work shows up here once the campaign is running.</p>}
      {days.map((day, index) => index === 0 ? (
        <div key={day.label}>
          <div className="cmp-lgh">{day.label}</div>
          <ActivityLog rows={day.rows} onOpen={onOpen} />
        </div>
      ) : (
        <details key={day.label} className="cmp-lgrp">
          <summary className="cmp-lgh">{day.label}<span className="cmp-lgh-n">· {day.rows.length} {day.rows.length === 1 ? "activity" : "activities"}</span>
            <ChevronDown size={14} aria-hidden="true" /></summary>
          <ActivityLog rows={day.rows} onOpen={onOpen} />
        </details>
      ))}
    </section>
  );
}

function ActivityLog({ rows, onOpen }: { rows: ActivityRow[]; onOpen: (row: ActivityRow) => void }) {
  return (
    <ol className="cmp-log">
      {rows.map((row) => {
        const { entry, who, role, time, live, stuck, what } = row;
        const opens = entry.kind === "session";
        return (
          <li key={`${entry.kind}:${entry.profile}:${entry.ref}`} className="cmp-lrow" data-live={live || undefined}
            data-stuck={stuck || undefined} data-opens={opens || undefined}>
            {opens && <button type="button" className="cmp-lopen" onClick={() => onOpen(row)} aria-label={`Open the trace: ${who}, ${time}`} />}
            <span className="cmp-lt" data-now={live || undefined}>{time}</span>
            <span className="cmp-ring"><CrewAvatar role={role} size={32} title={who} /></span>
            <div className="cmp-lb">
              <span className="cmp-lh"><span className="cmp-who">{who}</span>{stuck && <span className="cmp-wchip" data-bad="">Stuck</span>}</span>
              <span className="cmp-what">{what}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** One session's trace: every thought and tool call, in order. */
export function Trace({ row, campaignId, onBack }: { row: ActivityRow; campaignId: string; onBack: () => void }) {
  const { entry, who, role, time, live, stuck, what } = row;
  return (
    <div className="cmp-trace">
      <div className="cmp-trace-nav">
        <button type="button" className="cmp-q" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />Overview</button>
        <span className="cmp-trace-crumb">Activities <span aria-hidden="true">/</span> <strong>{who}{time && `, ${time}`}</strong></span>
      </div>
      <article className="cmp-trace-card" aria-labelledby="cmp-trace-h">
        <div className="cmp-trace-top">
          <CrewAvatar role={role} size={44} title={who} />
          <div><span className="cmp-trace-who">{who}</span><h2 id="cmp-trace-h" className="cmp-h2">{what}</h2></div>
          {live ? <span className="cmp-live"><i className="ds-live" />Running</span>
            : stuck ? <span className="cmp-wchip" data-bad="">Stuck</span>
              : <span className="cmp-done"><Check size={14} strokeWidth={3} aria-hidden="true" />Done</span>}
        </div>
        <RunView path={`/api/campaigns/${encodeURIComponent(campaignId)}/activity`}
          fields={{ kind: entry.kind, profile: entry.profile, ref: entry.ref }} refresh={0} status={entry.status} />
      </article>
    </div>
  );
}
