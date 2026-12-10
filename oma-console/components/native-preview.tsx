/**
 * A draft drawn the way its platform shows it: a post on X, a comment in its Reddit thread, a LinkedIn or Facebook
 * update, an Instagram post, a Discord or Slack message, an email, a blog article, a directory listing, or a product
 * launch drawn as its board's own submission form.
 */

"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowBigDown, ArrowBigUp, BarChart2, Bookmark, Camera, Earth, Globe, Hash, Heart, Mail, MessageCircle,
  MoreHorizontal, Repeat2, Send, Share2, Sparkles, ThumbsUp,
} from "lucide-react";

import { logos } from "@/components/design-system";
import { LaunchPreview } from "@/components/launch-preview";
import { platformName } from "@/lib/publication-labels";
import { markdownText } from "@/lib/workspace-document";
import { MarkdownContent } from "@/components/workspace-document";
import type { CampaignPublication } from "@/lib/server/agent-publications";

type Item = CampaignPublication;

const blogs = new Set(["wordpress", "ghost", "webflow"]);
const emails = new Set(["email", "listmonk"]);
const submissions = new Set(["directory-listing", "product-launch"]);

/** Platforms without a logo in the kit get a tile in their own colour, never a made-up logo. */
const tiles: Record<string, { glyph: ReactNode; tone: string }> = {
  instagram: { glyph: <Camera strokeWidth={2.4} />, tone: "instagram" },
  facebook: { glyph: <span className="np-tile-letter">f</span>, tone: "facebook" },
  slack: { glyph: <Hash strokeWidth={2.6} />, tone: "slack" },
  email: { glyph: <Mail strokeWidth={2.4} />, tone: "email" },
};

function logoSrc(platform: string) {
  const key = platform === "twitter" ? "x" : platform;
  return (logos as Record<string, { src: string | null } | undefined>)[key]?.src ?? undefined;
}

/** A platform's mark: its logo from the kit, its coloured tile, or a sparkle for anything else (directories). */
export function PlatformMark({ platform, size = 18, className }: { platform: string; size?: number; className?: string }) {
  const src = logoSrc(platform);
  // Logos are static files from public/; next/image adds nothing at this size.
  // eslint-disable-next-line @next/next/no-img-element
  if (src) return <img src={src} alt="" aria-hidden="true" className={"np-mark" + (className ? " " + className : "")} style={{ height: size }} />;
  const tile = tiles[platform];
  if (tile) return <span aria-hidden="true" className={"np-tile" + (className ? " " + className : "")} data-tone={tile.tone}
    style={{ width: size, height: size }}>{tile.glyph}</span>;
  return <Globe aria-hidden="true" size={size} className={"np-mark np-mark-any" + (className ? " " + className : "")} />;
}

/** How long a post may be on its platform, counted the platform's way; X counts every link as 23. */
const limits: Record<string, number> = { x: 280, twitter: 280, linkedin: 3000, instagram: 2200, threads: 500, bluesky: 300,
  discord: 2000, reddit: 10000, facebook: 63206 };
const linkPattern = /https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"]/g;

export function characterBudget({ platform, kind, content }: Pick<Item, "platform" | "kind" | "content">) {
  const limit = submissions.has(kind) ? undefined : limits[platform];
  if (!limit) return undefined;
  const text = content.text;
  const used = platform === "x" || platform === "twitter"
    ? [...text.replace(linkPattern, "")].length + (text.match(linkPattern)?.length ?? 0) * 23
    : [...text].length;
  return { used, limit, over: used > limit };
}

/** Text with its links, mentions and hashtags coloured the way the platform colours them. */
function Rich({ text, mentions = true }: { text: string; mentions?: boolean }) {
  const parts: ReactNode[] = [];
  const pattern = mentions ? /(https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"])|((?:^|(?<=\s))[@#][\p{L}\p{N}_]+)/gu : linkPattern;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    const value = match[0];
    const shown = value.startsWith("http") ? shortLink(value) : value;
    parts.push(<span key={index} className="np-link">{shown}</span>);
    last = index + value.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function shortLink(url: string) {
  const bare = url.replace(/^https?:\/\/(www\.)?/, "");
  return bare.length > 32 ? bare.slice(0, 31) + "…" : bare;
}

/** A page's address as a browser's bar shows it: no scheme, no "www.", no trailing slash. */
function address(url: string | undefined) {
  const page = url ? URL.parse(url) : null;
  return page ? (page.host.replace(/^www\./, "") + page.pathname).replace(/\/$/, "") : "";
}

function host(url: string | undefined) {
  return url ? URL.parse(url)?.host.replace(/^www\./, "") ?? "" : "";
}

/** Who posts: the account's name, its handle, and the first letter for a face when the platform gave no picture. */
function who(item: Item) {
  const { account, platform } = item;
  const handle = account.handle.replace(/^@/, "");
  const name = account.displayName || handle || (item.accountChoice === "choose" ? "Your account" : platformName(platform));
  return { name, handle, avatar: account.avatar, initial: name.trim().slice(0, 1).toUpperCase() || "·" };
}

function Face({ item, size, square }: { item: Item; size: number; square?: boolean }) {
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

function images(item: Item) {
  return item.content.media.filter(({ kind, url }) => kind === "image" && url);
}

function Media({ item, className }: { item: Item; className?: string }) {
  const shown = images(item).slice(0, 4);
  const files = item.content.media.length - shown.length;
  if (!shown.length && !files) return null;
  return <>
    {shown.length > 0 && <div className={"np-media" + (className ? " " + className : "")} data-count={shown.length}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shown.map(({ url, alt, assetId }) => <img key={assetId + url} src={url} alt={alt} referrerPolicy="no-referrer" />)}
    </div>}
    {files > 0 && <p className="np-files">{files} {files === 1 ? "attachment" : "attachments"} without a preview</p>}
  </>;
}

/** Long copy folds after a few lines, as the platform folds it, and opens in place. */
function Folded({ children, lines, label = "more", className }: { children: ReactNode; lines: number; label?: string; className?: string }) {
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

function Icon({ children, label }: { children: ReactNode; label?: string | number }) {
  return <span className="np-act">{children}{label !== undefined && label !== "" && <span>{label}</span>}</span>;
}

function XPreview({ item }: { item: Item }) {
  const { name, handle } = who(item);
  const { target, content } = item;
  return (
    <article className="np np-x" aria-label="Preview on X">
      {target && (
        <div className="np-x-row" data-parent="">
          <span className="np-x-rail"><span className="np-face np-face-blank" style={{ width: 40, height: 40 }} aria-hidden="true" /><i /></span>
          <div className="np-x-body">
            <div className="np-x-who"><strong>{target.author || "Original post"}</strong></div>
            {target.text && <p className="np-x-text"><Rich text={target.text} /></p>}
          </div>
        </div>
      )}
      <div className="np-x-row">
        <Face item={item} size={40} />
        <div className="np-x-body">
          <div className="np-x-who"><strong>{name}</strong>{handle && <span> @{handle}</span>}{(target || item.status === "pending_approval") && <span> · {target ? "your reply" : "now"}</span>}</div>
          {target?.author && <span className="np-x-replying">Replying to <span className="np-link">{target.author.startsWith("@") ? target.author : "@" + target.author}</span></span>}
          {content.text && <p className="np-x-text"><Rich text={content.text} /></p>}
          <Media item={item} className="np-x-media" />
          <div className="np-x-acts" aria-hidden="true">
            <Icon><MessageCircle size={15} /></Icon><Icon><Repeat2 size={15} /></Icon><Icon><Heart size={15} /></Icon><Icon><BarChart2 size={15} /></Icon>
          </div>
        </div>
      </div>
    </article>
  );
}

function subreddit(url: string | undefined) {
  return /\/r\/([A-Za-z0-9_]+)/.exec(url ?? "")?.[1];
}

function RedditPreview({ item }: { item: Item }) {
  const { handle, name } = who(item);
  const { target, content } = item;
  const community = subreddit(target?.url);
  const user = "u/" + (handle || name).replace(/^u\//, "");
  const RedditMark = <PlatformMark platform="reddit" size={20} />;
  if (!target) {
    return (
      <article className="np np-reddit" aria-label="Preview on Reddit">
        <div className="np-reddit-post">
          <div className="np-reddit-meta">{RedditMark}<strong>{community ? "r/" + community : "Your post"}</strong><span>· now · {user}</span></div>
          {content.title && <h3>{content.title}</h3>}
          <p className="np-reddit-text"><Rich text={content.text} mentions={false} /></p>
          <Media item={item} />
          <RedditActs vote />
        </div>
      </article>
    );
  }
  return (
    <article className="np np-reddit" aria-label="Preview on Reddit">
      <div className="np-reddit-post">
        <div className="np-reddit-meta">{RedditMark}<strong>{community ? "r/" + community : "Thread"}</strong>
          {target.author && <span>· {target.author.startsWith("u/") ? target.author : "u/" + target.author}</span>}</div>
        {target.text && <Folded lines={4} label="Read the whole post"><p className="np-reddit-thread">{target.text}</p></Folded>}
      </div>
      <div className="np-reddit-reply">
        <span className="np-reddit-rail"><Face item={item} size={32} /><i /></span>
        <div className="np-reddit-body">
          <span className="np-reddit-who"><strong>{user}</strong> · your reply</span>
          <p className="np-reddit-text"><Rich text={content.text} mentions={false} /></p>
          <Media item={item} />
          <RedditActs />
        </div>
      </div>
    </article>
  );
}

function RedditActs({ vote }: { vote?: boolean }) {
  return <div className="np-reddit-acts" aria-hidden="true">
    <span><ArrowBigUp size={14} />Vote{vote && <ArrowBigDown size={14} />}</span>
    <span><MessageCircle size={13} />Reply</span>
    <span><Share2 size={13} />Share</span>
  </div>;
}

function LinkedInPreview({ item }: { item: Item }) {
  const { name } = who(item);
  return (
    <article className="np np-feed np-linkedin" aria-label="Preview on LinkedIn">
      <header className="np-feed-head">
        <Face item={item} size={48} square={!item.account.avatar} />
        <div><strong>{name}</strong><span>Now · <Earth size={12} aria-hidden="true" /></span></div>
        <MoreHorizontal size={18} aria-hidden="true" className="np-feed-more" />
      </header>
      {item.target && <p className="np-feed-context">Commenting on {item.target.author || "a post"}</p>}
      <Folded lines={3} label="…more" className="np-feed-text"><Rich text={item.content.text} /></Folded>
      <Media item={item} className="np-feed-media" />
      <footer className="np-feed-acts" aria-hidden="true">
        <Icon label="Like"><ThumbsUp size={16} /></Icon><Icon label="Comment"><MessageCircle size={16} /></Icon>
        <Icon label="Repost"><Repeat2 size={16} /></Icon><Icon label="Send"><Send size={16} /></Icon>
      </footer>
    </article>
  );
}

function FacebookPreview({ item }: { item: Item }) {
  const { name } = who(item);
  return (
    <article className="np np-feed np-facebook" aria-label="Preview on Facebook">
      <header className="np-feed-head">
        <Face item={item} size={40} />
        <div><strong>{name}</strong><span>Just now · <Earth size={12} aria-hidden="true" /></span></div>
        <MoreHorizontal size={18} aria-hidden="true" className="np-feed-more" />
      </header>
      <Folded lines={5} label="See more" className="np-feed-text"><Rich text={item.content.text} /></Folded>
      <Media item={item} className="np-feed-media" />
      <footer className="np-feed-acts" aria-hidden="true">
        <Icon label="Like"><ThumbsUp size={16} /></Icon><Icon label="Comment"><MessageCircle size={16} /></Icon>
        <Icon label="Share"><Share2 size={16} /></Icon>
      </footer>
    </article>
  );
}

function InstagramPreview({ item }: { item: Item }) {
  const { name, handle } = who(item);
  const picture = images(item)[0];
  const user = handle || name;
  return (
    <article className="np np-instagram" aria-label="Preview on Instagram">
      <header className="np-ig-head">
        <span className="np-ig-ring"><Face item={item} size={32} /></span>
        <strong>{user}</strong>
        <MoreHorizontal size={18} aria-hidden="true" className="np-feed-more" />
      </header>
      {picture
        // eslint-disable-next-line @next/next/no-img-element
        ? <img className="np-ig-photo" src={picture.url} alt={picture.alt} referrerPolicy="no-referrer" />
        : <div className="np-ig-photo np-ig-empty"><Camera size={28} aria-hidden="true" /><span>
          {item.content.media.length ? "The image has no preview yet" : "Instagram posts need an image"}</span></div>}
      <div className="np-ig-acts" aria-hidden="true">
        <Heart size={22} /><MessageCircle size={22} /><Send size={22} /><Bookmark size={22} className="np-ig-save" />
      </div>
      <Folded lines={2} label="more" className="np-ig-caption"><strong>{user}</strong> <Rich text={item.content.text} /></Folded>
    </article>
  );
}

function ChatPreview({ item, app }: { item: Item; app: "discord" | "slack" }) {
  const { name } = who(item);
  return (
    <article className={"np np-chat np-" + app} aria-label={`Preview on ${app === "discord" ? "Discord" : "Slack"}`}>
      {item.target?.text && <div className="np-chat-quote"><strong>{item.target.author || "Message"}</strong> {item.target.text}</div>}
      <div className="np-chat-row">
        <Face item={item} size={app === "discord" ? 40 : 36} square={app === "slack"} />
        <div className="np-chat-body">
          <div className="np-chat-who"><strong>{name}</strong><span>{app === "discord" ? "Today" : "now"}</span></div>
          <div className="np-chat-text"><Rich text={item.content.text} /></div>
          <Media item={item} />
        </div>
      </div>
    </article>
  );
}

function EmailPreview({ item }: { item: Item }) {
  const { name, handle } = who(item);
  const subject = item.content.title || markdownText(item.content.text).slice(0, 80);
  return (
    <article className="np np-email" aria-label="Preview as an email">
      <header className="np-email-head">
        <Face item={item} size={36} />
        <div><strong>{name}</strong>{handle && <span>{handle}</span>}</div>
        <span className="np-email-when">now</span>
      </header>
      <h3 className="np-email-subject">{subject}</h3>
      <Folded lines={14} label="Show the whole email" className="np-email-body">
        <MarkdownContent className="np-prose" text={item.content.text} />
      </Folded>
    </article>
  );
}

function BlogPreview({ item }: { item: Item }) {
  const cover = images(item)[0];
  const words = markdownText(item.content.text).split(" ").filter(Boolean).length;
  const site = address(item.result?.url) || address(item.target?.url) || platformName(item.platform);
  return (
    <article className="np np-blog" aria-label="Preview as a blog article">
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><span>{site}</span></div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {cover && <img className="np-blog-cover" src={cover.url} alt={cover.alt} referrerPolicy="no-referrer" />}
      <div className="np-blog-page">
        <span className="np-blog-eyebrow">{platformName(item.platform)} · {Math.max(1, Math.round(words / 230))} min read</span>
        {item.content.title && <h3>{item.content.title}</h3>}
        <Folded lines={9} label="Read the whole article" className="np-blog-body">
          <MarkdownContent className="np-prose" text={item.content.text} />
        </Folded>
        <span className="np-blog-foot">{new Intl.NumberFormat("en").format(words)} words</span>
      </div>
    </article>
  );
}

function ListingPreview({ item }: { item: Item }) {
  const directory = platformName(item.platform);
  const name = item.content.title || host(item.target?.url) || "Your product";
  return (
    <article className="np np-listing" aria-label={`Preview on ${directory}`}>
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><span>{directory}</span></div>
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

function GenericPreview({ item }: { item: Item }) {
  const { name, handle } = who(item);
  return (
    <article className="np np-feed" aria-label={`Preview on ${platformName(item.platform)}`}>
      <header className="np-feed-head">
        <Face item={item} size={40} />
        <div><strong>{name}</strong><span>{handle ? "@" + handle + " · " : ""}{platformName(item.platform)}</span></div>
        <Sparkles size={16} aria-hidden="true" className="np-feed-more" />
      </header>
      {item.target?.text && <p className="np-feed-context">{item.target.author ? item.target.author + ": " : ""}{item.target.text}</p>}
      {item.content.title && <h3 className="np-feed-title">{item.content.title}</h3>}
      <Folded lines={8} className="np-feed-text"><Rich text={item.content.text} /></Folded>
      <Media item={item} className="np-feed-media" />
    </article>
  );
}

function PullRequestPreview({ item }: { item: Item }) {
  const repository = item.account?.id || platformName(item.platform);
  return (
    <article className="np np-blog" aria-label="Preview as a GitHub pull request">
      <div className="np-blog-bar" aria-hidden="true"><i /><i /><span>{repository}</span></div>
      <div className="np-blog-page">
        <span className="np-blog-eyebrow">Pull request{item.target?.providerId ? ` into ${item.target.providerId}` : ""} · {repository}</span>
        {item.content.title && <h3>{item.content.title}</h3>}
        <Folded lines={12} label="Show the whole change" className="np-blog-body">
          <MarkdownContent className="np-prose" text={item.content.text} />
        </Folded>
      </div>
    </article>
  );
}

const previews: Record<string, (props: { item: Item }) => ReactNode> = {
  x: XPreview, twitter: XPreview, reddit: RedditPreview, linkedin: LinkedInPreview, facebook: FacebookPreview,
  instagram: InstagramPreview, discord: (props) => <ChatPreview {...props} app="discord" />,
  slack: (props) => <ChatPreview {...props} app="slack" />,
};

/** Which look a draft gets, so a page can say "Preview on LinkedIn" or fall back to the exact text. */
export function previewKind({ platform, kind }: Pick<Item, "platform" | "kind">) {
  if (submissions.has(kind)) return "listing";
  if (kind === "pull-request") return "pull-request";
  if (emails.has(platform)) return "email";
  if (blogs.has(platform)) return "blog";
  return previews[platform] ? platform : "generic";
}

/** The draft the way it will look where it goes out. */
export function NativePreview({ item }: { item: Item }) {
  const kind = previewKind(item);
  if (item.kind === "product-launch") return <LaunchPreview item={item} />;
  if (kind === "listing") return <ListingPreview item={item} />;
  if (kind === "pull-request") return <PullRequestPreview item={item} />;
  if (kind === "email") return <EmailPreview item={item} />;
  if (kind === "blog") return <BlogPreview item={item} />;
  const Preview = previews[kind] ?? GenericPreview;
  return <Preview item={item} />;
}
