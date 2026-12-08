/** Agents as clay faces: one face, or an overlapping stack of a team with its lead first. */

import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

import { crew, figures, type CrewName } from "./art";

const faces = Object.keys(crew) as CrewName[];

// The first pattern that matches a role names its face.
const roleFaces: [RegExp, CrewName][] = [
  [/lead|orchestrat|manager of/i, "lead"],
  [/video|film|design|creative|visual|\bart\b/i, "video"],
  [/social|community/i, "social"],
  [/outreach|\bpr\b|partner|link build|backlink/i, "outreach"],
  // Whole words, so a "researcher" is not mistaken for search work.
  [/seo|\bsearch|\bgeo\b|technical|audit|optimi[sz]/i, "seo"],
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

/** An agent's whole-body figure, or its round face when it has none. */
export function CrewFigure({ role, height, className }: { role: string; height: number; className?: string }) {
  const name = crewFace(role);
  const figure = (figures as Partial<Record<CrewName, { src: string | null }>>)[name];
  if (!figure?.src) return <CrewAvatar role={role} size={Math.round(height * 0.8)} className={className} title="" />;
  // A decorative picture from public/; next/image would add nothing here.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={cn("ds-figure", className)} src={figure.src} alt="" style={{ height }} />;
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
