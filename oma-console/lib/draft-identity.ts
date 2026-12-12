/**
 * What a draft is and where it goes, in the words its platform uses: a post, a thread or a video the brand puts out,
 * a comment on someone's post, a reply under a comment, a message in a chat channel, or a reply to a review.
 * Approvals, the Overview and the draft editor name, sort and draw each draft by this.
 */

import { platformName } from "@/lib/publication-labels";
import { plainWords } from "@/lib/email-html";
import { markdownText } from "@/lib/workspace-document";
import type { CampaignPublication } from "@/lib/server/agent-publications";

export type Draft = Pick<CampaignPublication, "platform" | "kind" | "content" | "target" | "answers" | "account">;
type Person = { handle?: string; authorName?: string; author?: string };

export type DraftShape = "post" | "thread" | "carousel" | "video" | "newsletter" | "article" | "comment" | "reply"
  | "message" | "review-reply" | "listing" | "launch" | "pull-request";

/** On these, a reply is itself a post that answers a post. */
const microblogs = new Set(["x", "twitter", "threads", "bluesky", "mastodon"]);
/** Where people go by an @handle. */
const handles = new Set([...microblogs, "instagram", "tiktok", "youtube"]);
const chats = new Set(["discord", "slack", "telegram", "whatsapp"]);
const channels = new Set(["discord", "slack"]);
export const newsletters = new Set(["email", "listmonk"]);
export const blogs = new Set(["wordpress", "ghost", "webflow"]);
const videos = new Set(["youtube", "tiktok"]);
const hackerNews = new Set(["hacker-news", "hackernews", "hn"]);
/** A thread is one publication whose posts are separated by a line holding only "---". */
export const threadBreak = /\n[ \t]*---[ \t]*\n/;

/** Whether the draft answers someone: a comment, a reply, a message in a chat or a reply to a review. */
export const answersSomeone = (shape: DraftShape) =>
  shape === "comment" || shape === "reply" || shape === "message" || shape === "review-reply";

export function draftShape(item: Draft): DraftShape {
  if (item.kind === "directory-listing") return "listing";
  if (item.kind === "product-launch") return "launch";
  if (item.kind === "pull-request") return "pull-request";
  if (item.kind === "reply") {
    if (item.answers === "review") return "review-reply";
    if (item.answers === "message" || chats.has(item.platform)) return "message";
    if (item.answers === "comment" || microblogs.has(item.platform)) return "reply";
    return "comment";
  }
  if (newsletters.has(item.platform)) return "newsletter";
  if (blogs.has(item.platform)) return "article";
  if (videos.has(item.platform) && item.content.media.some(({ kind }) => kind === "video")) return "video";
  if (item.platform === "youtube") return "video";
  if (chats.has(item.platform)) return "message";
  if (microblogs.has(item.platform) && threadBreak.test(item.content.text)) return "thread";
  if (item.platform === "instagram" && item.content.media.length > 1) return "carousel";
  return "post";
}

const shapeWords: Record<DraftShape, string> = {
  post: "post", thread: "thread", carousel: "carousel", video: "video", newsletter: "newsletter", article: "article",
  comment: "comment", reply: "reply", message: "message", "review-reply": "reply to a review", listing: "listing",
  launch: "launch", "pull-request": "pull request",
};

/** What the draft is, as its platform calls it: "comment", "thread", "pin", "reply to a review". */
export function shapeWord(item: Draft) {
  const shape = draftShape(item);
  if (shape === "post" && item.platform === "pinterest") return "pin";
  if (shape === "post" && item.platform === "google-business-profile") return "update";
  return shapeWords[shape];
}

/** What a reviewer's yes does with a draft of this shape: a newsletter is sent, a video or article published, the rest posted. */
export function sendVerb(shape: DraftShape) {
  return shape === "newsletter" ? "send" : shape === "video" || shape === "article" ? "publish" : "post";
}

/**
 * What the draft is, for a reviewer, saying what a reply answers: "Comment on a post", "Reply to a comment",
 * "Reply to a post", "Newsletter issue".
 */
export function shapeLabel(item: Draft) {
  const shape = draftShape(item);
  switch (shape) {
    case "comment": return item.platform === "youtube" || item.platform === "tiktok" ? "Comment on a video" : "Comment on a post";
    case "reply": return item.answers === "comment" ? "Reply to a comment" : "Reply to a post";
    case "message": return item.target ? "Reply in a chat" : "Chat message";
    case "review-reply": return "Reply to a review";
    case "newsletter": return "Newsletter issue";
    case "article": return "Blog article";
    case "listing": return "Directory listing";
    case "launch": return "Product launch";
    case "pull-request": return "Pull request";
    default: {
      const word = shapeWord(item);
      return word[0].toUpperCase() + word.slice(1);
    }
  }
}

/** Someone as the platform names them: "u/kdelta" on Reddit, "@dana_ships" on X, "Priya Nair" on LinkedIn. */
export function personName(platform: string, { handle = "", authorName = "", author = "" }: Person) {
  const plain = handle.replace(/^@/, "") || (handles.has(platform) || platform === "reddit" ? author.replace(/^@/, "") : "");
  if (platform === "reddit" && (plain || authorName)) return "u/" + (plain || authorName).replace(/^u\//, "");
  if (plain && handles.has(platform)) return "@" + plain;
  return authorName || plain || author;
}

/** Where it sits, as the platform names the place: "r/selfhosted", "#ai-tools", a group's name. */
export function communityName(item: Draft) {
  const target = item.target;
  const named = target?.community?.trim();
  if (named) {
    if (item.platform === "reddit") return /^\/?r\//.test(named) ? named.replace(/^\//, "") : "r/" + named;
    return channels.has(item.platform) && !named.startsWith("#") ? "#" + named : named;
  }
  if (item.platform === "reddit") {
    const sub = /\/r\/([A-Za-z0-9_]+)/.exec(target?.url || target?.parent?.url || "")?.[1];
    if (sub) return "r/" + sub;
    // A post names no target: its subreddit is the account when the writer put it there.
    return [item.account.displayName, item.account.handle, item.account.id].find((value) => /^r\/[A-Za-z0-9_]+$/.test(value)) ?? "";
  }
  return "";
}

function host(url: string | undefined) {
  return url ? URL.parse(url)?.host.replace(/^www\./, "") ?? "" : "";
}

/** The brand's own account as its platform shows it. */
function ownAccount(item: Draft) {
  const handle = item.account.handle.replace(/^@/, "");
  return item.account.displayName || (handle ? (handles.has(item.platform) ? "@" + handle : handle) : "");
}

/** Where a draft goes, short: "r/selfhosted", "@dana_ships", "#ai-tools", the newsletter or the channel. */
export function draftPlace(item: Draft) {
  const shape = draftShape(item);
  const platform = platformName(item.platform);
  if (shape === "listing" || shape === "launch") return platform;
  if (shape === "pull-request") return item.account.id || "GitHub";
  if (shape === "newsletter") return item.account.displayName || "Newsletter";
  if (shape === "article") return host(item.target?.url) || item.account.displayName || platform;
  if (shape === "video") return ownAccount(item) || platform;
  if (hackerNews.has(item.platform)) return "Hacker News";
  const community = communityName(item);
  if (community) return community;
  const them = item.target ? personName(item.platform, item.target) : "";
  return them || ownAccount(item) || platform;
}

/** "Ask HN" for an Ask HN thread, else the title in quotes, cut short. */
function hackerNewsThread(title: string) {
  const kind = /^(Ask|Show|Tell|Launch) HN\b/i.exec(title)?.[0];
  return kind ?? `“${shortText(title, 40)}”`;
}

/** A draft's title, as the editor and the Overview name it: "Reply in r/selfhosted", "Comment on Priya Nair’s post". */
export function draftHeadline(item: Draft) {
  const shape = draftShape(item);
  const platform = platformName(item.platform);
  const { target, content } = item;
  const community = communityName(item);
  const them = target ? personName(item.platform, target) : "";
  const parent = target?.parent;
  const owner = parent ? personName(item.platform, parent) : "";
  const title = content.title?.trim();
  switch (shape) {
    case "thread": return `Thread on ${platform}`;
    case "carousel": return `Carousel on ${platform}`;
    case "video": return title || `Video on ${platform}`;
    case "newsletter": return title || "Newsletter";
    case "article": return title || "Article for your blog";
    case "listing": return `Listing on ${platform}`;
    case "launch": return `Launch on ${platform}`;
    case "pull-request": return title || "Pull request";
    case "message": return community ? `Message in ${community}` : them ? `Reply to ${them}` : `Message on ${platform}`;
    case "review-reply": return them ? `Reply to ${them}’s review` : "Reply to a review";
    case "reply":
      if (item.answers !== "comment") return them ? `Reply to ${them}` : `Reply on ${platform}`;
      if (item.platform === "youtube" && owner) return `Reply under ${owner}’s video`;
      if (them) return `Reply to ${them}` + (item.platform === "reddit" && community ? ` in ${community}` : "");
      return community ? `Reply in ${community}` : `Reply on ${platform}`;
    case "comment":
      if (item.platform === "reddit") return community ? `Reply in ${community}` : "Reply on Reddit";
      if (hackerNews.has(item.platform)) return target?.title ? `Comment on ${hackerNewsThread(target.title)}` : "Comment on Hacker News";
      if (item.platform === "youtube") return them ? `Comment on ${them}’s video` : "Comment on a YouTube video";
      if (community && item.platform === "facebook") return `Comment in ${community}`;
      if (them) return item.platform === "instagram" || item.platform === "tiktok" ? `Comment on ${them}` : `Comment on ${them}’s post`;
      return community ? `Comment in ${community}` : `Comment on ${platform}`;
    case "post":
    default:
      if (item.platform === "reddit") return community ? `Post in ${community}` : title || "Post on Reddit";
      if (item.platform === "facebook" && item.account.displayName) return `Post on the ${item.account.displayName} page`;
      if (item.platform === "pinterest") return title ? `Pin: ${title}` : "Pin on Pinterest";
      return title || `${shapeWord(item)[0].toUpperCase() + shapeWord(item).slice(1)} on ${platform}`;
  }
}

/** The first words of some text, cut at a word near `length` characters. */
export function shortText(text: string, length = 64) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= length) return flat;
  const cut = flat.slice(0, length);
  return (cut.slice(0, Math.max(cut.lastIndexOf(" "), length - 12)).replace(/[\s,.;:!?–—-]+$/, "")) + "…";
}

/** One line on what the draft says or answers, for a list: "Reply: self-hosted alternative to Gamma?". */
export function draftSummary(item: Draft) {
  const shape = draftShape(item);
  const { target, content } = item;
  if (answersSomeone(shape) && target) {
    const about = (shape === "reply" && item.answers === "comment" ? "" : target.title?.trim()) || shortText(markdownText(target.text), 60)
      || target.parent?.title?.trim();
    if (about) return `Reply: ${about}`;
  }
  return content.title?.trim() || shortText(plainWords(content.text), 70) || draftHeadline(item);
}

/** The channel a draft is filtered under in Approvals: a platform, or "web" and "email" for sites and newsletters. */
export function draftChannel(item: Pick<Draft, "platform" | "kind">) {
  if (item.kind === "directory-listing" || item.kind === "product-launch") return "directories";
  if (newsletters.has(item.platform)) return "email";
  if (blogs.has(item.platform)) return "web";
  return item.platform === "twitter" ? "x" : item.platform;
}

/** The posts of a thread, or the one post. */
export function threadParts(text: string) {
  return text.split(threadBreak);
}
