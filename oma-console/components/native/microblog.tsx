/**
 * X, Threads, Bluesky and Mastodon: a post, a thread of posts joined by a rail, or a reply hanging under the post it
 * answers. Every reply there is itself a post.
 */

"use client";

import { BarChart2, Bookmark, Heart, MessageCircle, MoreHorizontal, Repeat2, Send, Share } from "lucide-react";

import { draftShape, personName, threadBreak, threadParts } from "@/lib/draft-identity";
import { platformName } from "@/lib/publication-labels";
import { Face, Icon, Media, OtherFace, Rich, Words, count, useAgo, who, type DraftEdit, type Item, type Target } from "./parts";

const appNames: Record<string, string> = { x: "X", twitter: "X", threads: "Threads", bluesky: "Bluesky", mastodon: "Mastodon" };

function Acts({ app, stats }: { app: string; stats?: Target["stats"] }) {
  if (app === "threads") {
    return <div className="np-mb-acts" aria-hidden="true">
      <Icon label={count(stats?.score)}><Heart size={17} /></Icon><Icon label={count(stats?.comments)}><MessageCircle size={17} /></Icon>
      <Icon label={count(stats?.shares)}><Repeat2 size={17} /></Icon><Icon><Send size={17} /></Icon>
    </div>;
  }
  return <div className="np-mb-acts" aria-hidden="true">
    <Icon label={count(stats?.comments)}><MessageCircle size={16} /></Icon><Icon label={count(stats?.shares)}><Repeat2 size={16} /></Icon>
    <Icon label={count(stats?.score)}><Heart size={16} /></Icon>
    {app === "x" && <Icon label={count(stats?.views)}><BarChart2 size={16} /></Icon>}
    <span className="np-mb-end">{app === "x" ? <><Bookmark size={16} /><Share size={16} /></> : <MoreHorizontal size={16} />}</span>
  </div>;
}

/** The post a reply answers, by someone else. */
function Original({ target, app, platform, rail }: { target: Target; app: string; platform: string; rail: boolean }) {
  const ago = useAgo(target.postedAt);
  const name = target.authorName || target.author || "Original post";
  const handle = target.handle || (target.author && !target.authorName ? target.author.replace(/^@/, "") : "");
  return <div className="np-mb-row" data-parent="">
    <span className="np-mb-rail"><OtherFace name={name} avatar={target.avatar} size={40} />{rail && <i />}</span>
    <div className="np-mb-body">
      <div className="np-mb-who"><strong>{name}</strong>{handle && <span> {personName(platform, { handle })}</span>}{ago && <span> · {ago}</span>}</div>
      {target.text && <p className="np-mb-text"><Rich text={target.text} /></p>}
      <Acts app={app} stats={target.stats} />
    </div>
  </div>;
}

export function MicroblogLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const app = item.platform === "twitter" ? "x" : item.platform;
  const shape = draftShape(item);
  const { name, handle } = who(item);
  const { target, content } = item;
  const parts = shape === "thread" ? threadParts(content.text) : [content.text];
  // Each post of a thread is changed on its own; the thread is saved with one "---" line between posts.
  const setPart = (index: number, value: string) => edit?.setText(parts.map((part, at) => at === index ? value.replace(threadBreak, "\n") : part).join("\n---\n"));
  const replying = target && personName(item.platform, target);
  return (
    <article className="np np-mb" data-app={app} aria-label={`Preview on ${appNames[app] ?? platformName(item.platform)}`}>
      {target && <Original target={target} app={app} platform={item.platform} rail />}
      {parts.map((part, index) => <div className="np-mb-row" key={index} data-ours="">
        <span className="np-mb-rail"><Face item={item} size={40} />{index < parts.length - 1 && <i />}</span>
        <div className="np-mb-body">
          <div className="np-mb-who"><strong>{name}</strong>{handle && <span> @{handle}</span>}
            <span> · {target ? "your reply" : parts.length > 1 ? `${index + 1}/${parts.length}` : "now"}</span></div>
          {replying && index === 0 && app !== "threads" && <span className="np-mb-replying">Replying to <span className="np-link">{replying}</span></span>}
          <Words className="np-mb-text" value={part} label={parts.length > 1 ? `post ${index + 1} of the thread` : target ? "the reply" : "the post"}
            edit={edit && { setText: (value) => setPart(index, value) }} />
          {index === 0 && <Media item={item} className="np-mb-media" />}
          <Acts app={app} />
        </div>
      </div>)}
    </article>
  );
}
