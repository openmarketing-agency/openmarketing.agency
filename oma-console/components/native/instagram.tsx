/**
 * Instagram: a photo or a carousel with its caption; a comment under the post it answers; a reply nested under the
 * comment it answers.
 */

"use client";

import { useState, type ReactNode } from "react";
import { Bookmark, Camera, ChevronLeft, ChevronRight, Heart, MessageCircle, MoreHorizontal, Send } from "lucide-react";

import { draftShape, personName } from "@/lib/draft-identity";
import { Face, OtherFace, Rich, Visual, Words, count, useAgo, visuals, who, type DraftEdit, type Item, type TheirPost } from "./parts";

function Photos({ item }: { item: Item }) {
  const shown = visuals(item);
  const [at, setAt] = useState(0);
  const index = Math.min(at, Math.max(0, shown.length - 1));
  if (!shown.length) {
    return <div className="np-ig-photo np-ig-empty"><Camera size={28} aria-hidden="true" /><span>
      {item.content.media.length ? "The media has no preview yet" : "Instagram posts need an image or a video"}</span></div>;
  }
  const picture = shown[index];
  return <div className="np-ig-frame">
    <Visual key={picture.assetId + picture.url} media={picture} className="np-ig-photo" />
    {picture.kind === "video" && shown.length === 1 && <span className="np-ig-count" aria-hidden="true">Reel</span>}
    {shown.length > 1 && <>
      <span className="np-ig-count" aria-hidden="true">{index + 1}/{shown.length}</span>
      {index > 0 && <button type="button" className="np-ig-step" data-side="left" aria-label="Previous slide" onClick={() => setAt(index - 1)}>
        <ChevronLeft size={16} /></button>}
      {index < shown.length - 1 && <button type="button" className="np-ig-step" data-side="right" aria-label="Next slide" onClick={() => setAt(index + 1)}>
        <ChevronRight size={16} /></button>}
    </>}
  </div>;
}

function Acts({ dots, at = 0 }: { dots: number; at?: number }) {
  return <div className="np-ig-acts" aria-hidden="true">
    <Heart size={23} /><MessageCircle size={23} /><Send size={23} />
    {dots > 1 && <span className="np-ig-dots">{Array.from({ length: Math.min(dots, 10) }, (_, index) => <i key={index} data-on={index === at || undefined} />)}</span>}
    <Bookmark size={23} className="np-ig-save" />
  </div>;
}

/** Someone else's post, with its likes and caption. */
function Theirs({ post, platform }: { post: TheirPost; platform: string }) {
  const name = personName(platform, post).replace(/^@/, "") || "post";
  return <>
    <header className="np-ig-head">
      <span className="np-ig-ring"><OtherFace name={name} avatar={post.avatar} size={32} /></span>
      <strong>{name}</strong><MoreHorizontal size={18} aria-hidden="true" className="np-ig-more" />
    </header>
    <div className="np-ig-photo np-ig-theirs" aria-hidden="true" />
    <Acts dots={0} />
    {post.stats?.score !== undefined && <p className="np-ig-likes">{count(post.stats.score)} likes</p>}
    {post.text && <p className="np-ig-caption"><strong>{name}</strong> <Rich text={post.text} /></p>}
    {post.stats?.comments !== undefined && <p className="np-ig-all">View all {count(post.stats.comments)} comments</p>}
  </>;
}

function Comment({ face, name, when, children, ours }: { face: ReactNode; name: string; when: string; children: ReactNode; ours?: boolean }) {
  return <div className="np-ig-comment" data-ours={ours || undefined}>
    {face}
    <div className="np-ig-cbody">
      <div className="np-ig-cline"><strong>{name}</strong> {children}</div>
      <span className="np-ig-cacts" aria-hidden="true">{when && <span>{when}</span>}<span>Reply</span></span>
    </div>
    <Heart size={12} aria-hidden="true" className="np-ig-cheart" />
  </div>;
}

export function InstagramLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { target, content } = item;
  const shape = draftShape(item);
  const { name, handle } = who(item);
  const user = handle || name;
  const theirAgo = useAgo(target?.postedAt);
  if (!target || shape === "post" || shape === "carousel") {
    return <article className="np np-ig" aria-label="Preview on Instagram">
      <header className="np-ig-head">
        <span className="np-ig-ring"><Face item={item} size={32} /></span>
        <strong>{user}</strong><MoreHorizontal size={18} aria-hidden="true" className="np-ig-more" />
      </header>
      <Photos item={item} />
      <Acts dots={visuals(item).length} />
      <div className="np-ig-caption">
        <strong>{user}</strong>{" "}
        <Words className="np-ig-words" value={content.text} edit={edit} label="the caption" />
      </div>
    </article>;
  }
  const words = <Words className="np-ig-words" value={content.text} edit={edit} label={shape === "reply" ? "the reply" : "the comment"} />;
  const post = shape === "reply" ? target.parent : target;
  return <article className="np np-ig" aria-label="Preview on Instagram">
    {post && <Theirs post={post} platform="instagram" />}
    <div className="np-ig-comments">
      {shape === "reply" && <Comment face={<OtherFace name={personName("instagram", target) || "?"} avatar={target.avatar} size={30} />}
        name={personName("instagram", target).replace(/^@/, "") || "comment"} when={theirAgo}><Rich text={target.text} /></Comment>}
      <div className={shape === "reply" ? "np-ig-nested" : undefined}>
        <Comment face={<Face item={item} size={30} />} name={user} when="now" ours>
          {words}
        </Comment>
      </div>
    </div>
  </article>;
}
