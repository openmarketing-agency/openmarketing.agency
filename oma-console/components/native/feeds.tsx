/**
 * LinkedIn and Facebook: a feed card for a post; for a comment, the post it answers with the comment under it; for a
 * reply, the comment it answers with the reply nested under that.
 */

"use client";

import type { ReactNode } from "react";
import { ChevronDown, Earth, MessageCircle, MoreHorizontal, Plus, Repeat2, Send, Share2, ThumbsUp } from "lucide-react";

import { communityName, draftShape, personName } from "@/lib/draft-identity";
import { Face, Folded, Icon, Media, OtherFace, Rich, Words, count, useAgo, who, type DraftEdit, type Item, type Target, type TheirPost } from "./parts";

type App = "linkedin" | "facebook";

function Acts({ app }: { app: App }) {
  return <footer className="np-fd-acts" aria-hidden="true">
    <Icon label="Like"><ThumbsUp size={17} /></Icon><Icon label="Comment"><MessageCircle size={17} /></Icon>
    {app === "linkedin" ? <><Icon label="Repost"><Repeat2 size={17} /></Icon><Icon label="Send"><Send size={17} /></Icon></>
      : <Icon label="Share"><Share2 size={17} /></Icon>}
  </footer>;
}

function Counts({ app, stats }: { app: App; stats?: Target["stats"] }) {
  if (!stats || (stats.score === undefined && stats.comments === undefined && stats.shares === undefined)) return null;
  const parts = [stats.comments !== undefined && `${count(stats.comments)} comments`,
    stats.shares !== undefined && `${count(stats.shares)} ${app === "linkedin" ? "reposts" : "shares"}`].filter(Boolean);
  return <div className="np-fd-counts" aria-hidden="true">
    {stats.score !== undefined && <span className="np-fd-reacts"><i data-r="like" /><i data-r="love" />{app === "linkedin" && <i data-r="clap" />}{count(stats.score)}</span>}
    <span>{parts.join(app === "linkedin" ? " • " : " · ")}</span>
  </div>;
}

/** Someone else's post, as the feed shows it. */
function Post({ app, post, platform, community }: {
  app: App; platform: string; community: string;
  post: TheirPost;
}) {
  const ago = useAgo(post.postedAt);
  const name = personName(platform, post) || "Original post";
  return <div className="np-fd-post">
    <header className="np-fd-head">
      <OtherFace name={name} avatar={post.avatar} size={app === "linkedin" ? 48 : 40} />
      <div>
        <strong>{name}{app === "facebook" && community && <span className="np-fd-in"> ▸ {community}</span>}</strong>
        <span>{ago || "Earlier"} · <Earth size={12} aria-hidden="true" /></span>
      </div>
      {app === "linkedin" ? <span className="np-fd-follow" aria-hidden="true"><Plus size={15} />Follow</span>
        : <MoreHorizontal size={18} aria-hidden="true" className="np-fd-more" />}
    </header>
    {post.title && <p className="np-fd-title">{post.title}</p>}
    {post.text && <Folded lines={4} label={app === "linkedin" ? "…more" : "See more"} className="np-fd-text"><Rich text={post.text} /></Folded>}
    <Counts app={app} stats={post.stats} />
    <Acts app={app} />
  </div>;
}

function Comment({ app, face, name, when, children, ours }: {
  app: App; face: ReactNode; name: string; when: string; children: ReactNode; ours?: boolean;
}) {
  return <div className="np-fd-comment" data-ours={ours || undefined}>
    {face}
    <div className="np-fd-cbody">
      <div className="np-fd-bubble">
        <span className="np-fd-cwho"><strong>{name}</strong>{app === "linkedin" && <span>{when}</span>}</span>
        {children}
      </div>
      <span className="np-fd-cacts" aria-hidden="true">
        {app === "linkedin" ? <>Like <i>|</i> Reply</> : <>{when && <span>{when}</span>}Like · Reply</>}
      </span>
    </div>
  </div>;
}

export function FeedLook({ item, edit, app }: { item: Item; edit?: DraftEdit; app: App }) {
  const { target, content } = item;
  const shape = draftShape(item);
  const { name } = who(item);
  const theirAgo = useAgo(target?.postedAt);
  const community = communityName(item);
  const label = app === "linkedin" ? "LinkedIn" : "Facebook";
  if (!target || shape === "post") {
    return <article className={"np np-fd np-" + app} aria-label={`Preview on ${label}`}>
      <div className="np-fd-post">
        <header className="np-fd-head">
          <Face item={item} size={app === "linkedin" ? 48 : 40} square={app === "linkedin" && !item.account.avatar} />
          <div><strong>{name}</strong><span>{app === "linkedin" ? "Now" : "Just now"} · <Earth size={12} aria-hidden="true" /></span></div>
          <MoreHorizontal size={18} aria-hidden="true" className="np-fd-more" />
        </header>
        <Words className="np-fd-text" value={content.text} edit={edit} label="the post"
          show={(text) => <Folded lines={app === "linkedin" ? 3 : 5} label={app === "linkedin" ? "…more" : "See more"}><Rich text={text} /></Folded>} />
        <Media item={item} className="np-fd-media" />
        <Acts app={app} />
      </div>
    </article>;
  }
  const ours = <Comment app={app} face={<Face item={item} size={app === "linkedin" ? 40 : 32} square={app === "linkedin" && !item.account.avatar} />}
    name={name} when={app === "linkedin" ? "now" : "Just now"} ours>
    <Words className="np-fd-ctext" value={content.text} edit={edit} label={shape === "reply" ? "the reply" : "the comment"} />
  </Comment>;
  const post = shape === "reply" ? target.parent : target;
  return <article className={"np np-fd np-" + app} aria-label={`Preview on ${label}`}>
    {post && <Post app={app} post={post} platform={item.platform} community={community} />}
    <div className="np-fd-comments">
      <div className="np-fd-compose" aria-hidden="true"><Face item={item} size={app === "linkedin" ? 40 : 32} square={app === "linkedin" && !item.account.avatar} />
        <span>{app === "linkedin" ? "Add a comment…" : `Comment as ${name}`}</span></div>
      <span className="np-fd-sort" aria-hidden="true">Most relevant <ChevronDown size={13} /></span>
      {shape === "reply"
        ? <Comment app={app} face={<OtherFace name={personName(item.platform, target) || "?"} avatar={target.avatar} size={app === "linkedin" ? 40 : 32} />}
          name={personName(item.platform, target) || "Comment"} when={theirAgo}>
          <p className="np-fd-ctext"><Rich text={target.text} /></p>
        </Comment>
        : null}
      {shape === "reply" ? <div className="np-fd-nested">{ours}</div> : ours}
    </div>
  </article>;
}
