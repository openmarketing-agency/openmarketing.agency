/** How a drafted campaign looks on the onboarding screens: its clay colour, its object, and a short word for its tile. */

import type { ClayTone, ObjectName } from "@/components/design-system";

const looks: { tone: ClayTone; object: ObjectName }[] = [
  { tone: "peach", object: "boat" }, { tone: "lilac", object: "wheel" }, { tone: "sky", object: "posts" },
  { tone: "lemon", object: "lighthouse" }, { tone: "mint", object: "beacon" },
];

/** Campaigns take the looks in turn, so neighbours never match. */
export function campaignLook(index: number) {
  return looks[index % looks.length];
}

/** A saved campaign's clay colour, from its place in the workspace's list: its dashboard card and page share it. */
const savedTones: ClayTone[] = ["lilac", "sky", "lemon", "peach", "mint"];
export function campaignTone(index: number) {
  return savedTones[Math.max(0, index) % savedTones.length];
}

// The first pattern that matches a campaign's name gives its word. Order matters: "AI search" is GEO, not SEO.
const words: [RegExp, string][] = [
  [/\bai\b.*(search|answer|citation)|\bgeo\b|citation|llm/i, "GEO"],
  [/technical|site health|crawl|index/i, "Tech SEO"],
  [/\bpr\b|authority|backlink|outreach|press/i, "PR"],
  [/social|community/i, "Social"],
  [/launch|release/i, "Launch"],
  [/email|newsletter/i, "Email"],
  [/director|listing/i, "Listings"],
  [/discord/i, "Discord"],
  [/\bseo\b|search|content|commercial page/i, "SEO"],
  [/\bads?\b|paid|ppc/i, "Ads"],
  [/video|youtube/i, "Video"],
];

/**
 * "AI Search & Citations" → "GEO". A name no pattern knows is tried against its description, such as a newsletter's,
 * and then gives its longest word, such as "Partnerships" → "Partnersh".
 */
export function campaignWord(name: string, description = "") {
  const known = words.find(([pattern]) => pattern.test(name)) ?? words.find(([pattern]) => pattern.test(description));
  if (known) return known[1];
  const longest = name.split(/[^A-Za-z]+/).filter((word) => word.length > 2).sort((a, b) => b.length - a.length)[0];
  return longest ? (longest[0].toUpperCase() + longest.slice(1).toLowerCase()).slice(0, 9) : "Plan";
}

const counts = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

/** "Five campaigns", "One campaign", "12 campaigns". */
export function campaignCount(count: number) {
  return `${counts[count] ?? count} ${count === 1 ? "campaign" : "campaigns"}`;
}
