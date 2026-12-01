/** Short previews of what each research step saved, shown on the progress screen while the rest of the research runs. */

export type FindingStep = "brand" | "market" | "posts";

export type Finding = {
  step: FindingStep;
  title: string;
  summary: string;
  /** Chips: short labels such as the channels the brand was found on. */
  tags: string[];
  /** Up to three short highlights. */
  points: string[];
};

const maxSummary = 260;
const maxPoint = 160;

const platformNames: Record<string, string> = {
  x: "X", linkedin: "LinkedIn", youtube: "YouTube", tiktok: "TikTok", github: "GitHub", instagram: "Instagram",
  facebook: "Facebook", pinterest: "Pinterest", threads: "Threads", bluesky: "Bluesky", reddit: "Reddit",
  discord: "Discord", "product hunt": "Product Hunt", producthunt: "Product Hunt", "hacker news": "Hacker News",
};

/** A platform id or label as people write it: `linkedin` → "LinkedIn". */
export function platformName(label: string) {
  const key = label.trim().toLowerCase().replace(/[_-]+/g, " ");
  return platformNames[key] ?? platformNames[key.replace(/ /g, "")] ?? key.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** Markdown inline syntax removed: emphasis, code, links, and footnote-style references. */
export function plainText(markdown: string) {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut at a sentence or word boundary, with an ellipsis when anything was dropped. */
export function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const sentence = cut.search(/[.!?](?=\s)[^.!?]*$/);
  if (sentence > limit * 0.5) return cut.slice(0, sentence + 1);
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.5 ? cut.slice(0, space) : cut).replace(/[\s,;:—–-]+$/, "") + "…";
}

/** The first sentence, so a long bullet reads as one highlight. */
function firstSentence(text: string) {
  const match = /^.+?[.!?](?=\s+[A-Z(“"]|$)/.exec(text);
  return match ? match[0] : text;
}

type Section = { heading: string; level: number; body: string[] };

function sections(markdown: string): Section[] {
  const result: Section[] = [{ heading: "", level: 0, body: [] }];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) result.push({ heading: plainText(heading[2]), level: heading[1].length, body: [] });
    else if (!fenced) result.at(-1)!.body.push(line);
  }
  return result;
}

/** Top-level list items, with wrapped continuation lines joined. */
function bullets(lines: string[]) {
  const items: string[] = [];
  let current: string | null = null;
  for (const line of lines) {
    const item = /^[-*+]\s+(.*)$/.exec(line) ?? /^\d+[.)]\s+(.*)$/.exec(line);
    if (item) {
      if (current !== null) items.push(current);
      current = item[1];
    } else if (current !== null && /^\s+\S/.test(line)) {
      current += " " + line.trim();
    } else {
      if (current !== null) items.push(current);
      current = null;
    }
  }
  if (current !== null) items.push(current);
  return items.map(plainText).filter(Boolean);
}

/** Paragraphs that are not lists, tables, quotes, or rules. */
function paragraphs(lines: string[]) {
  const result: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length) result.push(plainText(current.join(" ")));
    current = [];
  };
  for (const line of lines) {
    if (!line.trim() || /^\s*([-*+]\s|\d+[.)]\s|\||>|---|\*\*\*|<)/.test(line)) flush();
    else current.push(line.trim());
  }
  flush();
  return result.filter(Boolean);
}

const numbering = /^(\d+(\.\d+)*[.)]|\d+(\.\d+)+|[IVX]+\.)\s+/;
const skipHeadings = /^(sources?|references?|method(ology)?|notes?|appendix|open questions|contents)\b/i;

/** Market highlights: the report's finding headlines, and its first takeaway. */
export function marketFinding(markdown: string): Finding | null {
  const all = sections(markdown);
  const usable = all.filter(({ heading }) => heading && !skipHeadings.test(heading.replace(numbering, "")));
  // Reports headline each finding as a sub-heading; fall back to section names.
  const findings = usable.filter(({ level }) => level === 3);
  const headlines = (findings.length >= 2 ? findings : usable.filter(({ level }) => level === 2))
    .map(({ heading }) => heading.replace(numbering, "").trim())
    .filter(Boolean);
  const takeaway = all.flatMap(({ body }) => paragraphs(body))
    .find((text) => /^(read|takeaway|so what|bottom line|summary|key takeaway)\s*[:—–-]/i.test(text));
  const summary = takeaway?.replace(/^[^:—–-]+[:—–-]\s*/, "") ?? "";
  if (!headlines.length && !summary) return null;
  return {
    step: "market", title: "Your market", summary: clip(summary, maxSummary), tags: [],
    points: headlines.slice(0, 3).map((text) => clip(text, maxPoint)),
  };
}

/** Social highlights from the creatives summary: what was collected, where, and the first notes for strategy. */
export function postsFinding(markdown: string): Finding | null {
  const all = sections(markdown);
  const stats = /\*\*Posts:\*\*\s*([^·\n]+)/.exec(markdown)?.[1]?.trim();
  const coverage = all.find(({ heading }) => /^coverage$/i.test(heading))?.body ?? [];
  const tags = coverage.flatMap((line) => {
    const cells = line.split("|").slice(1, -1).map((cell) => plainText(cell));
    const records = Number.parseInt(cells[2] ?? "", 10);
    return cells.length >= 3 && !/\(ads\)/i.test(cells[0]) && records > 0 ? [platformName(cells[0])] : [];
  });
  const notes = bullets(all.find(({ heading }) => /notes for strategy/i.test(heading))?.body ?? []);
  const patterns = bullets(all.find(({ heading }) => /winning patterns/i.test(heading))?.body ?? []);
  const points = [...notes, ...patterns].slice(0, 3).map((text) => clip(firstSentence(text), maxPoint));
  if (!stats && !points.length) return null;
  return {
    step: "posts", title: "Your social posts", summary: stats ? `Collected ${stats.replace(/\s+/g, " ")}.` : "",
    tags: [...new Set(tags)], points,
  };
}

type BrandRecord = {
  name: string;
  description: string;
  channels?: { label: string; status: string }[];
  launches?: { label: string; status: string }[];
  signals?: { label: string; status: string }[];
};

/** What the brand step saved: the one-line description and where the brand was found. */
export function brandFinding(brand: BrandRecord | undefined): Finding | null {
  if (!brand) return null;
  const summary = clip(plainText(brand.description), maxSummary);
  const verified = (items?: { label: string; status: string }[]) =>
    [...new Set((items ?? []).filter(({ status }) => status === "verified").map(({ label }) => platformName(label)))];
  const tags = verified(brand.channels);
  const launches = verified(brand.launches);
  const tools = (brand.signals ?? []).filter(({ status }) => status === "observed").map(({ label }) => platformName(label));
  const points = [
    launches.length ? `Launched on ${listOf(launches)}` : "",
    tools.length ? `Your site uses ${listOf(tools)}` : "",
  ].filter(Boolean);
  if (!summary && !tags.length && !points.length) return null;
  const name = brand.name.trim();
  return { step: "brand", title: name ? `What ${name} does` : "Your brand", summary, tags, points };
}

function listOf(items: string[]) {
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}
