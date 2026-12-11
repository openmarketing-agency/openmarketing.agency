/**
 * The pieces every platform's look is built from: rich text coloured the platform's way, faces, media, folded copy,
 * and the words of a draft, which the draft editor lets the reviewer click and change in place.
 */

"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useNow } from "@/components/use-now";
import { platformName } from "@/lib/publication-labels";
import type { CampaignPublication } from "@/lib/server/agent-publications";

export type Item = CampaignPublication;
export type Target = NonNullable<Item["target"]>;
export type Stats = Target["stats"];
/** A post or comment by someone else: the target a reply answers, or the post that target is under. */
export type TheirPost = { title?: string; text: string; authorName: string; handle: string; avatar?: string; author?: string;
  url?: string; postedAt: string | null; stats: Stats };

/** The words a reviewer is changing in the draft editor; without it the look is read-only. */
export type DraftEdit = {
  setText: (text: string) => void;
  setTitle?: (title: string) => void;
};

export const linkPattern = /https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"]/g;

export function shortLink(url: string) {
  const bare = url.replace(/^https?:\/\/(www\.)?/, "");
  return bare.length > 32 ? bare.slice(0, 31) + "…" : bare;
}

/** Text with its links, mentions and hashtags coloured the way the platform colours them. */
export function Rich({ text, mentions = true }: { text: string; mentions?: boolean }) {
  const parts: ReactNode[] = [];
  const pattern = mentions ? /(https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"])|((?:^|(?<=\s))[@#][\p{L}\p{N}_]+)/gu : linkPattern;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    const value = match[0];
    parts.push(<span key={index} className="np-link">{value.startsWith("http") ? shortLink(value) : value}</span>);
    last = index + value.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** A page's address as a browser's bar shows it: no scheme, no "www.", no trailing slash. */
export function address(url: string | undefined) {
  const page = url ? URL.parse(url) : null;
  return page ? (page.host.replace(/^www\./, "") + page.pathname).replace(/\/$/, "") : "";
}

export function host(url: string | undefined) {
  return url ? URL.parse(url)?.host.replace(/^www\./, "") ?? "" : "";
}

/** Who posts: the brand's account name, its handle, and the first letter for a face when the platform gave no picture. */
export function who(item: Item) {
  const { account, platform } = item;
  const handle = account.handle.replace(/^@/, "");
  const name = account.displayName || handle || (item.accountChoice === "choose" ? "Your account" : platformName(platform));
  return { name, handle, avatar: account.avatar, initial: initialOf(name) };
}

export const initialOf = (name: string) => name.replace(/^[@#]|^u\//, "").trim().slice(0, 1).toUpperCase() || "·";

/** The brand's own face: its picture from the platform, or its first letter. */
export function Face({ item, size, square }: { item: Item; size: number; square?: boolean }) {
  const { avatar, initial } = who(item);
  return (
    <span className="np-face" data-square={square || undefined} style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
      aria-hidden="true">
      {/* Account pictures come from the publishing platform. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" /> : initial}
    </span>
  );
}

const tones = ["peach", "sky", "mint", "lilac", "sun", "sand"];

/** Someone else's face: their picture, or their first letter on a soft colour picked by their name. */
export function OtherFace({ name, avatar, size, square }: { name: string; avatar?: string; size: number; square?: boolean }) {
  const tone = tones[[...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % tones.length];
  return (
    <span className="np-face np-face-other" data-tone={tone} data-square={square || undefined}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" /> : initialOf(name)}
    </span>
  );
}

export function images(item: Item) {
  return item.content.media.filter(({ kind, url }) => kind === "image" && url);
}

/** The pictures and videos a reviewer can see, in the post's order. */
export function visuals(item: Item) {
  return item.content.media.filter(({ kind, url }) => (kind === "image" || kind === "video") && url);
}

/** One picture or video as it shows in the post; a video plays muted in place, as the feed plays it. */
export function Visual({ media, className }: { media: Item["content"]["media"][number]; className?: string }) {
  if (media.kind === "video") {
    return <video className={className} src={media.url} aria-label={media.alt || "Video"} controls muted loop playsInline preload="metadata" />;
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} src={media.url} alt={media.alt} referrerPolicy="no-referrer" />;
}

export function Media({ item, className, limit = 4 }: { item: Item; className?: string; limit?: number }) {
  const shown = visuals(item).slice(0, limit);
  const files = item.content.media.length - shown.length;
  if (!shown.length && !files) return null;
  return <>
    {shown.length > 0 && <div className={"np-media" + (className ? " " + className : "")} data-count={shown.length}>
      {shown.map((media) => <Visual key={media.assetId + media.url} media={media} />)}
    </div>}
    {files > 0 && <p className="np-files">{files} {files === 1 ? "attachment" : "attachments"} without a preview</p>}
  </>;
}

/** Long copy folds after a few lines, as the platform folds it, and opens in place. */
export function Folded({ children, lines, label = "more", className }: { children: ReactNode; lines: number; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const text = useRef<HTMLDivElement>(null);
  // Only copy the clamp actually cuts offers "more"; it is measured again whenever the box changes size.
  useEffect(() => {
    const box = text.current;
    if (!box || open) return;
    const measure = () => setCut(box.scrollHeight > box.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [open, children]);
  return <div className={"np-fold" + (className ? " " + className : "")}>
    <div ref={text} className="np-fold-text" data-open={open || undefined} style={{ WebkitLineClamp: open ? "unset" : lines }}>{children}</div>
    {!open && cut && <button type="button" className="np-fold-more" onClick={() => setOpen(true)}>{label}</button>}
  </div>;
}

export function Icon({ children, label }: { children: ReactNode; label?: string | number }) {
  return <span className="np-act">{children}{label !== undefined && label !== "" && <span>{label}</span>}</span>;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** A count as platforms print it: "86", "2.1K", "84K". */
export function count(value: number | undefined) {
  return value === undefined ? "" : compact.format(value);
}

/** How long ago someone posted, the platform's short way ("5h", "3d"), in the reader's browser; empty before that. */
export function useAgo(at: string | null | undefined, style: "short" | "long" = "short") {
  const now = useNow();
  const time = at ? Date.parse(at) : NaN;
  if (now === null || !Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.round((now - time) / 60_000));
  const long = style === "long";
  if (minutes < 1) return long ? "just now" : "now";
  if (minutes < 60) return long ? `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` : `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return long ? `${hours} ${hours === 1 ? "hour" : "hours"} ago` : `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return long ? `${days} ${days === 1 ? "day" : "days"} ago` : `${days}d`;
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * Words of the draft. Read-only, they show as the platform shows them. In the draft editor a click turns them into a
 * box with the same type, and every change goes back to the editor as it is typed.
 */
export function Words({ value, edit, field = "text", label, className, single, show, placeholder }: {
  value: string;
  edit?: DraftEdit;
  field?: "text" | "title";
  /** What the words are, for "Change the reply". */
  label: string;
  className?: string;
  /** A title: one line, and Enter finishes. */
  single?: boolean;
  show?: (value: string) => ReactNode;
  placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // The box grows with what it holds, so the post keeps its shape while it is changed.
  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    box.style.height = "0px";
    box.style.height = box.scrollHeight + "px";
  }, [editing, value]);
  const shown = value ? (show ? show(value) : <Rich text={value} />) : null;
  const set = field === "title" ? edit?.setTitle : edit?.setText;
  if (!edit || !set) return <div className={className}>{shown}</div>;
  const finish = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" || (single && event.key === "Enter")) {
      event.preventDefault();
      setEditing(false);
    }
  };
  if (editing) {
    return <textarea ref={area} className={(className ? className + " " : "") + "np-edit-area"} aria-label={`Change ${label}`}
      value={value} rows={1} autoFocus spellCheck onBlur={() => setEditing(false)} onKeyDown={finish}
      onChange={(event) => set(single ? event.target.value.replace(/\s*\n\s*/g, " ") : event.target.value)} />;
  }
  return <div className={(className ? className + " " : "") + "np-edit"} role="button" tabIndex={0} aria-label={`Change ${label}`}
    title="Click to change" onClick={() => setEditing(true)}
    onKeyDown={(event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      setEditing(true);
    }}>{shown ?? <span className="np-edit-empty">{placeholder ?? `Write ${label}`}</span>}</div>;
}
