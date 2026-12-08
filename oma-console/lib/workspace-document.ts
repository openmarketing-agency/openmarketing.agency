/** Parses agent-authored workspace Markdown, splits documents into sections, and picks a layout for each part. */

import type { Blockquote, Definition, Heading, LinkReference, List, ListItem, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";

export type DocumentGroup = { title: string; heading: Heading; nodes: RootContent[] };

export type DocumentSection = {
  id: string;
  title: string;
  heading: Heading;
  lead: RootContent[];
  /** Paired "Do" and "Don't" subsections, shown side by side. */
  guidance?: { dos: DocumentGroup; donts: DocumentGroup };
  groups: DocumentGroup[];
  /** True when every remaining subsection is a phase, week, or stage. */
  timeline: boolean;
};

export type WorkspaceDocument = {
  empty: boolean;
  title?: string;
  titleHeading?: Heading;
  tagline?: Blockquote;
  lede: Paragraph[];
  intro: RootContent[];
  sections: DocumentSection[];
};

export type DocumentFact = { label: string; value: PhrasingContent[]; text: string };
export type ListLayout = "steps" | "tasks" | "palette" | "stats" | "facts" | "chips" | "points";
export type PaletteColor = { name: string; hex: string; note?: string };
export type Palette = { label?: string; colors: PaletteColor[] };

const doHeading = /^(?:do|dos|do's|do this)$/i;
const dontHeading = /^(?:don't|dont|don'ts|donts|do not|avoid)$/i;
const phaseHeading = /^(?:(?:phase|week|stage|step|sprint|month|day)s?|q[1-4])\b/i;

const plain = (node: Parameters<typeof toString>[0]) => toString(node).replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

function slug(text: string, used: Map<string, number>) {
  const base = "doc-" + (text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "section");
  let count = used.get(base) ?? 1;
  let id = base;
  while (used.has(id) || used.has(id + "-heading")) id = base + "-" + ++count;
  used.set(id, 1);
  used.set(id + "-heading", 1);
  used.set(base, count);
  return id;
}

function section(heading: Heading, nodes: RootContent[], used: Map<string, number>): DocumentSection {
  const title = plain(heading);
  const lead: RootContent[] = [];
  const groups: DocumentGroup[] = [];
  for (const node of nodes) {
    if (node.type === "heading" && node.depth === 3) groups.push({ title: plain(node), heading: node, nodes: [] });
    else (groups.at(-1)?.nodes ?? lead).push(node);
  }
  const dos = groups.find(({ title }) => doHeading.test(title));
  const donts = groups.find(({ title }) => dontHeading.test(title));
  const guidance = dos && donts ? { dos, donts } : undefined;
  const rest = guidance ? groups.filter((group) => group !== dos && group !== donts) : groups;
  return {
    id: slug(title, used), title, heading, lead, guidance, groups: rest,
    timeline: rest.length >= 2 && rest.every(({ title }) => phaseHeading.test(title)),
  };
}

function resolveReferenceLinks(root: Root) {
  const definitions = new Map<string, Definition>();
  const references: { children: RootContent[]; index: number; node: LinkReference }[] = [];
  const pending = [{ children: root.children, index: 0 }];

  // Visit in document order because CommonMark uses the first definition for a label.
  while (pending.length) {
    const frame = pending[pending.length - 1];
    const index = frame.index++;
    const node = frame.children[index];
    if (!node) pending.pop();
    else if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    else if (node.type === "linkReference") references.push({ children: frame.children, index, node });
    else if ("children" in node) pending.push({ children: node.children, index: 0 });
  }

  for (const { children, index, node } of references) {
    const definition = definitions.get(node.identifier);
    if (definition) children[index] = { type: "link", url: definition.url, title: definition.title, children: node.children };
  }
}

/** Parses GitHub-flavored Markdown and resolves reference-style links. */
export function parseMarkdown(markdown: string): Root {
  const root = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  resolveReferenceLinks(root);
  return root;
}

/** A line that reads as a title: short, a few words, no closing punctuation, not a link or code. */
function titleLine(text: string) {
  const line = text.trim();
  return line.length >= 3 && line.length <= 60 && line.split(/\s+/).length <= 8 && /^\p{Lu}/u.test(line)
    && !/[.,:;!?…)"”]$/.test(line) && !/[`|*_[\]#]/.test(line);
}

/**
 * Agents sometimes write a section's title as a plain line instead of a `##` heading: "What the product is" on its own
 * line, then its text. At the top level such a line becomes the section heading it stands for, so the reader numbers
 * it and lists it in the contents rather than running it into the paragraph.
 */
function promotePlainTitles(root: Root) {
  const children: RootContent[] = [];
  root.children.forEach((node, index) => {
    const next = root.children[index + 1];
    const [first] = node.type === "paragraph" ? node.children : [];
    if (node.type !== "paragraph" || first?.type !== "text") return children.push(node);
    const breakAt = first.value.indexOf("\n");
    const title = breakAt >= 0 ? first.value.slice(0, breakAt) : first.value;
    const heading = (text: string): Heading => ({ type: "heading", depth: 2, children: [{ type: "text", value: text.trim() }] });
    if (breakAt >= 0 && titleLine(title) && first.value.slice(breakAt + 1).trim()) {
      // "Title\nBody…": the heading, then the paragraph without its first line.
      children.push(heading(title), { ...node, children: [{ ...first, value: first.value.slice(breakAt + 1) }, ...node.children.slice(1)] });
    } else if (breakAt < 0 && node.children.length === 1 && titleLine(title) && next?.type === "list") {
      // "Title" alone, with its list after it.
      children.push(heading(title));
    } else {
      children.push(node);
    }
  });
  root.children = children;
}

export function parseWorkspaceDocument(markdown: string): WorkspaceDocument {
  const root = parseMarkdown(markdown);
  promotePlainTitles(root);
  const used = new Map<string, number>();
  const intro: RootContent[] = [];
  const sections: DocumentSection[] = [];
  let titleHeading: Heading | undefined;
  let current: { heading: Heading; nodes: RootContent[] } | undefined;
  const close = () => { if (current) sections.push(section(current.heading, current.nodes, used)); };

  root.children.forEach((node, index) => {
    if (node.type === "heading" && node.depth === 1 && index === 0) titleHeading = node;
    else if (node.type === "heading" && node.depth <= 2) { close(); current = { heading: node, nodes: [] }; }
    else (current?.nodes ?? intro).push(node);
  });
  close();

  // A leading quote and the paragraphs right after it introduce the whole document.
  const tagline = intro[0]?.type === "blockquote" ? intro.shift() as Blockquote : undefined;
  const lede: Paragraph[] = [];
  while (intro[0]?.type === "paragraph") lede.push(intro.shift() as Paragraph);
  return { empty: !markdown.trim(), title: titleHeading && plain(titleHeading), titleHeading, tagline, lede, intro, sections };
}

/** Reads a labeled value, optionally recognizing short unformatted labels in reading guides. */
export function documentFact(item: ListItem, plainLabels = false): DocumentFact | undefined {
  const [paragraph] = item.children;
  if (item.children.length !== 1 || paragraph.type !== "paragraph") return;
  const [first, ...rest] = paragraph.children;
  if (plainLabels && first?.type === "text") {
    const match = /^([\p{L}][\p{L}\p{N} ’'&/-]{0,35}):\s+/u.exec(first.value);
    if (!match || match[1].trim().split(/\s+/).length > 4) return;
    const value = [{ ...first, value: first.value.slice(match[0].length) }, ...rest];
    const text = plain(value);
    return text ? { label: match[1], value, text } : undefined;
  }
  if (first?.type !== "strong" || !first.children.every((child) => child.type === "text")) return;
  let label = plain(first);
  let value = rest;
  if (label.endsWith(":")) label = label.slice(0, -1).trim();
  else if (rest[0]?.type === "text" && rest[0].value.trimStart().startsWith(":")) {
    value = [{ ...rest[0], value: rest[0].value.trimStart().slice(1) }, ...rest.slice(1)];
  } else return;
  if (value[0]?.type === "text") value = [{ ...value[0], value: value[0].value.trimStart() }, ...value.slice(1)];
  const text = plain(value);
  return label && text ? { label, value, text } : undefined;
}

export function listLayout(list: List, plainLabels = false): ListLayout {
  const items = list.children;
  if (items.some(({ checked }) => typeof checked === "boolean")) return "tasks";
  if (list.ordered) return "steps";
  if (items.length >= 2 && items.every(itemPaletteColor)) return "palette";
  const facts = items.map((item) => documentFact(item, plainLabels));
  if (facts.every(Boolean)) {
    return items.length >= 2 && facts.every((fact) => fact!.text.length <= 16 && /\d/.test(fact!.text)) ? "stats" : "facts";
  }
  const short = items.every((item) => {
    if (item.children.length !== 1 || item.children[0].type !== "paragraph") return false;
    const text = plain(item);
    return text.length <= 24 && text.split(" ").length <= 3 && !/[.:;!?]$/.test(text);
  });
  return items.length >= 3 && short ? "chips" : "points";
}

/** Splits a "Phase 1: Tease (Apr 14 – Apr 27)" heading into its name and date range. */
export function phaseLabel(title: string) {
  const match = title.match(/^(.+?)\s*\(([^()]+)\)$/);
  return match ? { name: match[1], when: match[2] } : { name: title };
}

/** Accepts the same absolute http(s) links as the VM's Markdown renderer. */
export function safeLink(value: string) {
  if (value.length > 2048 || /[\s\\]/.test(value)) return;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname && !url.username ? value : undefined;
  } catch {
    return;
  }
}

export const colorCode = /(?<![\w&])#[0-9a-fA-F]{6}\b/g;
const singleColor = new RegExp(colorCode.source);
const edgePunctuation = /^[\s,;:.=–—-]+|[\s,;:.=–—-]+$/g;

/** Splits on commas and semicolons that are not inside parentheses. */
function splitList(text: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if ((char === "," || char === ";") && depth === 0) { parts.push(text.slice(start, index)); start = index + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

/** Reads "Forest #2F4A3A (packaging)" or "Forest: #2F4A3A" as one named color. */
export function paletteColor(text: string): PaletteColor | undefined {
  const matches = text.match(colorCode);
  if (matches?.length !== 1 || text.length > 120) return;
  const match = text.match(singleColor)!;
  const name = text.slice(0, match.index).replace(/^(?:and|or|&)\s+/i, "").replace(edgePunctuation, "");
  const note = text.slice(match.index! + match[0].length).replace(/^\s*\((.*)\)\s*\.?$/, "$1").replace(edgePunctuation, "");
  return { name, hex: match[0].toUpperCase(), ...(note ? { note } : {}) };
}

/** Palette labels are plain text. Keep linked attributions and other inline markup in the source renderer. */
function paletteText(node: PhrasingContent): boolean {
  return node.type === "text" || ((node.type === "strong" || node.type === "emphasis") && node.children.every(paletteText));
}

export function itemPaletteColor(item: ListItem) {
  const [paragraph] = item.children;
  if (item.children.length === 1 && paragraph.type === "paragraph" && paragraph.children.every(paletteText)) {
    return paletteColor(plain(paragraph));
  }
}

export function paragraphPalette(paragraph: Paragraph) {
  if (paragraph.children.every(paletteText)) return extractPalette(toString(paragraph));
}

/** Finds a run of three or more named colors, such as "Palette: ink #171717, lime #C6EF53, rose #EAD6D1". */
export function extractPalette(text: string): Palette | undefined {
  const count = text.match(colorCode)?.length ?? 0;
  if (count < 3 || count > 32) return;
  const first = text.search(singleColor);
  const colon = text.lastIndexOf(":", first);
  // A colon before the first color introduces the palette, unless it belongs to the first color's name.
  const intro = colon > 0 && splitList(text.slice(0, colon)).length === 1 && text.slice(colon + 1, first).trim() !== "" ? colon : -1;
  const label = intro > 0 ? text.slice(0, intro).trim() : undefined;
  const colors: PaletteColor[] = [];
  for (const part of splitList(intro > 0 ? text.slice(intro + 1) : text)) {
    if (!part.replace(edgePunctuation, "")) continue;
    const pieces = (part.match(colorCode)?.length ?? 0) > 1 ? part.split(/\s+(?:and|&)\s+/i) : [part];
    for (const piece of pieces) {
      const color = paletteColor(piece);
      if (!color) return;
      colors.push(color);
    }
  }
  return { label, colors };
}

type TextNode = { type: string; value?: unknown; alt?: unknown; children?: TextNode[] };
const blockContainers = new Set(["root", "list", "listItem", "blockquote", "table", "tableRow", "footnoteDefinition"]);

function nodeText(node: TextNode): string {
  if (node.type === "break") return " ";
  if (node.type === "image" || node.type === "imageReference") return typeof node.alt === "string" ? node.alt : "";
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(nodeText).join(blockContainers.has(node.type) ? " " : "");
}

/** Reduces Markdown to one line of readable text, for previews that cannot hold formatting. */
export function markdownText(markdown: string) {
  return nodeText(parseMarkdown(markdown) as TextNode).replace(/\s+/g, " ").trim();
}
