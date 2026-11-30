"use client";

/** Displays a workspace record's cover using its saved artwork, logo, and colors when available. */

import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useState, type CSSProperties } from "react";

type CoverProps = {
  kind: "brand" | "playbook";
  name: string;
  description: string;
  artwork?: string;
  mark?: string;
  palette?: ReadonlyArray<[string, string]>;
  assetsHref?: string;
  brandLink?: { href: string; name: string };
};

export function RecordCover({ kind, name, description, artwork, mark, palette = [], assetsHref, brandLink }: CoverProps) {
  const [failedImage, setFailedImage] = useState<string>();
  const [failedMark, setFailedMark] = useState<string>();
  const cover = artwork && artwork !== failedImage ? artwork : "/document-covers/" + kind + ".webp";
  const showMark = mark && mark !== failedMark;
  const colors = palette.slice(0, 8);
  const specimen = showMark && cover !== artwork && colors.length > 0;
  return (
    <header className="record-cover" data-kind={kind} data-specimen={specimen ? "" : undefined}
      style={specimen ? { "--cover-swatch": colors[0][1], "--cover-paper": (colors[1] ?? colors[0])[1] } as CSSProperties : undefined}>
      <div className="record-cover-copy">
        {showMark && !specimen && <Image src={mark} alt="" width={52} height={52} className="record-cover-mark"
          unoptimized onError={() => setFailedMark(mark)} />}
        <h1>{name}</h1>
        {description && <p>{description}</p>}
        {brandLink && <Link className="record-cover-link" href={brandLink.href}>{brandLink.name}<ArrowUpRight size={15} aria-hidden="true" /></Link>}
      </div>
      <div className="record-cover-art">
        {specimen ? <div className="record-cover-specimen"><Image src={mark!} alt="" width={120} height={120} unoptimized
          onError={() => setFailedMark(mark)} /></div> :
          <Image src={cover} alt="" fill sizes="(max-width: 600px) 40vw, 400px" unoptimized
            data-fallback-art={cover !== artwork ? "" : undefined}
            onError={cover === artwork ? () => setFailedImage(artwork) : undefined} />}
        {assetsHref && colors.length > 0 && <Link className="record-cover-palette" href={assetsHref + "#brand-palette"}
          title="View brand palette" aria-label={"View brand palette: " + colors.map(([label, hex]) => label + " " + hex).join(", ")}>
          {colors.map(([label, hex]) => <i key={label} style={{ backgroundColor: hex }} title={label + " " + hex} />)}
          <span><ArrowUpRight size={14} aria-hidden="true" /></span>
        </Link>}
      </div>
    </header>
  );
}
