"use client";

/**
 * The components a team-lead reply in the Console can carry, drawn as on the OpenUI × Harbor board: a card with its
 * sources, headings, text, callouts, lists, sections, steps, tags and follow-up chips. The OMA blocks (what went out,
 * what goes out next, what waits for the person, the campaigns) take IDs and periods only and read the workspace
 * themselves, so their names, times and links are the workspace's own, never the model's. A draft that waits for the
 * person, and a task stopped on a question, open their Approvals card under their row, so they can act in the chat.
 * Media and quotes are in `reply-media.tsx`. Their styles are in `reply-blocks.css`, which the chat loads.
 */

import {
  ArrowRight, CalendarDays, Check, ChevronDown, Clock, DollarSign, Eye, FileText, Flag, Globe, Hand, Heart, Image as Picture,
  Info, Lightbulb, Link2, Lock, Mail, MessageCircle, MousePointerClick, Rocket, Search, Star, Target, ThumbsUp, TrendingDown,
  TrendingUp, TriangleAlert, User, Users, Video, X, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";

import { objects } from "@/components/design-system";
import { PlatformMark } from "@/components/native-preview";
import { useNow } from "@/components/use-now";
import { MarkdownContent } from "@/components/workspace-document";
import type { Item } from "@/components/native/parts";
import { approvalPath, approvalsPath, campaignPath } from "@/lib/console-links";
import {
  campaignWeek, comingUp, mayMiss, needsYou, waitingForOk, wentOut, youtubeId, youtubeStill,
  type NextPeriod, type PastPeriod, type ReplyCampaign, type ReplyData, type ReplyPublication,
} from "@/lib/reply-blocks";
import type { BlockedTask } from "@/lib/server/blocked-tasks";
import { taskHref } from "@/lib/tasks";

type ReadResult = { ok: true; data: ReplyData } | { ok: false; message: string };
export type PublicationResult = { ok: true; data: Item } | { ok: false; message: string };
export type TaskResult = { ok: true; data: BlockedTask } | { ok: false; message: string };

/** Approvals' cards, loaded when one opens. */
const PublicationReviewSlot = lazy(() => import("./reply-review").then((parts) => ({ default: parts.PublicationReviewSlot })));
const TaskReviewSlot = lazy(() => import("./reply-review").then((parts) => ({ default: parts.TaskReviewSlot })));

type ReplyBlocksValue = {
  /** Sends a follow-up as the person's next message. Absent while the chat can't send. */
  ask?: (text: string) => void;
  /** Reads one publication, with what Approvals shows of it. */
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  /** Reads one blocked task, with what Approvals shows of it. */
  readTask?: (board: string, id: string) => Promise<TaskResult>;
  /** Asks for the workspace's data once for every block on screen; again after `version` changes. */
  request: () => void;
  /** Reads the workspace again, after the person approved or answered something here. */
  refresh: () => void;
  data?: ReplyData;
  error?: string;
};

const ReplyBlocksContext = createContext<ReplyBlocksValue | null>(null);

/**
 * Gives the chat's replies their follow-up action and one shared read of the workspace. The read happens only when a
 * block asks for it, and again once `version` changes (a new reply came in); the last read stays on screen meanwhile.
 */
export function ReplyBlocksProvider({ ask, read, readPublication, readTask, version, children }: {
  ask?: (text: string) => void;
  read: () => Promise<ReadResult>;
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  readTask?: (board: string, id: string) => Promise<TaskResult>;
  version: number;
  children?: ReactNode;
}) {
  // A new reply, or an action taken here, asks for a fresh read.
  const [actions, setActions] = useState(0);
  const stamp = `${version}:${actions}`;
  const [result, setResult] = useState<{ stamp: string; data?: ReplyData; error?: string }>();
  const reading = useRef<string | null>(null);
  const request = useCallback(() => {
    if (reading.current === stamp || result?.stamp === stamp) return;
    reading.current = stamp;
    read()
      .then((answer) => setResult((last) => answer.ok
        ? { stamp, data: answer.data }
        : { stamp, data: last?.data, error: answer.message }))
      .catch(() => setResult((last) => ({ stamp, data: last?.data, error: "Couldn’t read your campaigns. Try again." })))
      .finally(() => { if (reading.current === stamp) reading.current = null; });
  }, [read, stamp, result?.stamp]);
  const refresh = useCallback(() => setActions((count) => count + 1), []);
  const value = useMemo(() => ({ ask, readPublication, readTask, request, refresh, data: result?.data, error: result?.error }),
    [ask, readPublication, readTask, request, refresh, result]);
  return <ReplyBlocksContext.Provider value={value}>{children}</ReplyBlocksContext.Provider>;
}

export function useReplyBlocks() {
  return useContext(ReplyBlocksContext);
}

/** The chat's blocks, and the one read of the workspace they share, asked for now. */
export function useReplyData() {
  const blocks = useContext(ReplyBlocksContext);
  const request = blocks?.request;
  useEffect(() => { request?.(); }, [request]);
  return blocks;
}

/* Layout and words: OpenUI's own components, as the board draws them. */

type Source = { url?: string; title: string; sourceName: string };

/** Where a source opens: a Console page (a path such as /brand/playbook) in this tab, or a web page in a new one. */
export function sourceLink(value?: string) {
  if (value && /^\/(?!\/)[\w\-/]*$/.test(value)) return { href: value, inside: true };
  const url = URL.parse(value ?? "");
  return url && (url.protocol === "https:" || url.protocol === "http:") ? { href: url.href, inside: false } : null;
}

export function ReplyCard({ sources, children }: { sources?: Source[]; children: ReactNode }) {
  return <div className="rb-card">
    {children}
    {sources && sources.length > 0 && <div className="rb-sources">
      <span className="rb-eyebrow">Sources</span>
      <ol>{sources.map((source, index) => {
        const link = sourceLink(source.url);
        const name = source.title + (source.sourceName ? " · " + source.sourceName : "");
        const label = <><b>{index + 1}</b><span>{source.title}{source.sourceName && <em> · {source.sourceName}</em>}</span></>;
        // A source with no page to open is a plain note, so it does not look like a button.
        return <li key={index}>{!link ? <span title={name}>{label}</span>
          : link.inside ? <Link href={link.href} title={name}>{label}</Link>
          : <a href={link.href} title={name} target="_blank" rel="noopener noreferrer">{label}</a>}</li>;
      })}</ol>
    </div>}
  </div>;
}

export function ReplyHeader({ title, subtitle }: { title?: string; subtitle?: string }) {
  if (!title && !subtitle) return null;
  return <div className="rb-header">{title && <h3>{title}</h3>}{subtitle && <p>{subtitle}</p>}</div>;
}

export function ReplyText({ text, size }: { text: string; size?: string }) {
  return <div className="rb-text" data-size={size ?? "default"}><MarkdownContent className="doc-chat" text={text} /></div>;
}

/** Each callout tone carries its own object, as on the board and in documents. */
const calloutObjects = {
  info: objects.lighthouse, success: objects.island, warning: objects.buoy, error: objects.lifebuoy, neutral: objects.bottle,
} as const;

export function ReplyCallout({ variant, title, description }: { variant: string; title: string; description: string }) {
  const tone = variant in calloutObjects ? variant as keyof typeof calloutObjects : "info";
  const art = calloutObjects[tone];
  return <div className="rb-callout" data-tone={tone}>
    {/* eslint-disable-next-line @next/next/no-img-element -- the design system's own object */}
    {art.src && <img src={art.src} alt="" aria-hidden="true" />}
    <div>{title && <strong>{title}</strong>}{description && <MarkdownContent className="doc-chat" text={description} />}</div>
  </div>;
}

/** The icons a list item can carry, each with the tone it is drawn in: good, bad and warning ones colour the ball. */
export const listIcons: Record<string, [LucideIcon, "good" | "bad" | "warning" | "plain"]> = {
  check: [Check, "good"], x: [X, "bad"], alert: [TriangleAlert, "warning"], info: [Info, "plain"],
  "trending-up": [TrendingUp, "good"], "trending-down": [TrendingDown, "bad"], target: [Target, "plain"], flag: [Flag, "plain"],
  clock: [Clock, "plain"], calendar: [CalendarDays, "plain"], users: [Users, "plain"], user: [User, "plain"],
  mail: [Mail, "plain"], message: [MessageCircle, "plain"], video: [Video, "plain"], image: [Picture, "plain"],
  doc: [FileText, "plain"], link: [Link2, "plain"], search: [Search, "plain"], globe: [Globe, "plain"],
  eye: [Eye, "plain"], click: [MousePointerClick, "plain"], "thumbs-up": [ThumbsUp, "plain"], heart: [Heart, "plain"],
  star: [Star, "plain"], money: [DollarSign, "plain"], idea: [Lightbulb, "plain"], launch: [Rocket, "plain"],
  hand: [Hand, "plain"], lock: [Lock, "plain"],
};

export function ReplyList({ items, variant }: { items: { title: string; subtitle?: string; icon?: string }[]; variant?: string }) {
  const numbered = variant === "number";
  return <ol className="rb-list" data-numbered={numbered || undefined}>
    {items.map((item, index) => {
      const [Icon, tone] = item.icon ? listIcons[item.icon] ?? [] : [];
      return <li key={index}>
        {numbered ? <b aria-hidden="true">{index + 1}</b>
          : Icon ? <span className="rb-icon" data-tone={tone} aria-hidden="true"><Icon size={16} strokeWidth={2.4} /></span>
          : <i aria-hidden="true" />}
        <span><strong>{item.title}</strong>{item.subtitle && <small>{item.subtitle}</small>}</span>
      </li>;
    })}
  </ol>;
}

export function ReplyFollowUps({ items }: { items: string[] }) {
  const ask = useContext(ReplyBlocksContext)?.ask;
  if (!items.length) return null;
  return <div className="rb-followups" role="group" aria-label="Suggested next messages">
    {items.map((text, index) => <button key={index} type="button" disabled={!ask} onClick={() => ask?.(text)}>
      {text}<ArrowRight size={15} strokeWidth={2.6} aria-hidden="true" />
    </button>)}
  </div>;
}

export function ReplySections({ sections, foldable }: { sections: { trigger: string; content: ReactNode }[]; foldable?: boolean }) {
  return <div className="rb-sections">
    {sections.map(({ trigger, content }, index) => foldable === false
      ? <section key={index} className="rb-section"><h4>{trigger}</h4><div>{content}</div></section>
      : <details key={index} className="rb-section" open={index === 0 || undefined}>
        <summary><span>{trigger}</span><i aria-hidden="true"><ChevronDown size={15} strokeWidth={2.6} /></i></summary>
        <div>{content}</div>
      </details>)}
  </div>;
}

export function ReplySteps({ items }: { items: { title: string; details: string }[] }) {
  return <ol className="rb-steps">
    {items.map((item, index) => <li key={index}>
      <b aria-hidden="true">{index + 1}</b>
      <div><strong>{item.title}</strong>{item.details && <MarkdownContent className="doc-chat" text={item.details} />}</div>
    </li>)}
  </ol>;
}

export function ReplyTags({ tags, size }: { tags: string[]; size?: string }) {
  return <ul className="rb-tags" data-size={size ?? "md"}>{tags.map((tag, index) => <li key={index}>{tag}</li>)}</ul>;
}

/* OMA blocks: the workspace's own facts, read in the browser. */

const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayTime = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function when(at: string | null, now: number | null) {
  if (!at) return "no time yet";
  const date = new Date(at);
  if (now !== null && new Date(now).toDateString() === date.toDateString()) return time.format(date);
  return dayTime.format(date);
}

function campaignName(data: ReplyData, campaign?: string) {
  return campaign ? data.campaigns.find(({ id }) => id === campaign)?.name : undefined;
}

/** The frame of an OMA block: its rows, its empty line, and a link to the page with the rest. */
function OmaBlock({ label, blocks, rows, empty, more, ready = true, mayMiss, done }: {
  label: string;
  /** What the person just did here, such as "Approved. It goes out at 09:00." */
  done?: string;
  /** False until the browser's clock is known: a period needs it. */
  ready?: boolean;
  /** For rows from the publication calendar: whether a campaign it couldn't read may be missing. */
  mayMiss?: (data: ReplyData) => boolean;
  blocks: ReplyBlocksValue | null;
  rows: (data: ReplyData) => ReactNode[];
  empty: (data: ReplyData) => string;
  more?: { href: string; label: string };
}) {
  if (!blocks) return null;
  const { data, error } = blocks;
  if (!data || !ready) {
    return <div className="rb-oma" role="group" aria-label={label} aria-busy={!error}>
      <h4 className="rb-eyebrow">{label}</h4>
      {error && !data ? <p className="rb-note" role="alert">{error}</p> : <p className="rb-note">Loading…</p>}
    </div>;
  }
  const shown = rows(data);
  return <div className="rb-oma" role="group" aria-label={label}>
    <h4 className="rb-eyebrow">{label}</h4>
    {done && <p className="rb-done" role="status"><Check size={15} strokeWidth={2.8} aria-hidden="true" />{done}</p>}
    {shown.length ? <ul>{shown}</ul> : <p className="rb-note">{empty(data)}</p>}
    {mayMiss?.(data) && <p className="rb-note">Couldn’t read the publications of every campaign, so this may miss a few.</p>}
    {more && <Link className="rb-more" href={more.href}>{more.label}<ArrowRight size={14} strokeWidth={2.6} aria-hidden="true" /></Link>}
  </div>;
}

type RowAction = { href: string; label: string; external?: boolean } | { label: string; open: boolean; toggle: () => void };

function PublicationRow({ item, line, action }: { item: ReplyPublication; line: string; action: RowAction }) {
  const video = youtubeId(item.url);
  return <li>
    {video
      // eslint-disable-next-line @next/next/no-img-element -- YouTube's own still, at its own address
      ? <span className="rb-mark" data-still=""><img src={youtubeStill(video)} alt="" loading="lazy" referrerPolicy="no-referrer" /></span>
      : <span className="rb-mark">{item.platform ? <PlatformMark platform={item.platform} size={18} /> : <i aria-hidden="true" />}</span>}
    <span className="rb-row-text"><strong>{item.title || "Untitled"}</strong><small>{line}</small></span>
    <RowGo action={action} />
  </li>;
}

function RowGo({ action }: { action: RowAction }) {
  if ("toggle" in action) {
    return <button type="button" className="rb-row-go" aria-expanded={action.open} onClick={action.toggle}>
      {action.open ? "Close" : action.label}<ChevronDown size={14} strokeWidth={2.6} aria-hidden="true" data-open={action.open || undefined} /></button>;
  }
  return action.external
    ? <a className="rb-row-go" href={action.href} target="_blank" rel="noopener noreferrer">{action.label}</a>
    : <Link className="rb-row-go" href={action.href}>{action.label}</Link>;
}

/** The row's card, under it: one open at a time in a block. */
function OpenCard({ children }: { children: ReactNode }) {
  return <li className="rb-open"><Suspense fallback={<p className="rb-note">Loading…</p>}>{children}</Suspense></li>;
}

/** Which row of a block has its card open, and what the person last did there. */
function useOpenRow(blocks: ReplyBlocksValue | null) {
  const [open, setOpen] = useState<string | null>(null);
  const [done, setDone] = useState("");
  const toggle = (key: string) => { setOpen((current) => current === key ? null : key); setDone(""); };
  const finish = (message: string) => { setOpen(null); setDone(message); blocks?.refresh(); };
  return { open, done, toggle, finish };
}

const pastWords: Record<PastPeriod, string> = { today: "today", yesterday: "yesterday", "last-7-days": "in the last 7 days" };
const nextWords: Record<NextPeriod, string> = { today: "later today", tomorrow: "tomorrow", "next-7-days": "in the next 7 days" };

export function WentOutBlock({ period, campaign }: { period: PastPeriod; campaign?: string }) {
  const blocks = useReplyData();
  const now = useNow();
  return <OmaBlock label={`What went out ${pastWords[period]}`} blocks={blocks} mayMiss={(data) => mayMiss(data, campaign)}
    ready={now !== null} rows={(data) => wentOut(data, period, new Date(now ?? 0), campaign).map((item) =>
      <PublicationRow key={item.id} item={item} line={`${item.campaignName} · ${when(item.at, now)}`}
        action={item.url ? { href: item.url, label: "See it live", external: true } : { href: approvalPath(item.campaignId, item.id), label: "Open" }} />)}
    empty={(data) => `Nothing went out ${pastWords[period]}${campaignName(data, campaign) ? " for " + campaignName(data, campaign) : ""}.`}
    more={{ href: "/calendar", label: "See them in Calendar" }} />;
}

export function ComingUpBlock({ period, campaign }: { period: NextPeriod; campaign?: string }) {
  const blocks = useReplyData();
  const now = useNow();
  return <OmaBlock label={`What goes out ${nextWords[period]}`} blocks={blocks} mayMiss={(data) => mayMiss(data, campaign)}
    ready={now !== null} rows={(data) => comingUp(data, period, new Date(now ?? 0), campaign).map((item) =>
      <PublicationRow key={item.id} item={item} line={`${item.campaignName} · ${when(item.at, now)}`}
        action={{ href: approvalPath(item.campaignId, item.id), label: "Open" }} />)}
    empty={(data) => `Nothing is set to go out ${nextWords[period]}${campaignName(data, campaign) ? " for " + campaignName(data, campaign) : ""}.`}
    more={{ href: "/calendar", label: "See the Calendar" }} />;
}

export function WaitingBlock({ campaign }: { campaign?: string }) {
  const blocks = useReplyData();
  const now = useNow();
  const row = useOpenRow(blocks);
  const read = blocks?.readPublication;
  return <OmaBlock label="Waiting for your OK" blocks={blocks} mayMiss={(data) => mayMiss(data, campaign)} done={row.done}
    rows={(data) => waitingForOk(data, campaign).slice(0, 6).flatMap((item) => {
      const key = item.campaignId + "/" + item.id;
      const line = `${item.campaignName} · ${item.at ? "goes out " + when(item.at, now) : "no time yet"}`;
      // Without a reader, as outside the chat, Review opens the draft in Approvals.
      const action: RowAction = read ? { label: "Review", open: row.open === key, toggle: () => row.toggle(key) }
        : { href: approvalPath(item.campaignId, item.id), label: "Review" };
      return [<PublicationRow key={key} item={item} line={line} action={action} />,
        ...(read && row.open === key ? [<OpenCard key={key + ":card"}>
          <PublicationReviewSlot campaign={item.campaignId} campaignName={item.campaignName} id={item.id} read={read} onDone={row.finish} />
        </OpenCard>] : [])];
    })}
    empty={() => "Nothing is waiting for your OK."}
    more={{ href: approvalsPath(campaign), label: "Review all in Approvals" }} />;
}

const stateLabels: Record<ReplyCampaign["state"], { text: string; tone: string }> = {
  "setting-up": { text: "Setting up", tone: "busy" },
  ready: { text: "Paused", tone: "plain" },
  running: { text: "Running", tone: "good" },
  stopping: { text: "Pausing", tone: "busy" },
};

export function CampaignsBlock() {
  const blocks = useReplyData();
  return <OmaBlock label="Your campaigns" blocks={blocks}
    rows={(data) => [...data.campaigns]
      .sort((a, b) => Number(b.state === "running") - Number(a.state === "running"))
      .map((campaign) => <li key={campaign.id} className="rb-campaign">
        <span className="rb-row-text"><strong>{campaign.name}</strong></span>
        <span className="ds-status" data-tone={stateLabels[campaign.state].tone}><i aria-hidden="true" />{stateLabels[campaign.state].text}</span>
        <Link className="rb-row-go" href={campaignPath(campaign.id)} aria-label={`Open ${campaign.name}`}>Open</Link>
      </li>)}
    empty={() => "There are no campaigns yet."} />;
}

export function NeedsYouBlock({ campaign }: { campaign?: string }) {
  const blocks = useReplyData();
  const row = useOpenRow(blocks);
  const read = blocks?.readTask;
  return <OmaBlock label="Tasks that need you" blocks={blocks} done={row.done}
    rows={(data) => needsYou(data, campaign).slice(0, 6).flatMap((task) => {
      const key = task.board + "/" + task.id;
      // A blocked task is answered in its card; one in review or failed opens on Tasks.
      const action: RowAction = read && task.blocked ? { label: "Answer", open: row.open === key, toggle: () => row.toggle(key) }
        : { href: taskHref(undefined, { board: task.board, id: task.id }), label: "Open" };
      return [<li key={key}>
        <span className="rb-mark" data-tone="warning"><Hand size={17} strokeWidth={2.4} aria-hidden="true" /></span>
        <span className="rb-row-text"><strong>{task.title}</strong><small>{task.campaignName}</small></span>
        <RowGo action={action} />
      </li>, ...(read && row.open === key ? [<OpenCard key={key + ":card"}>
        <TaskReviewSlot board={task.board} id={task.id} read={read} onDone={row.finish} />
      </OpenCard>] : [])];
    })}
    empty={(data) => data.tasks === null ? "Couldn’t read your tasks. Try again in a moment." : "No task needs you right now."}
    more={{ href: "/tasks", label: "See all tasks" }} />;
}

export function CampaignBlock({ campaign }: { campaign: string }) {
  const blocks = useReplyData();
  const now = useNow();
  const found = blocks?.data?.campaigns.find(({ id }) => id === campaign);
  return <OmaBlock label={found?.name ?? "Campaign"} blocks={blocks} ready={now !== null}
    rows={(data) => {
      if (!found) return [];
      const week = campaignWeek(data, campaign, new Date(now ?? 0));
      const state = stateLabels[found.state];
      return [
        <li key="state" className="rb-fact">
          <span className="rb-row-text"><small>Status</small></span>
          <span className="ds-status" data-tone={state.tone}><i aria-hidden="true" />{state.text}</span>
        </li>,
        <li key="went" className="rb-fact">
          <span className="rb-row-text"><small>Went out in the last 7 days</small>
            <strong>{week.wentOut === 1 ? "1 item" : `${week.wentOut} items`}</strong></span>
        </li>,
        <li key="next" className="rb-fact">
          <span className="rb-row-text"><small>Goes out next</small>
            <strong>{week.next ? `${week.next.title || "Untitled"} · ${when(week.next.at, now)}` : "Nothing set for the next 7 days"}</strong></span>
        </li>,
        <li key="waiting" className="rb-fact">
          <span className="rb-row-text"><small>Waiting for you</small>
            <strong>{week.waiting === 0 ? "Nothing" : week.waiting === 1 ? "1 item" : `${week.waiting} items`}</strong></span>
          {week.waiting > 0 && <Link className="rb-row-go" href={approvalsPath(campaign)}>Review</Link>}
        </li>,
      ];
    }}
    empty={() => "This campaign isn’t in your workspace."}
    more={found ? { href: campaignPath(campaign), label: `Open ${found.name}` } : undefined} />;
}
