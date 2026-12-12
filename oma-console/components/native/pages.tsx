/**
 * Drafts that are pages more than posts: a newsletter in an inbox, an article on the blog, a pin, a reply to a review,
 * a directory listing, a pull request, and the plain card for any other platform.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clock, Monitor, Smartphone, Sparkles, Star } from "lucide-react";

import { useNow } from "@/components/use-now";
import { MarkdownContent } from "@/components/workspace-document";
import { missedTime } from "@/lib/campaign-overview";
import { draftShape, personName } from "@/lib/draft-identity";
import { emailDocument, isHtmlEmail, plainWords } from "@/lib/email-html";
import { platformName } from "@/lib/publication-labels";
import { markdownText } from "@/lib/workspace-document";
import { PlatformMark } from "./mark";
import { Face, Folded, Media, OtherFace, Rich, Words, address, host, images, useAgo, who, type DraftEdit, type Item } from "./parts";

const markdown = (text: string) => <MarkdownContent className="np-prose" text={text} />;

/**
 * An HTML email, drawn as a mail app draws it and grown to its full height. Nothing in it runs: the sandbox allows no
 * scripts. It keeps the same origin only so its height can be read; clicks pass through to the editor around it.
 */
function EmailFrame({ html, phone }: { html: string; phone: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(480);
  const fit = useCallback(() => {
    const page = frame.current?.contentDocument?.documentElement;
    if (page) setHeight(Math.max(160, Math.ceil(page.getBoundingClientRect().height)));
  }, []);
  // A phone's narrow width makes the email longer.
  useEffect(() => { fit(); }, [phone, fit]);
  return <iframe ref={frame} className="np-email-html" title="The email" sandbox="allow-same-origin" referrerPolicy="no-referrer"
    srcDoc={emailDocument(html)} onLoad={fit} style={{ height }} />;
}

/** When it goes out, as the newsletter's chips say it. One whose time passed while it waited goes out once approved. */
function sendTime(item: Item, now: number | null) {
  const at = item.scheduledAt ? new Date(item.scheduledAt) : null;
  if (!at || Number.isNaN(at.getTime()) || (now !== null && missedTime(item, now) !== null)) return "When you approve it";
  return at.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function EmailLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const [phone, setPhone] = useState(false);
  const now = useNow();
  const { name } = who(item);
  const words = plainWords(item.content.text);
  const subject = item.content.title || words.slice(0, 80);
  const list = item.account.displayName || item.account.id;
  const html = isHtmlEmail(item.content.text);
  return <div className="np-mail-wrap">
    <div className="np-mail-chips">
      <span className="np-chip"><Clock size={14} aria-hidden="true" /><span suppressHydrationWarning>{sendTime(item, now)}</span></span>
      <span className="np-chip"><PlatformMark platform={item.platform} size={16} />via {platformName(item.platform)}</span>
      <span className="np-seg" role="group" aria-label="Preview size">
        <button type="button" aria-pressed={!phone} onClick={() => setPhone(false)}><Monitor size={14} aria-hidden="true" />Desktop</button>
        <button type="button" aria-pressed={phone} onClick={() => setPhone(true)}><Smartphone size={14} aria-hidden="true" />Phone</button>
      </span>
    </div>
    <div className="np-inbox" aria-label="How it shows up in an inbox">
      <div className="np-inbox-head"><strong>Inbox</strong> How it shows up</div>
      <div className="np-inbox-row" data-ours=""><span className="np-inbox-from">{name}</span>
        <span className="np-inbox-subject"><b>{subject}</b> – {words.slice(0, 90)}</span></div>
      <div className="np-inbox-row" aria-hidden="true"><i /><i /></div>
      <div className="np-inbox-row" aria-hidden="true"><i /><i /></div>
    </div>
    <article className="np np-email" data-phone={phone || undefined} aria-label="Preview as an email">
      <div className="np-email-frame">
        <header className="np-email-head">
          <Words className="np-email-subject" field="title" single value={item.content.title ?? ""} edit={edit} label="the subject"
            show={(title) => title} placeholder="Add a subject" />
          <span className="np-email-from"><Face item={item} size={20} /> {name}{list ? ` · to ${list}` : ""}</span>
        </header>
        <Words className={"np-email-body" + (html ? " np-email-body-html" : "")} value={item.content.text} edit={edit} label="the email"
          show={(text) => isHtmlEmail(text) ? <EmailFrame html={text} phone={phone} /> : markdown(text)} />
        <footer className="np-email-foot">You get this because you subscribed to {name}. <u>Unsubscribe</u></footer>
      </div>
    </article>
  </div>;
}

export function BlogLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const cover = images(item)[0];
  const words = markdownText(item.content.text).split(" ").filter(Boolean).length;
  const site = address(item.result?.url) || address(item.target?.url) || platformName(item.platform);
  const { name } = who(item);
  return (
    <article className="np np-blog" aria-label="Preview as a blog article">
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><i /><span>{site}</span></div>
      <div className="np-blog-site" aria-hidden="true"><strong>{host(item.target?.url) || name}</strong></div>
      <div className="np-blog-page">
        <Words className="np-blog-title" field="title" single value={item.content.title ?? ""} edit={edit} label="the title"
          show={(title) => title} placeholder="Add a title" />
        <span className="np-blog-byline"><Face item={item} size={32} /><span><b>{name}</b>
          {Math.max(1, Math.round(words / 230))} min read · {new Intl.NumberFormat("en").format(words)} words</span></span>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {cover && <img className="np-blog-cover" src={cover.url} alt={cover.alt} referrerPolicy="no-referrer" />}
        <Words className="np-blog-body" value={item.content.text} edit={edit} label="the article"
          show={(text) => edit ? markdown(text) : <Folded lines={9} label="Read the whole article">{markdown(text)}</Folded>} />
      </div>
    </article>
  );
}

export function ReviewReplyLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { target, content } = item;
  const { name } = who(item);
  const ago = useAgo(target?.postedAt, "long");
  const reviewer = target ? personName(item.platform, target) || "A customer" : "A customer";
  const stars = Math.min(5, Math.max(0, target?.stats?.score ?? 5));
  return <article className="np np-review" aria-label={`Preview on ${platformName(item.platform)}`}>
    {target && <div className="np-review-card">
      <span className="np-review-who"><OtherFace name={reviewer} avatar={target.avatar} size={36} /><strong>{reviewer}</strong></span>
      <span className="np-review-stars" aria-label={`${stars} of 5 stars`}>{Array.from({ length: 5 }, (_, index) =>
        <Star key={index} size={15} fill={index < stars ? "currentColor" : "none"} aria-hidden="true" />)}<span>{ago}</span></span>
      {target.text && <p className="np-review-text"><Rich text={target.text} mentions={false} /></p>}
    </div>}
    <div className="np-review-answer">
      <strong>Response from the owner</strong> <span>· {name}</span>
      <Words className="np-review-text" value={content.text} edit={edit} label="the reply" />
    </div>
  </article>;
}

export function PinterestLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const picture = images(item)[0];
  const { name } = who(item);
  return <article className="np np-pin" aria-label="Preview on Pinterest">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {picture ? <img className="np-pin-image" src={picture.url} alt={picture.alt} referrerPolicy="no-referrer" />
      : <div className="np-pin-image np-pin-empty">Pins need an image</div>}
    <div className="np-pin-side">
      <Words className="np-pin-title" field="title" single value={item.content.title ?? ""} edit={edit} label="the title"
        show={(title) => title} placeholder="Add a title" />
      <Words className="np-pin-text" value={item.content.text} edit={edit} label="the description" />
      <span className="np-pin-who"><Face item={item} size={32} /><b>{name}</b></span>
    </div>
  </article>;
}

export function GenericLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { name, handle } = who(item);
  const shape = draftShape(item);
  const them = item.target ? personName(item.platform, item.target) : "";
  return (
    <article className="np np-fd np-generic" aria-label={`Preview on ${platformName(item.platform)}`}>
      {item.target?.text && <div className="np-generic-them">
        <OtherFace name={them || "?"} avatar={item.target.avatar} size={32} />
        <div><strong>{them || "Original post"}</strong><p><Rich text={item.target.text} /></p></div>
      </div>}
      <div className="np-fd-post">
        <header className="np-fd-head">
          <Face item={item} size={40} />
          <div><strong>{name}</strong><span>{handle ? "@" + handle + " · " : ""}{platformName(item.platform)}</span></div>
          <Sparkles size={16} aria-hidden="true" className="np-fd-more" />
        </header>
        {(item.content.title || (edit && shape === "post")) && <Words className="np-fd-title" field="title" single
          value={item.content.title ?? ""} edit={edit} label="the title" show={(title) => title} placeholder="Add a title" />}
        <Words className="np-fd-text" value={item.content.text} edit={edit} label={item.target ? "the reply" : "the post"}
          show={(text) => <Folded lines={8}><Rich text={text} /></Folded>} />
        <Media item={item} className="np-fd-media" />
      </div>
    </article>
  );
}

export function ListingLook({ item }: { item: Item }) {
  const directory = platformName(item.platform);
  const name = item.content.title || host(item.target?.url) || "Your product";
  return (
    <article className="np np-listing" aria-label={`Preview on ${directory}`}>
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><i /><span>{directory}</span></div>
      <div className="np-listing-card">
        <span className="np-listing-logo" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
        <div className="np-listing-copy">
          <strong>{name}</strong>
          {item.target?.url && <span>{host(item.target.url)}</span>}
        </div>
        <span className="np-listing-tag">{item.kind === "product-launch" ? (item.launchDate ? `Launches ${item.launchDate}` : "Launch") : "Listing"}</span>
      </div>
      <Folded lines={6} label="Show everything sent" className="np-listing-text"><pre>{item.content.text}</pre></Folded>
      <Media item={item} />
    </article>
  );
}

export function PullRequestLook({ item }: { item: Item }) {
  const repository = item.account?.id || platformName(item.platform);
  return (
    <article className="np np-blog" aria-label="Preview as a GitHub pull request">
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><i /><span>{repository}</span></div>
      <div className="np-blog-page">
        <span className="np-blog-eyebrow">Pull request{item.target?.providerId ? ` into ${item.target.providerId}` : ""} · {repository}</span>
        {item.content.title && <h3 className="np-blog-title">{item.content.title}</h3>}
        <Folded lines={12} label="Show the whole change" className="np-blog-body">{markdown(item.content.text)}</Folded>
      </div>
    </article>
  );
}
