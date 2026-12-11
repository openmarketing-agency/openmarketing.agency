/**
 * The asset the way it will look: an email in a mail pane or on a phone, a page in a browser window, a doc on paper,
 * a picture, or a video in its player. Pages show in the sandboxed preview frame.
 */

"use client";

import { useState, type ReactNode } from "react";
import { ExternalLink, Monitor, Smartphone } from "lucide-react";

import type { AssetType } from "@/lib/asset-library";

export type Piece = "video" | "thumbnail" | "page";

type StageProps = {
  type: AssetType; title: string; sandbox: string; piece: Piece;
  /** Signed links: the page, and the video, its thumbnail or the picture when there is one. */
  page: string; video?: string; thumbnail?: string; image?: string;
  /** What the bar says about the file, such as "PNG · 286 KB". */
  facts?: string[];
};

function Bar({ children, open, facts }: { children?: ReactNode; open: string; facts?: string[] }) {
  return <div className="ad-bar">
    {facts?.map((fact) => <span key={fact} className="ad-chip">{fact}</span>)}
    {children}
    <a href={open} target="_blank" rel="noopener noreferrer" className="ad-open">Open in new tab <ExternalLink size={14} aria-hidden="true" /></a>
  </div>;
}

export function AssetStage({ type, title, sandbox, piece, page, video, thumbnail, image, facts }: StageProps) {
  const [phone, setPhone] = useState(false);
  const frame = <iframe src={page} sandbox={sandbox} title={title} referrerPolicy="no-referrer" />;
  const widths = <div className="ad-seg" role="group" aria-label="Width">
    <button type="button" aria-pressed={!phone} onClick={() => setPhone(false)}><Monitor size={15} aria-hidden="true" /> Desktop</button>
    <button type="button" aria-pressed={phone} onClick={() => setPhone(true)}><Smartphone size={15} aria-hidden="true" /> Phone</button>
  </div>;

  if (type === "image" && image) {
    return <section className="ad-stage" aria-label="Image">
      <Bar open={image} facts={facts} />
      {/* eslint-disable-next-line @next/next/no-img-element -- a signed preview file at its own size */}
      <div className="ad-picture"><img src={image} alt={title} /></div>
    </section>;
  }
  if (type === "video" && piece === "video" && video) {
    return <section className="ad-stage" aria-label="Video">
      <Bar open={video} facts={facts} />
      <video className="ad-player" src={video} poster={thumbnail} controls preload="metadata" />
    </section>;
  }
  if (type === "video" && piece === "thumbnail" && thumbnail) {
    return <section className="ad-stage" aria-label="Thumbnail">
      <Bar open={thumbnail} facts={facts} />
      {/* eslint-disable-next-line @next/next/no-img-element -- a signed preview file at its own size */}
      <div className="ad-picture" data-dark=""><img src={thumbnail} alt={`Thumbnail for ${title}`} /></div>
    </section>;
  }
  if (type === "email" || type === "template") {
    return <section className="ad-stage" aria-label="Email">
      <Bar open={page} facts={facts}>{widths}</Bar>
      <div className="ad-mail" data-phone={phone ? "" : undefined}>
        <div className="ad-device">
          {phone && <span className="ad-status-bar" aria-hidden="true"><span>9:41</span><i /></span>}
          {frame}
          {phone && <i className="ad-home" aria-hidden="true" />}
        </div>
      </div>
    </section>;
  }
  if (type === "page") {
    return <section className="ad-stage" aria-label="Page">
      <Bar open={page} facts={facts}>{widths}</Bar>
      <div className="ad-browser" data-phone={phone ? "" : undefined}>
        <span className="ad-chrome" aria-hidden="true"><i /><i /><i /><em>{title}</em></span>
        {frame}
      </div>
    </section>;
  }
  return <section className="ad-stage" aria-label={type === "video" ? "Script" : type === "image" ? "Images" : "Doc"}>
    <Bar open={page} facts={facts} />
    <div className="ad-paper">{frame}</div>
  </section>;
}
