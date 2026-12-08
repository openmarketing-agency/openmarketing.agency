/** Agents as clay faces: one face, or an overlapping stack of a team with its lead first. */

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

import { crew, type CrewName } from "./art";

const faces = Object.keys(crew) as CrewName[];

// The first pattern that matches a role names its face.
const roleFaces: [RegExp, CrewName][] = [
  [/lead|orchestrat|manager of/i, "lead"],
  [/video|film|design|creative|visual|art/i, "video"],
  [/social|community/i, "social"],
  [/outreach|\bpr\b|partner|link build|backlink/i, "outreach"],
  [/seo|search|geo|technical|audit|optimi[sz]/i, "seo"],
  [/writ|copy|content|editor|blog/i, "writer"],
  [/publish|schedul|distribut/i, "publisher"],
  [/research|analy|insight/i, "researcher"],
];

/** The face for an agent role, such as "SEO specialist". Unknown roles always get the same face as before. */
export function crewFace(role: string): CrewName {
  const known = roleFaces.find(([pattern]) => pattern.test(role));
  if (known) return known[1];
  const hash = [...role].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7);
  return faces[hash % faces.length];
}

const acronyms = /\b(seo|geo|pr|ai|ux|ui|cms|crm)\b/gi;

/** "Seo specialist" → "SEO specialist". */
export function roleLabel(role: string) {
  return role.replace(acronyms, (word) => word.toUpperCase());
}

export function CrewAvatar({ role, size = 30, className, title }: { role: string; size?: number; className?: string; title?: string }) {
  const face = crew[crewFace(role)];
  return (
    <span className={cn("ds-avatar", className)} data-clay={face.tone} title={title ?? roleLabel(role)}
      style={{ "--avatar-size": `${size}px` } as CSSProperties}>
      {/* Small decorative pictures from public/; next/image would add nothing here. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={face.art.src ?? undefined} alt="" />
    </span>
  );
}

/** A team as overlapping faces. Pass roles with the lead first. */
export function CrewStack({ roles, size = 30, label }: { roles: string[]; size?: number; label?: string }) {
  return (
    <span className="ds-crew" style={{ "--avatar-size": `${size}px` } as CSSProperties}
      role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {roles.map((role, index) => <CrewAvatar key={`${role}-${index}`} role={role} size={size} />)}
    </span>
  );
}
