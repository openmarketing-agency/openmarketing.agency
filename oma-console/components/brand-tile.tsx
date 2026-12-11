/** The brand's tile: the company's icon when it has one that loads, else its name's first letter on navy. */

"use client";

import { useState } from "react";
import Image from "next/image";

import { brandInitial } from "@/lib/brand-words";

export function BrandTile({ name, icon, size }: { name: string; icon?: string; size?: "big" | "hero" }) {
  const [failed, setFailed] = useState<string>();
  const shown = icon && icon !== failed ? icon : undefined;
  return (
    <span className={size ? `brt ${size}` : "brt"} data-icon={shown ? "" : undefined} aria-hidden="true">
      {shown
        ? <Image src={shown} alt="" fill sizes={size === "hero" ? "84px" : "48px"} unoptimized onError={() => setFailed(shown)} />
        : brandInitial(name)}
    </span>
  );
}
