"use client";

/**
 * The reply components that show things rather than say them: a video with its still, a preview the agents made, one
 * publication the way it looks where it goes out, a row of them, someone's quoted words, text to copy, and tabs of
 * alternatives. Pictures come only from the Console itself or from YouTube's stills for a video ID, never from an
 * address the model writes, as chat Markdown shows no pictures either.
 */

import { Check, Copy, ExternalLink, FileText, Play } from "lucide-react";
import Link from "next/link";
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from "react";

import { useReplyData, type PublicationResult } from "@/components/reply-blocks";
import { NativePreview } from "@/components/native-preview";
import { imageFile, videoFile } from "@/lib/asset-library";
import { approvalPath } from "@/lib/console-links";
import { reviewKind, youtubeId, youtubeStill } from "@/lib/reply-blocks";

/** Approvals' card for a publication that waits for the person, loaded when one shows. */
const PublicationReview = lazy(() => import("./reply-review").then((parts) => ({ default: parts.PublicationReview })));

const safeLink = (value?: string) => {
  const url = URL.parse(value ?? "");
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
};

/** A video: YouTube's still with a play mark, its title and a detail, opening the video in a new tab. */
export function ReplyVideo({ url, title, detail }: { url: string; title: string; detail?: string }) {
  const id = youtubeId(url);
  const href = safeLink(url);
  const text = <span className="rb-video-text"><strong>{title}</strong>{detail && <small>{detail}</small>}</span>;
  if (!href) return <div className="rb-video">{text}</div>;
  return <a className="rb-video" href={href} target="_blank" rel="noopener noreferrer">
    <span className="rb-still" data-empty={id ? undefined : ""}>
      {/* eslint-disable-next-line @next/next/no-img-element -- YouTube's own still, at its own address */}
      {id && <img src={youtubeStill(id)} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      <i aria-hidden="true"><Play size={16} strokeWidth={2.6} fill="currentColor" /></i>
    </span>
    {text}
  </a>;
}

/** Two to six videos or previews side by side. */
export function ReplyGallery({ children }: { children: ReactNode }) {
  return <div className="rb-gallery">{children}</div>;
}

type PreviewInfo = { title: string; src: string };

/** Something the agents made, from Assets, shown as itself: a picture, a video's first frame, or a page's title. */
export function AssetBlock({ campaign, name }: { campaign: string; name: string }) {
  const [state, setState] = useState<{ info?: PreviewInfo; failed?: boolean }>({});
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/previews/${encodeURIComponent(campaign)}/${encodeURIComponent(name)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const body = await response.json().catch(() => null) as Partial<PreviewInfo> | null;
        if (!response.ok || typeof body?.src !== "string" || !body.src.startsWith("/preview-files/")) throw new Error("unavailable");
        setState({ info: { title: body.title || name, src: body.src } });
      })
      .catch((error: unknown) => { if (!controller.signal.aborted) setState({ failed: Boolean(error) }); });
    return () => controller.abort();
  }, [campaign, name]);
  const { info, failed } = state;
  if (failed) return <p className="rb-note">Couldn’t show this preview. It may have been deleted.</p>;
  if (!info) return <div className="rb-asset" aria-busy="true"><span className="rb-still" data-empty="" /><span className="rb-video-text"><small>Loading…</small></span></div>;
  const path = info.src.split("?")[0];
  const text = <span className="rb-video-text"><strong>{info.title}</strong><small>Open the preview</small></span>;
  // The preview modal opens on any link to a preview, in place.
  const href = `/previews/${campaign}/${name}`;
  if (!imageFile.test(path) && !videoFile.test(path)) {
    return <Link className="rb-asset" data-kind="page" href={href}>
      <span className="rb-mark"><FileText size={18} strokeWidth={2.2} aria-hidden="true" /></span>{text}
    </Link>;
  }
  return <Link className="rb-asset" href={href}>
    <span className="rb-still">
      {/* eslint-disable-next-line @next/next/no-img-element -- a signed preview file of this Console */}
      {imageFile.test(path) ? <img src={info.src} alt={info.title} loading="lazy" />
        : <><video src={info.src} preload="metadata" muted playsInline /><i aria-hidden="true"><Play size={16} strokeWidth={2.6} fill="currentColor" /></i></>}
    </span>
    {text}
  </Link>;
}

const statusLabels: Record<string, { text: string; tone: string }> = {
  draft: { text: "Draft", tone: "plain" }, pending_approval: { text: "Waiting for your OK", tone: "busy" },
  approved: { text: "Scheduled", tone: "good" }, publishing: { text: "Going out", tone: "busy" },
  published: { text: "Live", tone: "good" }, failed: { text: "Didn’t go out", tone: "bad" },
};

/**
 * One publication, drawn the way it looks where it goes out, with its status and next step. One that waits for the
 * person gets Approvals' card instead, with Approve or what unblocks it; after they act, it reads the item again.
 */
export function PublicationBlock({ campaign, id }: { campaign: string; id: string }) {
  const blocks = useReplyData();
  const readPublication = blocks?.readPublication;
  const [result, setResult] = useState<PublicationResult>();
  const [done, setDone] = useState({ message: "", count: 0 });
  useEffect(() => {
    let current = true;
    readPublication?.(campaign, id)
      .then((answer) => { if (current) setResult(answer); })
      .catch(() => { if (current) setResult({ ok: false, message: "Couldn’t read this item. Try again." }); });
    return () => { current = false; };
  }, [readPublication, campaign, id, done.count]);
  if (!readPublication) return null;
  if (!result) return <div className="rb-post" aria-busy="true"><p className="rb-note">Loading…</p></div>;
  if (!result.ok) return <p className="rb-note" role="alert">{result.message}</p>;
  const item = result.data;
  const flash = done.message && <p className="rb-done" role="status"><Check size={15} strokeWidth={2.8} aria-hidden="true" />{done.message}</p>;
  if (reviewKind(item) !== "look") {
    const name = blocks?.data?.campaigns.find((known) => known.id === campaign)?.name ?? "";
    return <div className="rb-post" data-review="">
      {flash}
      <Suspense fallback={<p className="rb-note">Loading…</p>}>
        <PublicationReview campaign={campaign} campaignName={name} item={item}
          onDone={(message) => { setDone((last) => ({ message, count: last.count + 1 })); blocks?.refresh(); }} />
      </Suspense>
    </div>;
  }
  const status = statusLabels[item.status] ?? { text: item.status, tone: "plain" };
  const live = item.status === "published" ? safeLink(item.result?.url || undefined) : null;
  return <div className="rb-post">
    {flash}
    <div className="rb-post-bar">
      <span className="ds-status" data-tone={status.tone}><i aria-hidden="true" />{status.text}</span>
      {live
        ? <a className="rb-row-go" href={live} target="_blank" rel="noopener noreferrer">See it live<ExternalLink size={13} strokeWidth={2.6} aria-hidden="true" /></a>
        : <Link className="rb-row-go" href={approvalPath(campaign, id)}>{item.status === "pending_approval" ? "Review" : "Open"}</Link>}
    </div>
    <div className="rb-post-look"><NativePreview item={item} /></div>
  </div>;
}

/** Words someone else wrote, such as a comment or a review, with who wrote them and where. */
export function ReplyQuote({ text, author, source, url }: { text: string; author?: string; source?: string; url?: string }) {
  const href = safeLink(url);
  const where = [author, source].filter(Boolean).join(" · ");
  return <figure className="rb-quote">
    <blockquote>{text}</blockquote>
    {where && <figcaption>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{where}</a> : where}</figcaption>}
  </figure>;
}

/** Text to paste exactly, with a Copy button. */
export function ReplyCode({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return <div className="rb-code">
    <div className="rb-code-bar">
      <span>{language || "Text"}</span>
      <button type="button" onClick={() => void navigator.clipboard?.writeText(code).then(() => setCopied(true))}>
        {copied ? <Check size={14} strokeWidth={2.6} aria-hidden="true" /> : <Copy size={14} strokeWidth={2.4} aria-hidden="true" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
    <pre><code>{code}</code></pre>
  </div>;
}

/** Two to four alternatives side by side, one tab each. */
export function ReplyTabs({ tabs }: { tabs: { trigger: string; content: ReactNode }[] }) {
  const [shown, setShown] = useState(0);
  const base = useId();
  const current = Math.min(shown, Math.max(tabs.length - 1, 0));
  if (!tabs.length) return null;
  return <div className="rb-tabs">
    <div className="rb-tab-bar" role="tablist">
      {tabs.map((tab, index) => <button key={index} type="button" role="tab" id={`${base}-${index}`} aria-controls={`${base}-panel`}
        aria-selected={index === current} className={index === current ? "on" : undefined} onClick={() => setShown(index)}>{tab.trigger}</button>)}
    </div>
    <div className="rb-tab-panel" role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${current}`}>{tabs[current].content}</div>
  </div>;
}
