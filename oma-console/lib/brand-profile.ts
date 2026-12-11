/**
 * Reads what the Brand pages show from the saved records: the brand every campaign shares, its playbook, where people
 * find the brand, who it is for and what sets it apart. The agent writes the knowledge base; this only reads it.
 */

import type { List, ListItem, PhrasingContent, RootContent } from "mdast";
import { toString } from "mdast-util-to-string";

import { platformName } from "@/lib/onboarding-findings";
import { parseWorkspaceDocument } from "@/lib/workspace-document";
import type { AgentWorkspace, BrandAsset, SavedBrand, SavedCampaign } from "@/lib/server/agent-workspace";

/** The brand every campaign shares, its playbook, and the campaigns that follow that playbook. */
export function brandRecords(workspace: AgentWorkspace) {
  const brand = workspace.brands.at(0);
  const playbook = (brand && workspace.playbooks.find(({ brandId }) => brandId === brand.id)) ?? workspace.playbooks.at(0);
  const campaigns = playbook ? workspace.campaigns.filter(({ playbookId }) => playbookId === playbook.id) : workspace.campaigns;
  return { brand, playbook, campaigns };
}

function webUrl(value: string) {
  const url = URL.parse(value.trim());
  return url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : undefined;
}

const hostOf = (url: URL) => url.hostname.replace(/^www\./, "");

/** The brand's website, as its research found it. */
export function brandWebsite(brand: SavedBrand) {
  const site = brand.channels?.find(({ label, url }) => /^website$/i.test(label) && url);
  const url = site && webUrl(site.url);
  return url && { href: url.href, host: hostOf(url) };
}

const pictureTypes = /^image\/(?:png|jpeg|gif|webp|avif|svg\+xml)$/;

/** How well a saved picture serves as the company's icon: lower is better, undefined is not an icon. */
function iconRank({ category, label, file }: BrandAsset) {
  const name = (label || file.split("/").at(-1) || "").toLowerCase();
  if (category === "icons") return /app[-_ ]?icon|apple[-_ ]?touch|touch[-_ ]?icon/.test(name) ? 0 : /favicon/.test(name) ? 2 : 1;
  // A white mark is drawn for dark backgrounds; on the white tile it can't be seen.
  if (category === "logos" && /(?:^|[-_ ])(?:mark|icon|symbol|glyph)(?:$|[-_ .])/.test(name) && !/white|wordmark/.test(name)) return 3;
}

/**
 * The company's icon, for the brand's tile: its app icon first, then its other icons and favicon, then a logo mark.
 * Undefined when the brand has none, and the tile shows the name's first letter.
 */
export function brandIcon(brand: SavedBrand) {
  let best: { asset: BrandAsset; rank: number } | undefined;
  for (const asset of brand.assetFiles ?? []) {
    const rank = pictureTypes.test(asset.mediaType) ? iconRank(asset) : undefined;
    if (rank !== undefined && (!best || rank < best.rank)) best = { asset, rank };
  }
  if (best) return `/api/workspace/brands/${brand.id}/assets/${best.asset.id}`;
  // Brands saved before asset files name their mark among their logos.
  if (/\.(?:png|jpe?g|webp|gif)$/i.test(brand.logos.mark ?? "")) return `/api/workspace/brands/${brand.id}/logos/mark`;
}

/** What the rail's brand button needs. */
export function brandSummary(workspace: AgentWorkspace) {
  const { brand, campaigns } = brandRecords(workspace);
  if (!brand) return;
  return { name: brand.name, host: brandWebsite(brand)?.host, icon: brandIcon(brand), campaigns: campaigns.length };
}

export type BrandLink = { label: string; href: string; detail: string };

/** Where people find the brand: the channels its research verified, then its code, each address once. */
export function brandLinks(brand: SavedBrand): BrandLink[] {
  const links: BrandLink[] = [];
  const seen = new Set<string>();
  const add = (label: string, value: string) => {
    const url = webUrl(value);
    if (!url || seen.has(url.href)) return;
    seen.add(url.href);
    const path = url.pathname.replace(/\/+$/, "");
    links.push({ label: platformName(label), href: url.href, detail: hostOf(url) + path });
  };
  for (const { label, status, url } of brand.channels ?? []) if (status === "verified" && url) add(label, url);
  // A repository's label is its name, such as "presenton/presenton"; its address already says that.
  for (const { url } of brand.repositories ?? []) add(webUrl(url)?.hostname.replace(/^www\./, "") === "github.com" ? "GitHub" : "Code", url);
  return links;
}

/** The points of the knowledge base's first section whose title matches, without its list of sources. */
function sectionPoints(knowledge: string, title: RegExp): ListItem[] {
  const section = parseWorkspaceDocument(knowledge).sections.find((item) => title.test(item.title));
  const list = section?.lead.find((node): node is List => node.type === "list");
  return list?.children ?? [];
}

export type BrandPoint = { lead?: string; text: PhrasingContent[] };

const sourcesLine = /(?:^|\n)\s*sources?:/i;

/** A "Sources:" line written right under a list is part of its last point in Markdown; a point ends before it. */
function withoutSources(nodes: PhrasingContent[]) {
  const kept: PhrasingContent[] = [];
  for (const node of nodes) {
    const at = node.type === "text" ? node.value.search(sourcesLine) : -1;
    if (node.type === "text" && at >= 0) {
      const value = node.value.slice(0, at).trimEnd();
      if (value) kept.push({ ...node, value });
      else if (kept.at(-1)?.type === "break") kept.pop();
      return kept;
    }
    kept.push(node);
  }
  return kept;
}

/** A point as its words: a bold lead such as "**Developers** embedding…" becomes the lead, and the rest its text. */
function point(item: ListItem): BrandPoint | undefined {
  const paragraph = item.children.find((node): node is Extract<RootContent, { type: "paragraph" }> => node.type === "paragraph");
  if (!paragraph) return;
  const [first, ...rest] = withoutSources(paragraph.children);
  if (!first) return;
  if (first.type === "strong" && rest.length) {
    const text = [...rest];
    if (text[0]?.type === "text") text[0] = { ...text[0], value: text[0].value.replace(/^[\s:—–-]+/, "") };
    return { lead: toString(first).trim().replace(/\s*[:：]$/, ""), text };
  }
  return { text: [first, ...rest] };
}

/** Who the brand is for, from the knowledge base's Audience section. */
export function brandAudience(brand: SavedBrand) {
  return sectionPoints(brand.knowledge, /^(?:audiences?|who (?:it|we)(?:['’]?s| is| are)? (?:for|serve)|customers?|target)/i)
    .flatMap((item) => point(item) ?? []);
}

/** What sets the brand apart, from the knowledge base's positioning section. */
export function brandDifference(brand: SavedBrand) {
  return sectionPoints(brand.knowledge, /positioning|differen|what makes/i).flatMap((item) => point(item) ?? []);
}

/** A campaign's approval setting in plain words: what waits for the owner, and what goes out on its own. */
export function approvalWords(campaign: SavedCampaign) {
  const mode = campaign.configuration?.mode ?? campaign.mode ?? "approve";
  if (mode === "yolo") return { tone: "auto" as const, label: "Sends on its own", detail: "New drafts go out without a review." };
  if (mode === "control") return { tone: "ask" as const, label: "Only what you approve", detail: "Scheduled work is paused." };
  return campaign.configuration?.replies === "auto"
    ? { tone: "ask" as const, label: "Asks you first", detail: "Posts wait for you. Replies go out on their own." }
    : { tone: "ask" as const, label: "Asks you first", detail: "Every post and reply waits for you." };
}
