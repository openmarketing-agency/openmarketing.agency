"use client";

/**
 * The components a team-lead reply in the Console can carry, drawn as on the OpenUI × Harbor board: a card with its
 * sources, headings, text, callouts, lists, sections, steps, tags and follow-up chips. The OMA blocks (what went out,
 * what goes out next, what waits for the person, the campaigns) take IDs and periods only and read the workspace
 * themselves, so their names, times and links are the workspace's own, never the model's. Media and quotes are in
 * `reply-media.tsx`. Their styles are in `reply-blocks.css`, which the chat loads.
 */

import {
  ArrowRight, CalendarDays, Check, ChevronDown, Clock, DollarSign, Eye, FileText, Flag, Globe, Hand, Heart, Image as Picture,
  Info, Lightbulb, Link2, Lock, Mail, MessageCircle, MousePointerClick, Rocket, Search, Star, Target, ThumbsUp, TrendingDown,
  TrendingUp, TriangleAlert, User, Users, Video, X, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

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
import { taskHref } from "@/lib/tasks";

type ReadResult = { ok: true; data: ReplyData } | { ok: false; message: string };
export type PublicationResult = { ok: true; data: Item } | { ok: false; message: string };

type ReplyBlocksValue = {
  /** Sends a follow-up as the person's next message. Absent while the chat can't send. */
  ask?: (text: string) => void;
  /** Reads one publication, with what Approvals shows of it. */
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  /** Asks for the workspace's data once for every block on screen; again after `version` changes. */
  request: () => void;
  data?: ReplyData;
  error?: string;
};

const ReplyBlocksContext = createContext<ReplyBlocksValue | null>(null);

/**
 * Gives the chat's replies their follow-up action and one shared read of the workspace. The read happens only when a
 * block asks for it, and again once `version` changes (a new reply came in); the last read stays on screen meanwhile.
 */
export function ReplyBlocksProvider({ ask, read, readPublication, version, children }: {
  ask?: (text: string) => void;
  read: () => Promise<ReadResult>;
  readPublication?: (campaign: string, id: string) => Promise<PublicationResult>;
  version: number;
  children?: ReactNode;
}) {
  const [result, setResult] = useState<{ version: number; data?: ReplyData; error?: string }>();
  const reading = useRef<number | null>(null);
  const request = useCallback(() => {
    if (reading.current === version || result?.version === version) return;
    reading.current = version;
    read()
      .then((answer) => setResult((last) => answer.ok
        ? { version, data: answer.data }
        : { version, data: last?.data, error: answer.message }))
      .catch(() => setResult((last) => ({ version, data: last?.data, error: "Couldn’t read your campaigns. Try again." })))
      .finally(() => { if (reading.current === version) reading.current = null; });
  }, [read, version, result?.version]);
  const value = useMemo(() => ({ ask, readPublication, request, data: result?.data, error: result?.error }), [ask, readPublication, request, result]);
  return <ReplyBlocksContext.Provider value={value}>{children}</ReplyBlocksContext.Provider>;
}

export function useReplyBlocks() {
  return useContext(ReplyBlocksContext);
}

function useReplyData() {
  const blocks = useContext(ReplyBlocksContext);
  const request = blocks?.request;
  useEffect(() => { request?.(); }, [request]);
  return blocks;
}

/* Layout and words: OpenUI's own components, as the board draws them. */

type Source = { url?: string; title: string; sourceName: string };

const safeLink = (value?: string) => {
  const url = URL.parse(value ?? "");
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
};

export function ReplyCard({ sources, children }: { sources?: Source[]; children: ReactNode }) {
  return <div className="rb-card">
    {children}
    {sources && sources.length > 0 && <div className="rb-sources">
      <span className="rb-eyebrow">Sources</span>
      <ol>{sources.map((source, index) => {
        const href = safeLink(source.url);
        const label = <><b>{index + 1}</b><span>{source.title}{source.sourceName && <em> · {source.sourceName}</em>}</span></>;
        return <li key={index}>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{label}</a> : <span>{label}</span>}</li>;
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
function OmaBlock({ label, blocks, rows, empty, more, ready = true, mayMiss }: {
  label: string;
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
    {shown.length ? <ul>{shown}</ul> : <p className="rb-note">{empty(data)}</p>}
    {mayMiss?.(data) && <p className="rb-note">Couldn’t read the publications of every campaign, so this may miss a few.</p>}
    {more && <Link className="rb-more" href={more.href}>{more.label}<ArrowRight size={14} strokeWidth={2.6} aria-hidden="true" /></Link>}
  </div>;
}

function PublicationRow({ item, line, action }: { item: ReplyPublication; line: string; action: { href: string; label: string; external?: boolean } }) {
  const video = youtubeId(item.url);
  return <li>
    {video
      // eslint-disable-next-line @next/next/no-img-element -- YouTube's own still, at its own address
      ? <span className="rb-mark" data-still=""><img src={youtubeStill(video)} alt="" loading="lazy" referrerPolicy="no-referrer" /></span>
      : <span className="rb-mark">{item.platform ? <PlatformMark platform={item.platform} size={18} /> : <i aria-hidden="true" />}</span>}
    <span className="rb-row-text"><strong>{item.title || "Untitled"}</strong><small>{line}</small></span>
    {action.external
      ? <a className="rb-row-go" href={action.href} target="_blank" rel="noopener noreferrer">{action.label}</a>
      : <Link className="rb-row-go" href={action.href}>{action.label}</Link>}
  </li>;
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
  return <OmaBlock label="Waiting for your OK" blocks={blocks} mayMiss={(data) => mayMiss(data, campaign)}
    rows={(data) => waitingForOk(data, campaign).slice(0, 6).map((item) =>
      <PublicationRow key={item.id} item={item} line={`${item.campaignName} · ${item.at ? "goes out " + when(item.at, now) : "no time yet"}`}
        action={{ href: approvalPath(item.campaignId, item.id), label: "Review" }} />)}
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
  return <OmaBlock label="Tasks that need you" blocks={blocks}
    rows={(data) => needsYou(data, campaign).slice(0, 6).map((task) => <li key={task.board + "/" + task.id}>
      <span className="rb-mark" data-tone="warning"><Hand size={17} strokeWidth={2.4} aria-hidden="true" /></span>
      <span className="rb-row-text"><strong>{task.title}</strong><small>{task.campaignName}</small></span>
      <Link className="rb-row-go" href={taskHref(undefined, { board: task.board, id: task.id })}>Open</Link>
    </li>)}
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
