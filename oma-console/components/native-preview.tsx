/**
 * A draft drawn the way its platform shows it: a post, a thread or a video; a comment under the post it answers or a
 * reply under the comment it answers; a message in its channel; an email, a blog article, a directory listing, or a
 * product launch drawn as its board's own submission form. In the draft editor the words can be changed in place.
 */

"use client";

import type { ReactNode } from "react";

import { LaunchPreview } from "@/components/launch-preview";
import { blogs, draftShape, newsletters, threadParts } from "@/lib/draft-identity";
import { FeedLook } from "./native/feeds";
import { InstagramLook } from "./native/instagram";
import { MicroblogLook } from "./native/microblog";
import { BlogLook, EmailLook, GenericLook, ListingLook, PinterestLook, PullRequestLook, ReviewReplyLook } from "./native/pages";
import { linkPattern, type DraftEdit, type Item } from "./native/parts";
import { RedditLook } from "./native/reddit";
import { ChatLook, HackerNewsLook } from "./native/talk";
import { VideoLook } from "./native/video";

export { PlatformMark } from "./native/mark";
export type { DraftEdit } from "./native/parts";

const submissions = new Set(["directory-listing", "product-launch"]);

/** How long a post may be on its platform (schemas/platform-rules.json in oma-agent); X's 280 is its free limit. */
const postLimits: Record<string, number> = { x: 280, twitter: 280, linkedin: 3000, instagram: 2200, threads: 500, bluesky: 300,
  discord: 2000, reddit: 40000, facebook: 63206, tiktok: 2200, youtube: 5000, pinterest: 500, telegram: 4096, whatsapp: 4096,
  "google-business-profile": 1500 };
const replyLimits: Record<string, number> = { ...postLimits, linkedin: 1250, facebook: 8000, reddit: 10000, youtube: 10000,
  "google-business-profile": 4096 };
const titleLimits: Record<string, number> = { reddit: 300, youtube: 100, pinterest: 100 };

/** Characters as the platform counts them; X counts every link as 23. */
function counted(platform: string, text: string) {
  return platform === "x" || platform === "twitter"
    ? [...text.replace(linkPattern, "")].length + (text.match(linkPattern)?.length ?? 0) * 23
    : [...text].length;
}

/** How much of its platform's limit a draft uses. A thread counts post by post, against the limit for one post. */
export function characterBudget({ platform, kind, content }: Pick<Item, "platform" | "kind" | "content">) {
  const limit = submissions.has(kind) ? undefined : (kind === "reply" ? replyLimits : postLimits)[platform];
  if (!limit) return undefined;
  const parts = threadParts(content.text).map((part) => counted(platform, part.trim()));
  const used = Math.max(...parts);
  return { used, limit, over: parts.some((part) => part > limit), parts };
}

/** How much of its platform's title limit a draft's title uses, where the platform has titles. */
export function titleBudget({ platform, kind, content }: Pick<Item, "platform" | "kind" | "content">) {
  const limit = kind === "post" ? titleLimits[platform] : undefined;
  if (!limit) return undefined;
  const used = [...(content.title ?? "")].length;
  return { used, limit, over: used > limit };
}

const looks: Record<string, (props: { item: Item; edit?: DraftEdit; full?: boolean }) => ReactNode> = {
  x: MicroblogLook, twitter: MicroblogLook, threads: MicroblogLook, bluesky: MicroblogLook, mastodon: MicroblogLook,
  reddit: RedditLook,
  linkedin: (props) => <FeedLook {...props} app="linkedin" />, facebook: (props) => <FeedLook {...props} app="facebook" />,
  instagram: InstagramLook, youtube: VideoLook, tiktok: VideoLook,
  "hacker-news": HackerNewsLook, hackernews: HackerNewsLook, hn: HackerNewsLook,
  discord: ChatLook, slack: ChatLook, telegram: ChatLook, whatsapp: ChatLook,
  pinterest: PinterestLook, "google-business-profile": ReviewReplyLook,
};

/** Which look a draft gets, so a page can say "Preview on LinkedIn" or fall back to the exact text. */
export function previewKind({ platform, kind }: Pick<Item, "platform" | "kind">) {
  if (submissions.has(kind)) return "listing";
  if (kind === "pull-request") return "pull-request";
  if (newsletters.has(platform)) return "email";
  if (blogs.has(platform)) return "blog";
  return looks[platform] ? platform : "generic";
}

/** Whether the draft editor can change this draft's words in place, inside its platform's look. */
export function editsInPlace(item: Pick<Item, "platform" | "kind">) {
  const kind = previewKind(item);
  return kind !== "listing" && kind !== "pull-request";
}

/**
 * The draft the way it will look where it goes out. With `edit`, its words can be clicked and changed; `full` draws
 * the platform's own bars around it, as the draft editor does.
 */
export function NativePreview({ item, edit, full }: { item: Item; edit?: DraftEdit; full?: boolean }) {
  const kind = previewKind(item);
  if (item.kind === "product-launch") return <LaunchPreview item={item} />;
  if (kind === "listing") return <ListingLook item={item} />;
  if (kind === "pull-request") return <PullRequestLook item={item} />;
  if (kind === "email") return <EmailLook item={item} edit={edit} />;
  if (kind === "blog") return <BlogLook item={item} edit={edit} />;
  if (draftShape(item) === "review-reply") return <ReviewReplyLook item={item} edit={edit} />;
  const Look = looks[kind] ?? GenericLook;
  return <Look item={item} edit={edit} full={full} />;
}
