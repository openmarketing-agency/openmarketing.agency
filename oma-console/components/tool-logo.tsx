/** A campaign tool's logo: the design system's own, else Composio's, else the tool's first letter. */

"use client";

import { useState } from "react";

import { logos } from "@/components/design-system";
import type { ToolIntegration } from "@/lib/server/agent-workspace";

function logoOf(row: Pick<ToolIntegration, "id" | "composio">) {
  return logos[row.id]?.src ?? (row.composio ? `https://logos.composio.dev/api/${row.composio.replace(/^_/, "")}` : undefined);
}

export function ToolLogo({ row, letterClass }: { row: Pick<ToolIntegration, "id" | "name" | "composio">; letterClass: string }) {
  const [broken, setBroken] = useState(false);
  const src = logoOf(row);
  if (!src || broken) return <span className={letterClass} aria-hidden="true">{row.name.trim().slice(0, 1)}</span>;
  // Tool logos come from the design system or Composio's own CDN.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}
