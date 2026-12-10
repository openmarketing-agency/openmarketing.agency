/**
 * YouTube and TikTok. A video: the player, its title and its description. A comment: the video it is under, with the
 * comment at the top of the list. A reply: the comment it answers, with the reply opened under it.
 */

"use client";

import type { ReactNode } from "react";
import { ChevronUp, Ellipsis, Heart, ListFilter, MessageCircle, Music2, Play, Share2, ThumbsDown, ThumbsUp } from "lucide-react";

import { draftShape, personName } from "@/lib/draft-identity";
import { Face, OtherFace, Rich, Words, count, images, useAgo, who, type DraftEdit, type Item, type Target, type TheirPost } from "./parts";

/** The id in a YouTube watch, short or youtu.be link. */
export function youTubeId(link: string | undefined) {
  if (!link) return "";
  try {
    const url = new URL(link);
    const host = url.hostname.replace(/^(www|m)\./, "");
    const id = host === "youtu.be" ? url.pathname.slice(1).split("/")[0]
      : host === "youtube.com" ? url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] ?? "" : "";
    return /^[\w-]{6,20}$/.test(id ?? "") ? id! : "";
  } catch {
    return "";
  }
}

/** The video itself: the live one once it's on YouTube, else the uploaded file, else its still. */
function Player({ item, poster }: { item?: Item; poster?: string }) {
  const still = poster ?? (item ? images(item)[0]?.url : undefined);
  const live = item?.status === "published" && item.platform === "youtube" ? youTubeId(item.result?.url) : "";
  const file = item?.content.media.find(({ kind, url }) => kind === "video" && url)?.url;
  if (live) return <div className="np-yt-player">
    <iframe src={`https://www.youtube-nocookie.com/embed/${live}`} title={item?.content.title || "The video on YouTube"} loading="lazy"
      allow="encrypted-media; picture-in-picture; fullscreen" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
  </div>;
  if (file) return <div className="np-yt-player">
    <video src={file} poster={still} controls preload="metadata" playsInline aria-label={item?.content.title || "The video"} />
  </div>;
  return <div className="np-yt-player" aria-hidden="true">
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {still && <img src={still} alt="" referrerPolicy="no-referrer" />}
    <span className="np-yt-play"><Play size={22} fill="currentColor" /></span>
    <span className="np-yt-bar"><i /></span>
  </div>;
}

function Channel({ name, avatar, face, subscribe, stats }: { name: string; avatar?: string; face?: ReactNode; subscribe: string; stats?: Target["stats"] }) {
  return <div className="np-yt-channel">
    {face ?? <OtherFace name={name} avatar={avatar} size={40} />}
    <span className="np-yt-cname"><strong>{name}</strong></span>
    <span className="np-yt-sub" aria-hidden="true">{subscribe}</span>
    <span className="np-yt-pills" aria-hidden="true">
      <span><ThumbsUp size={16} />{count(stats?.score)}<i /><ThumbsDown size={16} /></span>
      <span><Share2 size={16} />Share</span><span><Ellipsis size={16} /></span>
    </span>
  </div>;
}

function Comment({ face, name, when, children, score, ours }: { face: ReactNode; name: string; when: string; children: ReactNode; score?: number; ours?: boolean }) {
  return <div className="np-yt-comment" data-ours={ours || undefined}>
    {face}
    <div className="np-yt-cbody">
      <span className="np-yt-cwho"><strong>{name}</strong>{when && <span>{when}</span>}</span>
      {children}
      <span className="np-yt-cacts" aria-hidden="true"><ThumbsUp size={15} />{score !== undefined && <span>{count(score)}</span>}<ThumbsDown size={15} /><b>Reply</b></span>
    </div>
  </div>;
}

function YouTubeLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { target, content } = item;
  const shape = draftShape(item);
  const { name, handle } = who(item);
  const theirAgo = useAgo(target?.postedAt, "long");
  const videoAgo = useAgo((shape === "reply" ? target?.parent?.postedAt : target?.postedAt) ?? null, "long");
  if (!target || shape === "video" || shape === "post") {
    return <article className="np np-yt" aria-label="Preview on YouTube">
      <Player item={item} />
      <div className="np-yt-info">
        <Words className="np-yt-title" field="title" single value={content.title ?? ""} edit={edit} label="the title"
          show={(title) => title} placeholder="Add a title" />
        <Channel name={name} face={<Face item={item} size={40} />} subscribe="Edit video" />
        <div className="np-yt-desc">
          <strong>{item.status === "published" ? "Live on YouTube" : item.status === "failed" ? "It didn’t go live"
            : item.status === "pending_approval" ? "Goes live when it’s approved" : "Approved. It goes live soon"}</strong>
          <Words className="np-yt-words" value={content.text} edit={edit} label="the description" />
        </div>
      </div>
    </article>;
  }
  const video = shape === "reply" ? target.parent : target;
  const channel = video ? personName("youtube", video).replace(/^@/, "") || "Channel" : "Channel";
  const ours = <Comment face={<Face item={item} size={shape === "reply" ? 24 : 40} />} name={"@" + (handle || name.toLowerCase().replace(/\s+/g, ""))}
    when="now" ours>
    <Words className="np-yt-ctext" value={content.text} edit={edit} label={shape === "reply" ? "the reply" : "the comment"} />
  </Comment>;
  return <article className="np np-yt" aria-label="Preview on YouTube">
    <Player />
    <div className="np-yt-info">
      {video?.title && <h3 className="np-yt-title">{video.title}</h3>}
      <Channel name={channel} avatar={(video as TheirPost | undefined)?.avatar} subscribe="Subscribe" stats={video?.stats} />
      {video && (video.text || video.stats?.views !== undefined) && <div className="np-yt-desc">
        <strong>{[video.stats?.views !== undefined && `${count(video.stats.views)} views`, videoAgo].filter(Boolean).join("  ")}</strong>
        {video.text && <p className="np-yt-words"><Rich text={video.text} /></p>}
      </div>}
      <div className="np-yt-chead" aria-hidden="true">
        <strong>{video?.stats?.comments !== undefined ? `${count(video.stats.comments)} Comments` : "Comments"}</strong>
        <span><ListFilter size={18} />Sort by</span>
      </div>
      <div className="np-yt-add" aria-hidden="true"><Face item={item} size={40} /><span>Add a comment…</span></div>
      {shape === "reply"
        ? <Comment face={<OtherFace name={personName("youtube", target) || "?"} avatar={target.avatar} size={40} />}
          name={personName("youtube", target) || "Comment"} when={theirAgo} score={target.stats?.score}>
          <p className="np-yt-ctext"><Rich text={target.text} /></p>
          <span className="np-yt-replies"><ChevronUp size={16} />1 reply</span>
          <div className="np-yt-nested">{ours}</div>
        </Comment>
        : ours}
    </div>
  </article>;
}

function TikTokLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  const { name, handle } = who(item);
  const still = images(item)[0]?.url;
  return <article className="np np-tt" aria-label="Preview on TikTok">
    <div className="np-tt-phone">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {still && <img src={still} alt="" referrerPolicy="no-referrer" />}
      <span className="np-tt-side" aria-hidden="true"><Face item={item} size={40} /><Heart size={26} fill="currentColor" /><MessageCircle size={26} />
        <Share2 size={26} /></span>
      <div className="np-tt-caption">
        <strong>@{handle || name}</strong>
        <Words className="np-tt-words" value={item.content.text} edit={edit} label="the caption" />
        <span className="np-tt-sound" aria-hidden="true"><Music2 size={13} />original sound · {name}</span>
      </div>
    </div>
  </article>;
}

export function VideoLook({ item, edit }: { item: Item; edit?: DraftEdit }) {
  return item.platform === "tiktok" ? <TikTokLook item={item} edit={edit} /> : <YouTubeLook item={item} edit={edit} />;
}
