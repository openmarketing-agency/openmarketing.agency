"use client";

/** A brand or playbook's cover: a white clay card with its mark, name, description and palette, beside its artwork. */

import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { objects } from "@/components/design-system";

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
  const showArtwork = artwork && artwork !== failedImage;
  const showMark = mark && mark !== failedMark;
  const object = objects[kind].src ?? undefined;
  const colors = palette.slice(0, 8);
  return (
    <header className="record-cover" data-kind={kind} data-art={showArtwork ? "shot" : "object"}>
      <div className="record-cover-copy">
        <div className="record-cover-id">
          {/* The brand's own mark; without one, the artwork's clay object already says what this is. */}
          {showMark && <span className="record-cover-tile" aria-hidden="true">
            <Image src={mark} alt="" width={34} height={34} unoptimized onError={() => setFailedMark(mark)} />
          </span>}
          <span className="record-cover-kind">{kind === "brand" ? "Brand" : "Playbook"}</span>
        </div>
        <h1>{name}</h1>
        {description && <p>{description}</p>}
        {(brandLink || (assetsHref && colors.length > 0)) && <div className="record-cover-foot">
          {brandLink && <Link className="record-cover-link" href={brandLink.href}>For {brandLink.name}<ArrowUpRight size={14} strokeWidth={2.4} aria-hidden="true" /></Link>}
          {assetsHref && colors.length > 0 && <Link className="record-cover-palette" href={assetsHref + "#brand-palette"}
            aria-label={"View brand palette: " + colors.map(([label, hex]) => label + " " + hex).join(", ")}>
            <span className="record-cover-pebbles">
              {colors.map(([label, hex]) => <i key={label} style={{ backgroundColor: hex }} title={label + " " + hex} />)}
            </span>
            Palette<ArrowUpRight size={14} strokeWidth={2.4} aria-hidden="true" />
          </Link>}
        </div>}
      </div>
      <div className="record-cover-art">
        {showArtwork
          ? <Image src={artwork} alt="" fill sizes="(max-width: 700px) 90vw, 520px" unoptimized onError={() => setFailedImage(artwork)} />
          // Decorative clay object from public/.
          // eslint-disable-next-line @next/next/no-img-element
          : <img src={object} alt="" className="record-cover-object" />}
      </div>
    </header>
  );
}
