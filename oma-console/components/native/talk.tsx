/**
 * Hacker News threads and chat channels. On Hacker News a comment sits under the story it answers, and a reply is
 * indented under the comment it answers. In Discord, Slack, Telegram and WhatsApp a message follows the one it answers.
 */

"use client";

import { AtSign, Bell, Hash, Pin, Reply, Search, Users } from "lucide-react";

import { communityName, draftShape, personName } from "@/lib/draft-identity";
import { Face, Media, OtherFace, Rich, Words, count, host, useAgo, who, type DraftEdit, type Item } from "./parts";

export function HackerNewsLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { target, content } = item;
  const shape = draftShape(item);
  const { name, handle } = who(item);
  const user = (handle || name).toLowerCase().replace(/\s+/g, "_");
  const story = shape === "reply" ? target?.parent : target;
  const storyAgo = useAgo(story?.postedAt, "long");
  const theirAgo = useAgo(target?.postedAt, "long");
  const storyAuthor = story ? personName(item.platform, story) : "";
  const words = <Words className="np-hn-text" value={content.text} edit={edit} label={shape === "post" ? "the post" : "the comment"}
    show={(text) => text.split(/\n{2,}/).map((paragraph, index) => <p key={index}><Rich text={paragraph} mentions={false} /></p>)} />;
  return <article className="np np-hn" aria-label="Preview on Hacker News">
    <div className="np-hn-bar" aria-hidden="true"><span className="np-hn-y">Y</span><b>Hacker News</b>
      <span>new | past | comments | ask | show | jobs | submit</span></div>
    {shape === "post" || !target
      ? <div className="np-hn-story">
        <Words className="np-hn-title" field="title" single value={content.title ?? ""} edit={edit} label="the title"
          show={(title) => <><span aria-hidden="true">▲ </span>{title}</>} placeholder="Add a title" />
        <span className="np-hn-sub">by {user} just now</span>
        {words}
      </div>
      : <>
        {story && <div className="np-hn-story">
          <p className="np-hn-title"><span aria-hidden="true">▲ </span>{story.title || "Story"}{"url" in story && story.url && host(story.url)
            && !host(story.url).endsWith("ycombinator.com") && <span className="np-hn-site"> ({host(story.url)})</span>}</p>
          <span className="np-hn-sub">{[story.stats?.score !== undefined && `${count(story.stats.score)} points`,
            storyAuthor && `by ${storyAuthor}`, storyAgo].filter(Boolean).join(" ")}
            {story.stats?.comments !== undefined && ` | ${count(story.stats.comments)} comments`}</span>
          {story.text && <div className="np-hn-text"><p><Rich text={story.text} mentions={false} /></p></div>}
        </div>}
        <div className="np-hn-comments">
          {shape === "reply" && <div className="np-hn-comment">
            <span className="np-hn-sub"><span aria-hidden="true">▲ </span>{personName(item.platform, target) || "comment"} {theirAgo} | next [–]</span>
            <div className="np-hn-text"><p><Rich text={target.text} mentions={false} /></p></div>
            <span className="np-hn-reply" aria-hidden="true">reply</span>
          </div>}
          <div className="np-hn-comment" data-ours="" data-depth={shape === "reply" ? 1 : 0}>
            <span className="np-hn-sub"><span aria-hidden="true">▲ </span>{user} just now | edit | delete [–]</span>
            {words}
            <span className="np-hn-reply" aria-hidden="true">reply</span>
          </div>
        </div>
      </>}
  </article>;
}

const chatNames: Record<string, string> = { discord: "Discord", slack: "Slack", telegram: "Telegram", whatsapp: "WhatsApp" };

export function ChatLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const app = item.platform in chatNames ? item.platform : "discord";
  const { target, content } = item;
  const { name } = who(item);
  const channel = communityName(item);
  const theirAgo = useAgo(target?.postedAt);
  const them = target ? personName(item.platform, target) || "Someone" : "";
  const bubbles = app === "telegram" || app === "whatsapp";
  return <article className={"np np-chat np-" + app} aria-label={`Preview on ${chatNames[app]}`}>
    {!bubbles && <div className="np-chat-top" aria-hidden="true">
      <Hash size={18} /><b>{channel.replace(/^#/, "") || "channel"}</b>
      <span className="np-chat-tools">{app === "discord" ? <><Bell size={16} /><Pin size={16} /><Users size={16} /></> : <AtSign size={16} />}
        <span className="np-chat-search">Search<Search size={13} /></span></span>
    </div>}
    {bubbles && <div className="np-chat-top" aria-hidden="true"><b>{channel || chatNames[app]}</b></div>}
    <div className="np-chat-log">
      {target && <div className="np-chat-msg">
        <OtherFace name={them} avatar={target.avatar} size={bubbles ? 32 : 40} />
        <div className="np-chat-body">
          <div className="np-chat-who"><strong>{them}</strong><span>{theirAgo ? `${theirAgo} ago` : "Earlier"}</span></div>
          <div className="np-chat-text"><Rich text={target.text} /></div>
        </div>
      </div>}
      <div className="np-chat-msg" data-ours="">
        {target && !bubbles && <span className="np-chat-replying" aria-hidden="true"><Reply size={13} /><b>@{them}</b> {target.text.slice(0, 60)}</span>}
        <Face item={item} size={bubbles ? 32 : 40} square={app === "slack"} />
        <div className="np-chat-body">
          <div className="np-chat-who"><strong>{name}</strong><span>{app === "discord" ? "Today" : "now"}</span></div>
          <Words className="np-chat-text" value={content.text} edit={edit} label="the message" />
          <Media item={item} />
        </div>
      </div>
    </div>
  </article>;
}
