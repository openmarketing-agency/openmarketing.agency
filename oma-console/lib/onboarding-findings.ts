/** Short previews of what each research step saved, shown on the progress screen while the rest of the research runs. */

export type FindingStep = "brand" | "market" | "search" | "posts" | "playbook";

/** A labelled list of highlights, such as the market's key facts. */
export type FindingGroup = { label: string; items: string[] };

/** A headline number from the market report, such as "$97.2B" for "US footwear". */
export type MarketStat = { value: string; label: string; note: string };

/** One of the brand's own collected posts. `media` is the console path of its first image. */
export type PostPreview = {
  key: string; url: string; title: string; platform: string;
  likes: number | null; comments: number | null; views: number | null; winner: boolean; media: string | null;
};

/** A drafted campaign: what it's for, its agents with the lead first, and the tools to connect before it runs. */
export type CampaignPreview = {
  id: string; name: string; description: string; team: { role: string; lead: boolean }[]; tools: string[];
};

/** A keyword group from the search foundation: what buyers search for, and why. */
export type SearchTheme = { name: string; intent: string; seeds: string[] };

/** The search foundation's structured record, as oma-agent's `/workspace/onboarding/search` returns it. */
export type SearchFoundation = {
  asOf: string;
  maturity: "new" | "growing" | "established" | "";
  hosts: { host: string; searchConsole: string }[];
  pages: { type: string; count: number | null }[];
  keywordSource: string;
  keywords: SearchTheme[];
  competitors: string[];
  gaps: string[];
};

export type Finding = {
  step: FindingStep;
  title: string;
  summary: string;
  /** Chips: short labels such as the channels the brand was found on. */
  tags: string[];
  groups: FindingGroup[];
  stats?: MarketStat[];
  themes?: SearchTheme[];
  posts?: PostPreview[];
  campaigns?: CampaignPreview[];
  /** The step saved a full report the screen can open in place. */
  report?: boolean;
};

// Limits only guard against runaway text; highlights are chosen to be short, not cut to fit.
const maxSummary = 420;
const maxPoint = 260;

const platformNames: Record<string, string> = {
  x: "X", linkedin: "LinkedIn", youtube: "YouTube", tiktok: "TikTok", github: "GitHub", instagram: "Instagram",
  facebook: "Facebook", pinterest: "Pinterest", threads: "Threads", bluesky: "Bluesky", reddit: "Reddit",
  discord: "Discord", "product hunt": "Product Hunt", producthunt: "Product Hunt", "hacker news": "Hacker News",
  googletagmanager: "Google Tag Manager", "google tag manager": "Google Tag Manager", gtm: "Google Tag Manager",
  googleanalytics: "Google Analytics", ga4: "Google Analytics", metapixel: "Meta Pixel", microsoftclarity: "Microsoft Clarity",
  hubspot: "HubSpot", linkedininsight: "LinkedIn Insight Tag", "linkedin insight": "LinkedIn Insight Tag",
  tiktokpixel: "TikTok Pixel", "tiktok pixel": "TikTok Pixel",
};

/** A platform id or label as people write it: `linkedin` → "LinkedIn", `socials/x` → "X". */
export function platformName(label: string) {
  const key = label.trim().toLowerCase().replace(/^(socials?|organic)\//, "").replace(/[_-]+/g, " ");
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

/** Top-level list items, with wrapped continuation lines joined, as written. */
function rawBullets(lines: string[]) {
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
  return items;
}

// Evidence labels such as "**Fact —**" open a bullet without saying anything themselves.
const evidenceLabel = /^(fact|estimate|estimates|inference|interpretation|source|note)\b[^*]{0,24}$/i;
// Post ids and taxonomy codes, such as "(DgZqULSoUpG, DgXJhXioVSO)" or "(feature_demo)", mean nothing to a reader.
const codes = /\s*\((?=[^)]*(?:\b[a-z]+_[a-z_]+\b|\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])[A-Za-z0-9_-]{10,12}\b))[^)]*\)/g;

/** A bullet as one readable highlight: its bold lead when it has one, otherwise its first sentence. */
function highlight(raw: string) {
  const lead = /^\*\*(.+?)\*\*/.exec(raw.trim())?.[1]?.trim();
  if (lead && !evidenceLabel.test(lead.replace(/[\s:—–-]+$/, "")) && lead.length >= 12) {
    return clip(plainText(lead).replace(/[\s:—–-]+$/, "").replace(codes, ""), maxPoint);
  }
  const text = plainText(raw.replace(/^\*\*[^*]{0,30}\*\*\s*/, (label) => evidenceLabel.test(plainText(label).replace(/[\s:—–-]+$/, "")) ? "" : label));
  return clip(firstSentence(text).replace(codes, ""), maxPoint);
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
const skipHeadings = /^(sources?|references?|method(ology)?|notes?|appendix|open questions|contents|estimates?|coverage|limits|conflicts|caveats)\b/i;

const implications = /what (this|it) means|implications?|so what|takeaways?|recommendations?|for (the )?campaigns?/i;

/** Market highlights: the report's headline facts, and what they mean for the brand. */
export function marketFinding(markdown: string): Finding | null {
  const all = sections(markdown);
  const usable = all.filter(({ heading }) => !skipHeadings.test(heading.replace(numbering, "")));
  const meaning = usable.filter(({ heading }) => implications.test(heading));
  const evidence = usable.filter((section) => !meaning.includes(section));
  // Reports headline findings as sub-headings, or as a bold lead on each bullet.
  const subheadings = evidence.filter(({ level }) => level === 3).map(({ heading }) => heading.replace(numbering, "").trim());
  const leads = evidence.flatMap(({ body }) => rawBullets(body).filter((raw) => /^\*\*/.test(raw.trim())).map(highlight));
  const facts = [...new Set([...(subheadings.length >= 2 ? subheadings : []), ...leads])].filter(Boolean).slice(0, 3);
  const means = [...new Set(meaning.flatMap(({ body }) => rawBullets(body).map(highlight)))].filter(Boolean).slice(0, 3);
  const takeaway = all.flatMap(({ body }) => paragraphs(body))
    .find((text) => /^(read|takeaway|so what|bottom line|summary|key takeaway)\s*[:—–-]/i.test(text));
  const summary = takeaway?.replace(/^[^:—–-]+[:—–-]\s*/, "") ?? "";
  const groups = [
    { label: "Key facts", items: facts },
    { label: "What it means for you", items: means },
  ].filter(({ items }) => items.length);
  const stats = marketStats(markdown);
  if (!groups.length && !summary && !stats.length) return null;
  return { step: "market", title: "Your market", summary: clip(summary, maxSummary), tags: [], groups, stats, report: true };
}

const money = /(?:USD|US\$|\$|€|EUR|£|GBP)\s?([\d,]+(?:\.\d+)?)\s?(trillion|billion|million|bn|tn|[TBMK])\b/i;
const growth = /(\d+(?:\.\d+)?)(?:\s?[–-]\s?(\d+(?:\.\d+)?))?\s?%/;
const scale: Record<string, string> = { trillion: "T", tn: "T", t: "T", billion: "B", bn: "B", b: "B", million: "M", m: "M", k: "K" };

/** "USD 97.16B (2025)" → "$97.2B". Other currencies keep their sign. */
function amount(text: string) {
  const match = money.exec(text);
  if (!match) return "";
  const sign = /€|EUR/i.test(match[0]) ? "€" : /£|GBP/i.test(match[0]) ? "£" : "$";
  const value = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return "";
  const shown = value >= 100 ? Math.round(value).toString() : Number(value.toFixed(1)).toString();
  return sign + shown + scale[match[2].toLowerCase()];
}

/** Up to three headline numbers from the report's first market-size table: the first row, the fastest grower, then the next. */
export function marketStats(markdown: string): MarketStat[] {
  const lines = markdown.split(/\r?\n/);
  for (let start = 0; start < lines.length; start++) {
    if (!/^\s*\|/.test(lines[start]) || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[start + 1] ?? "")) continue;
    const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => plainText(cell));
    const header = cells(lines[start]).map((cell) => cell.toLowerCase());
    const valueAt = header.findIndex((cell) => /value|size|market|revenue|sales|2025|2026/.test(cell) && !/forecast|source|type/.test(cell));
    const growthAt = header.findIndex((cell) => /cagr|growth/.test(cell));
    if (valueAt <= 0) continue;
    const rows = [];
    for (let index = start + 2; index < lines.length && /^\s*\|/.test(lines[index]); index++) {
      const row = cells(lines[index]);
      const value = amount(row[valueAt] ?? "");
      const label = row[0]?.replace(/\s*\([^)]*\)\s*$/, "").trim() ?? "";
      if (!value || !label || /alternate|alt\.|narrow/i.test(row[0] ?? "")) continue;
      const rate = growthAt >= 0 ? growth.exec(row[growthAt] ?? "") : null;
      const top = rate ? Number(rate[2] ?? rate[1]) : 0;
      rows.push({ value, label, top, note: rate ? `Growing ${Number(rate[2] ?? rate[1])}% a year` : "" });
    }
    if (!rows.length) continue;
    const fastest = rows.slice(1).reduce((best, row) => row.top > best.top ? row : best, rows[1] ?? rows[0]);
    const picked = [...new Set([rows[0], fastest, ...rows.slice(1)])].slice(0, 3);
    return picked.map(({ value, label, note }) => ({ value, label, note }));
  }
  return [];
}

/** Social highlights from the creatives summary: what was collected, where, and what is working. */
export function postsFinding(markdown: string): Finding | null {
  const all = sections(markdown);
  const posts = /\*\*Posts:\*\*\s*(\d+)(?:\s+posts?)?\s+across\s+(\d+)\s+platforms?/i.exec(markdown);
  const winners = Number.parseInt(/\*\*Winners:\*\*\s*(\d+)/i.exec(markdown)?.[1] ?? "0", 10);
  const coverage = all.find(({ heading }) => /^coverage$/i.test(heading))?.body ?? [];
  const tags = coverage.flatMap((line) => {
    const cells = line.split("|").slice(1, -1).map((cell) => plainText(cell));
    const records = Number.parseInt(cells[2] ?? "", 10);
    return cells.length >= 3 && !/\(ads\)|^ads\//i.test(cells[0]) && records > 0 ? [platformName(cells[0])] : [];
  });
  const notes = rawBullets(all.find(({ heading }) => /notes for strategy/i.test(heading))?.body ?? []).map(highlight);
  const patterns = rawBullets(all.find(({ heading }) => /winning patterns/i.test(heading))?.body ?? []).map(highlight);
  const working = [...new Set([...notes, ...patterns])].filter(Boolean).slice(0, 3);
  if (!posts && !working.length) return null;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const summary = posts
    ? `Collected ${count(Number(posts[1]), "post", "posts")} across ${count(Number(posts[2]), "platform", "platforms")}`
      + (winners > 0 ? `, with ${count(winners, "clear top performer", "clear top performers")}.` : ".")
    : "";
  return {
    step: "posts", title: "Your social posts", summary, tags: [...new Set(tags)],
    groups: working.length ? [{ label: "What we noticed", items: working }] : [], report: true,
  };
}

type BrandRecord = {
  name: string;
  description: string;
  knowledge?: string;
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
  const groups = [
    { label: "Launches", items: launches.length ? [`Launched on ${listOf(launches)}`] : [] },
    { label: "On your site", items: tools.length ? [`Uses ${listOf(tools)}`] : [] },
  ].filter(({ items }) => items.length);
  if (!summary && !tags.length && !groups.length) return null;
  const name = brand.name.trim();
  return {
    step: "brand", title: name ? `What ${name} does` : "Your brand", summary, tags, groups,
    report: Boolean(brand.knowledge?.trim()),
  };
}

function listOf(items: string[]) {
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

const maturityLead = { new: "A new search presence", growing: "A growing search presence", established: "An established search presence" };
const pageNames: Record<string, [string, string]> = { blog: ["Blog post", "Blog posts"], docs: ["Docs page", "Docs pages"] };

/** "product", 11 → "Product pages". */
function pageLabel(type: string, count: number) {
  const [one, many] = pageNames[type] ?? [`${type[0].toUpperCase()}${type.slice(1)} page`, `${type[0].toUpperCase()}${type.slice(1)} pages`];
  return count === 1 ? one : many;
}

/** The search foundation in brief: where the brand publishes, its pages by type, what buyers search, who ranks, and what to fix first. */
export function searchFinding(record: SearchFoundation | null, report: boolean): Finding | null {
  if (!record) return report ? { step: "search", title: "Your search footprint", summary: "", tags: [], groups: [], report } : null;
  const hosts = record.hosts.map(({ host }) => host);
  const verified = record.hosts.filter(({ searchConsole }) => searchConsole === "verified").length;
  const unlinked = hosts.length > 0 && record.hosts.every(({ searchConsole }) => searchConsole === "not_covered" || searchConsole === "not_connected");
  const coverage = unlinked ? "Search Console isn’t connected yet"
    : verified > 0 && verified < hosts.length ? `Search Console covers ${verified} of ${hosts.length} sites` : "";
  const source = record.keywordSource === "public_serp" ? "demand comes from public search results" : "";
  const lead = `${record.maturity ? maturityLead[record.maturity] : "Your search presence"}${hosts.length ? ` on ${listOf(hosts)}` : ""}.`;
  const detail = coverage && source ? `${coverage}, so ${source}.` : coverage ? `${coverage}.` : source ? `Demand comes from public search results.` : "";
  const counts = new Map<string, number>();
  for (const { type, count } of record.pages) if (count !== null) counts.set(type, (counts.get(type) ?? 0) + count);
  const stats = [...counts].sort(([, a], [, b]) => b - a).slice(0, 3)
    .map(([type, count]) => ({ value: String(count), label: pageLabel(type, count), note: "" }));
  const themes = record.keywords.slice(0, 4).map(({ name, intent, seeds }) => ({
    name, intent: intent ? intent[0].toUpperCase() + intent.slice(1) : "", seeds,
  }));
  const gaps = record.gaps.map((gap) => clip(gap, maxPoint)).slice(0, 3);
  return {
    step: "search", title: "Your search footprint", summary: clip(`${lead} ${detail}`.trim(), maxSummary),
    tags: record.competitors.slice(0, 8), groups: gaps.length ? [{ label: "Fix first", items: gaps }] : [], stats, themes, report,
  };
}

const priorities = /^(\d+[.)]?\s+)?priorit/i;

/** The playbook's one-line focus, its priorities, and the campaigns it drafted. */
export function playbookFinding(playbook: { name: string; description: string; strategy: string } | undefined, campaigns: CampaignPreview[]): Finding | null {
  if (!playbook && !campaigns.length) return null;
  const all = sections(playbook?.strategy ?? "");
  const start = all.findIndex(({ heading }) => priorities.test(heading));
  const items: string[] = [];
  if (start >= 0) {
    const parent = all[start].level;
    for (const section of all.slice(start + 1)) {
      if (section.level <= parent) break;
      if (section.level === parent + 1) items.push(clip(section.heading.replace(numbering, "").trim(), maxPoint));
    }
    // Priorities written as a list instead of sub-headings.
    if (!items.length) items.push(...rawBullets(all[start].body).map(highlight));
  }
  return {
    step: "playbook", title: playbook?.name.trim() || "Your playbook", summary: clip(plainText(playbook?.description ?? ""), maxSummary),
    tags: [], groups: items.length ? [{ label: "Priorities", items: items.filter(Boolean).slice(0, 4) }] : [],
    campaigns, report: Boolean(playbook?.strategy.trim()),
  };
}
