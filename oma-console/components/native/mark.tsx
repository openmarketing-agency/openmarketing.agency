/** A platform's mark: its logo from the kit, its coloured tile, or a globe for anything else (directories). */

import type { ReactNode } from "react";
import { Camera, Globe, Hash, Mail } from "lucide-react";

import { logos } from "@/components/design-system";

/** Platforms without a logo in the kit get a tile in their own colour, never a made-up logo. */
const tiles: Record<string, { glyph: ReactNode; tone: string }> = {
  instagram: { glyph: <Camera strokeWidth={2.4} />, tone: "instagram" },
  facebook: { glyph: <span className="np-tile-letter">f</span>, tone: "facebook" },
  slack: { glyph: <Hash strokeWidth={2.6} />, tone: "slack" },
  email: { glyph: <Mail strokeWidth={2.4} />, tone: "email" },
  listmonk: { glyph: <Mail strokeWidth={2.4} />, tone: "email" },
  "hacker-news": { glyph: <span className="np-tile-letter">Y</span>, tone: "hacker-news" },
  hackernews: { glyph: <span className="np-tile-letter">Y</span>, tone: "hacker-news" },
  threads: { glyph: <span className="np-tile-letter">@</span>, tone: "threads" },
  bluesky: { glyph: <span className="np-tile-letter">b</span>, tone: "bluesky" },
  telegram: { glyph: <span className="np-tile-letter">t</span>, tone: "telegram" },
  pinterest: { glyph: <span className="np-tile-letter">P</span>, tone: "pinterest" },
};

function logoSrc(platform: string) {
  const key = platform === "twitter" ? "x" : platform;
  return (logos as Record<string, { src: string | null } | undefined>)[key]?.src ?? undefined;
}

export function PlatformMark({ platform, size = 18, className }: { platform: string; size?: number; className?: string }) {
  const src = logoSrc(platform);
  // Logos are static files from public/; next/image adds nothing at this size.
  // eslint-disable-next-line @next/next/no-img-element
  if (src) return <img src={src} alt="" aria-hidden="true" className={"np-mark" + (className ? " " + className : "")} style={{ height: size }} />;
  const tile = tiles[platform];
  if (tile) return <span aria-hidden="true" className={"np-tile" + (className ? " " + className : "")} data-tone={tile.tone}
    style={{ width: size, height: size }}>{tile.glyph}</span>;
  return <Globe aria-hidden="true" size={size} className={"np-mark np-mark-any" + (className ? " " + className : "")} />;
}
