"use client";

/** A brand or playbook's cover: a white clay card with its mark, name, description and palette, beside its artwork. */

import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";

import { objects } from "@/components/design-system";
import { darkColor } from "@/lib/brand-board";

/** A brand's own board: its mark and name in its own typeface, on its main colour, with its palette. */
export type CoverBoard = { color: string; font?: { url: string; name: string } };

type CoverProps = {
  kind: "brand" | "playbook";
  name: string;
  description: string;
  artwork?: string;
  mark?: string;
  palette?: ReadonlyArray<[string, string]>;
  assetsHref?: string;
  brandLink?: { href: string; name: string };
  board?: CoverBoard;
};

/** Loads the brand's saved typeface for the board; until it loads, or if it can't, the console's display face shows. */
function useBrandFont(font: CoverBoard["font"]) {
  const [family, setFamily] = useState<string>();
  const url = font?.url;
  useEffect(() => {
    if (!url) return;
    // A variable font carries every weight; the range lets the board set its name at 800.
    const face = new FontFace("brand-board-" + url.split("/").at(-1), `url("${url}")`, { weight: "100 900" });
    let cancelled = false;
    void face.load().then(() => {
      if (cancelled) return;
      document.fonts.add(face);
      setFamily(face.family);
    }).catch(() => undefined);
    return () => { cancelled = true; document.fonts.delete(face); };
  }, [url]);
  return family;
}

export function RecordCover({ kind, name, description, artwork, mark, palette = [], assetsHref, brandLink, board }: CoverProps) {
  const [failedImage, setFailedImage] = useState<string>();
  const [failedMark, setFailedMark] = useState<string>();
  const showArtwork = artwork && artwork !== failedImage;
  const showMark = mark && mark !== failedMark;
  const showBoard = !showArtwork && kind === "brand" && board;
  const family = useBrandFont(showBoard ? board.font : undefined);
  const object = objects[kind].src ?? undefined;
  const colors = palette.slice(0, 8);
  return (
    <header className="record-cover" data-kind={kind} data-art={showArtwork ? "shot" : showBoard ? "board" : "object"}>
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
          : showBoard
            ? <div className="record-board" data-dark={darkColor(board.color) ? "" : undefined}
              style={{ "--board": board.color, ...family && { "--board-font": `"${family}"` } } as CSSProperties}>
              <div className="record-board-lockup">
                {showMark && <Image src={mark} alt="" width={60} height={60} unoptimized onError={() => setFailedMark(mark)} />}
                <span>{name}</span>
              </div>
              <div className="record-board-foot">
                {colors.length > 0 && <span className="record-board-swatches" aria-hidden="true">
                  {colors.map(([label, hex]) => <i key={label} style={{ backgroundColor: hex }} />)}
                </span>}
                {board.font && <span className="record-board-type"><b>Aa</b>{board.font.name}</span>}
              </div>
            </div>
            // Decorative clay object from public/.
            // eslint-disable-next-line @next/next/no-img-element
            : <img src={object} alt="" className="record-cover-object" />}
      </div>
    </header>
  );
}
