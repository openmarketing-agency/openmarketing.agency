/** A white chip naming a channel or a tool, with its mark when the design system has one. */

import { BookOpen, Globe, Mail, PenLine, type LucideIcon } from "lucide-react";

import { logos } from "./art";

const icons: [RegExp, LucideIcon][] = [
  [/^(website|site|web)$/i, Globe], [/blog/i, PenLine], [/newsletter|email/i, Mail], [/docs|documentation/i, BookOpen],
];

/** A channel's mark: its logo when the design system has one, else a fitting icon, else its first letter. */
export function ChannelMark({ name, size = 15 }: { name: string; size?: number }) {
  const logo = logos[name.toLowerCase().replace(/[^a-z]/g, "")]?.src;
  const Icon = logo ? null : icons.find(([pattern]) => pattern.test(name))?.[1];
  // Channel marks from public/; next/image would add nothing here.
  // eslint-disable-next-line @next/next/no-img-element
  return logo ? <img src={logo} alt="" />
    : Icon ? <Icon size={size} strokeWidth={2} aria-hidden="true" />
      : <span className="ds-chip-letter" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</span>;
}

export function ChannelChip({ name }: { name: string }) {
  return <span className="ds-chip"><ChannelMark name={name} />{name}</span>;
}
