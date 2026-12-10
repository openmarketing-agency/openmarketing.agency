/**
 * Reddit: a post in its subreddit, a comment under the post it answers, or a reply nested under the comment it
 * answers. The editor draws Reddit's own bars around it.
 */

"use client";

import type { ReactNode } from "react";
import { ArrowBigDown, ArrowBigUp, Award, Bell, ChevronDown, MessageCircle, MoreHorizontal, Plus, Search, Share2 } from "lucide-react";

import { PlatformMark } from "./mark";
import { communityName, draftShape, personName } from "@/lib/draft-identity";
import { Face, Media, OtherFace, Rich, Words, count, useAgo, who, type DraftEdit, type Item, type Target, type TheirPost } from "./parts";

function Votes({ score }: { score?: number }) {
  return <span className="np-rd-pill np-rd-votes"><ArrowBigUp size={17} /><b>{score === undefined ? "Vote" : count(score)}</b><ArrowBigDown size={17} /></span>;
}

function PostActs({ stats }: { stats?: Target["stats"] }) {
  return <div className="np-rd-acts" aria-hidden="true">
    <Votes score={stats?.score} />
    <span className="np-rd-pill"><MessageCircle size={15} />{stats?.comments === undefined ? "" : count(stats.comments)}</span>
    <span className="np-rd-pill"><Award size={15} /></span>
    <span className="np-rd-pill"><Share2 size={15} />Share</span>
  </div>;
}

function CommentActs({ score }: { score?: number }) {
  return <div className="np-rd-cacts" aria-hidden="true">
    <span><ArrowBigUp size={16} />{score === undefined ? "" : count(score)}<ArrowBigDown size={16} /></span>
    <span><MessageCircle size={14} />Reply</span><span><Award size={14} /></span><span><Share2 size={14} />Share</span>
    <span><MoreHorizontal size={14} /></span>
  </div>;
}

function Bar({ community }: { community: string }) {
  return <div className="np-rd-bar" aria-hidden="true">
    <PlatformMark platform="reddit" size={26} />
    <span className="np-rd-search"><Search size={15} />{community ? `Search in ${community}` : "Search Reddit"}</span>
    <span className="np-rd-create"><Plus size={16} />Create</span><Bell size={18} /><span className="np-rd-me" />
  </div>;
}

/** The post a comment answers, or that a comment it answers is under. */
function Thread({ post, community, platform }: { post: TheirPost; community: string; platform: string }) {
  const ago = useAgo(post.postedAt);
  const author = personName(platform, post);
  return <div className="np-rd-post">
    <div className="np-rd-meta">
      <span className="np-rd-sub" aria-hidden="true">r/</span>
      <span><strong>{community || "Reddit"}</strong>{ago && <> · {ago.replace(/^(\d+)h$/, "$1 hr.")} ago</>}{author && <><br /><span className="np-rd-author">{author.replace(/^u\//, "")}</span></>}</span>
      <span className="np-rd-join" aria-hidden="true">Join</span>
    </div>
    {post.title && <h3 className="np-rd-title">{post.title}</h3>}
    {post.text && <p className="np-rd-text"><Rich text={post.text} mentions={false} /></p>}
    <PostActs stats={post.stats} />
  </div>;
}

/** One comment: a face, who and when, the words and the buttons. */
function Comment({ face, name, when, ours, children, score }: {
  face: ReactNode; name: string; when: string; ours?: boolean; children: ReactNode; score?: number;
}) {
  return <div className="np-rd-comment" data-ours={ours || undefined}>
    <span className="np-rd-crail">{face}<i /></span>
    <div className="np-rd-cbody">
      <span className="np-rd-who"><strong>{name}</strong>{when && <> · {when}</>}</span>
      {children}
      <CommentActs score={score} />
    </div>
  </div>;
}

export function RedditLook({ item, edit, full }: { item: Item; edit?: DraftEdit; full?: boolean }) {
  const { target, content } = item;
  const shape = draftShape(item);
  const community = communityName(item);
  const { name, handle } = who(item);
  const user = "u/" + (handle || name).replace(/^u\//, "");
  const theirAgo = useAgo(target?.postedAt);
  const words = <Words className="np-rd-text" value={content.text} edit={edit} label={shape === "post" ? "the post" : "the reply"}
    show={(text) => <Rich text={text} mentions={false} />} />;
  if (shape === "post" || !target) {
    return <article className="np np-rd" aria-label="Preview on Reddit">
      {full && <Bar community={community} />}
      <div className="np-rd-post">
        <div className="np-rd-meta">
          <span className="np-rd-sub" aria-hidden="true">r/</span>
          <span><strong>{community || "Your subreddit"}</strong> · now<br /><span className="np-rd-author">{user.slice(2)}</span></span>
        </div>
        <Words className="np-rd-title" field="title" single value={content.title ?? ""} edit={edit} label="the title"
          show={(title) => title} placeholder="Add a title" />
        {words}
        <Media item={item} />
        <PostActs />
      </div>
    </article>;
  }
  const parent = target.parent;
  const replyToComment = shape === "reply";
  const ours = <Comment face={<Face item={item} size={28} />} name={user.slice(2)} when="your reply" ours>
    {words}<Media item={item} />
  </Comment>;
  return <article className="np np-rd" aria-label="Preview on Reddit">
    {full && <Bar community={community} />}
    {replyToComment
      ? parent && <Thread post={parent} community={community} platform="reddit" />
      : <Thread post={target} community={community} platform="reddit" />}
    {full && !replyToComment && <div className="np-rd-join-box" aria-hidden="true">Join the conversation</div>}
    {full && <div className="np-rd-sort" aria-hidden="true">Sort by: <b>Best</b> <ChevronDown size={14} /><span><Search size={14} />Search Comments</span></div>}
    <div className="np-rd-comments">
      {replyToComment
        ? <Comment face={<OtherFace name={target.handle || target.authorName || target.author} avatar={target.avatar} size={28} />}
          name={personName("reddit", target).replace(/^u\//, "") || "Comment"} when={theirAgo} score={target.stats?.score}>
          <p className="np-rd-text"><Rich text={target.text} mentions={false} /></p>
          <div className="np-rd-nested">{ours}</div>
        </Comment>
        : ours}
    </div>
  </article>;
}
