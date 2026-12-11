/**
 * The brand's tile: the company's icon once it has loaded, else its name's first letter on navy. The letter stays
 * while the icon loads, so the tile is never blank, and it stays when the icon can't be shown.
 */

"use client";

import { useState } from "react";
import Image from "next/image";

import { brandInitial } from "@/lib/brand-words";

export function BrandTile({ name, icon, size }: { name: string; icon?: string; size?: "big" | "hero" }) {
  const [result, setResult] = useState<{ icon: string; loaded: boolean }>();
  const loaded = icon && result?.icon === icon ? result.loaded : undefined;
  return (
    <span className={size ? `brt ${size}` : "brt"} data-icon={loaded ? "" : undefined} aria-hidden="true">
      {!loaded && brandInitial(name)}
      {icon && loaded !== false && (
        <Image src={icon} alt="" fill sizes={size === "hero" ? "84px" : "48px"} unoptimized
          onLoad={() => setResult({ icon, loaded: true })} onError={() => setResult({ icon, loaded: false })} />
      )}
    </span>
  );
}
