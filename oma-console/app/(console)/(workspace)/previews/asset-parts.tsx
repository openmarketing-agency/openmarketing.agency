/** The pieces the Assets grid and an asset's own page share: the type badge, the status pill and the card's picture. */

import Image from "next/image";
import { Clapperboard, FileText, Image as Picture, LayoutTemplate, Mail, PanelsTopLeft, Play, ScrollText } from "lucide-react";

import { typeLabels, type AssetStatus, type AssetType, type LibraryAsset } from "@/lib/asset-library";

import { LiveFrame } from "./live-frame";

const icons = { email: Mail, video: Clapperboard, image: Picture, page: PanelsTopLeft, doc: FileText, template: LayoutTemplate };

export function TypeIcon({ type, size = 14 }: { type: AssetType; size?: number }) {
  const Icon = icons[type];
  return <Icon size={size} strokeWidth={2.4} aria-hidden="true" />;
}

/** The type in a pill: "Email", or a doc's own kind, such as "Brief". */
export function TypeBadge({ type, kind, className = "al-type" }: { type: AssetType; kind?: string; className?: string }) {
  return <span className={className}><TypeIcon type={type} />{kind ?? typeLabels[type]}</span>;
}

export function StatusPill({ status }: { status: AssetStatus }) {
  return <span className="al-status" data-tone={status.tone}>{status.text}</span>;
}

export const seconds = (value: string) => {
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time / 1000;
};

const posters = [
  "linear-gradient(135deg, #0a2530, #2e5262)", "linear-gradient(135deg, #24175e, #6b4ee6)",
  "linear-gradient(135deg, #0a6e7e, #2e5262)", "linear-gradient(135deg, #f39a78, #e2572b)",
];
const poster = (name: string) => posters[[...name].reduce((sum, letter) => (sum + letter.charCodeAt(0)) % 997, 0) % posters.length];

/** The width each kind of page lays out at before it is scaled to its card: an email's 600 pixels, a doc's, a site's. */
const frameWidths: Record<AssetType, number> = { email: 600, template: 600, doc: 760, video: 760, page: 1024, image: 760 };

/** The asset's own page, scaled down; a drawn stand-in when it has no page to show. */
function Live({ asset }: { asset: LibraryAsset }) {
  if (asset.page) {
    return <LiveFrame src={asset.page} width={frameWidths[asset.type]} title={asset.title} scripts={asset.type === "page"} />;
  }
  return <span className="al-stand-in"><b>{asset.title}</b><i className="al-ln" /><i className="al-ln" /><i className="al-ln" data-short="" /></span>;
}

/** The card's picture: the asset itself, as it will look, in the frame of its kind: a mail, a paper or a browser window. */
export function AssetThumb({ asset }: { asset: LibraryAsset }) {
  const { type, title } = asset;
  if (type === "image") {
    return <span className="al-th al-th-image" style={asset.image ? undefined : { background: poster(asset.name) }}>
      {asset.image ? <Image src={asset.image} alt="" fill sizes="320px" unoptimized /> : <b>{title}</b>}
    </span>;
  }
  if (type === "video" && asset.recorded) {
    return <span className="al-th al-th-video" style={asset.image || asset.video ? undefined : { background: poster(asset.name) }}>
      {asset.image ? <Image src={asset.image} alt="" fill sizes="320px" unoptimized />
        : asset.video ? <video src={`${asset.video}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" />
        : <b>{title}</b>}
      <span className="al-play"><Play size={20} fill="currentColor" strokeWidth={0} aria-hidden="true" /></span>
    </span>;
  }
  if (type === "video") {
    return <span className="al-th al-th-doc" data-script="">
      <span className="al-paper"><Live asset={asset} /></span>
      <span className="al-note"><ScrollText size={14} strokeWidth={2.4} aria-hidden="true" />Script ready, not recorded yet</span>
    </span>;
  }
  if (type === "page") {
    return <span className="al-th al-th-page">
      <span className="al-win">
        <span className="al-bar"><i /><i /><i /><em>{title}</em></span>
        <span className="al-view"><Live asset={asset} /></span>
      </span>
    </span>;
  }
  if (type === "email" || type === "template") {
    return <span className="al-th al-th-email" data-template={type === "template" ? "" : undefined}>
      <span className="al-sheet"><Live asset={asset} /></span>
    </span>;
  }
  return <span className="al-th al-th-doc"><span className="al-paper"><Live asset={asset} /></span></span>;
}
