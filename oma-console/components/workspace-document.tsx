/** Renders agent-authored Markdown: workspace documents as section cards, and short text such as chat replies as prose. */

import type { Link, List, ListItem, Paragraph, PhrasingContent, RootContent, Table } from "mdast";
import { Fragment, type ReactNode } from "react";
import { Square, SquareCheck } from "lucide-react";
import { toString } from "mdast-util-to-string";

import {
  colorCode, documentFact, itemPaletteColor, listLayout, paragraphPalette, parseMarkdown, phaseLabel, safeLink, type Palette as ColorPalette,
  type DocumentGroup, type DocumentSection, type WorkspaceDocument as ParsedDocument,
} from "@/lib/workspace-document";

const maxDepth = 24;
const colorSplit = new RegExp("(" + colorCode.source + ")");

function text(value: string): ReactNode {
  const parts = value.split(colorSplit);
  if (parts.length === 1) return value;
  return parts.map((part, index) => index % 2
    ? <span key={index} className="doc-swatch"><i style={{ background: part }} aria-hidden="true" />{part.toUpperCase()}</span>
    : part);
}

/** A link written as its own address, such as an autolinked https://clozva.shop/about. */
const writtenAsAddress = (link: Link) => toString(link).replace(/\/$/, "") === link.url.replace(/\/$/, "");
function bareLink(node: PhrasingContent | undefined): node is Link {
  return node?.type === "link" && writtenAsAddress(node);
}

/** An address without its scheme, www, or trailing slash: "clozva.shop/about". */
function shortAddress(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "") + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "")) + parsed.search;
  } catch {
    return url;
  }
}

/**
 * Split a research-style trailing citation, "claim — https://a , https://b", into the claim and its sources,
 * so the addresses read as compact source chips instead of a run of underlined URLs.
 */
function trailingCitations(nodes: PhrasingContent[]) {
  let index = nodes.length - 1;
  const last = nodes[index];
  if (last?.type === "text" && /^[\s.;,]*$/.test(last.value)) index--;
  const links: Link[] = [];
  while (index >= 0 && bareLink(nodes[index])) {
    links.unshift(nodes[index] as Link);
    index--;
    const separator = nodes[index];
    if (separator?.type === "text" && /^\s*[,;]\s*$/.test(separator.value) && bareLink(nodes[index - 1])) index--;
    else break;
  }
  const lead = nodes[index];
  const dash = lead?.type === "text" ? /\s*[—–]\s*$|\s+-\s+$/.exec(lead.value) : null;
  if (!links.length || !dash || lead.type !== "text" || !links.every((link) => safeLink(link.url))) return;
  const claim = lead.value.slice(0, dash.index);
  return { body: [...nodes.slice(0, index), ...(claim ? [{ ...lead, value: claim }] : [])], links };
}

function inline(nodes: PhrasingContent[]): ReactNode {
  const cited = trailingCitations(nodes);
  if (cited) {
    return <>
      {inline(cited.body)}
      <span className="doc-sources">{cited.links.map((link, index) => (
        <a key={index} className="doc-source" href={safeLink(link.url)} title={link.url} target="_blank" rel="noopener noreferrer nofollow">
          {shortAddress(link.url)}
        </a>
      ))}</span>
    </>;
  }
  return nodes.map((node, index) => <Fragment key={index}>{phrase(node)}</Fragment>);
}

function phrase(node: PhrasingContent): ReactNode {
  switch (node.type) {
    case "text": return text(node.value);
    case "strong": return <strong>{inline(node.children)}</strong>;
    case "emphasis": return <em>{inline(node.children)}</em>;
    case "delete": return <del>{inline(node.children)}</del>;
    // A brand guide often writes a color as `#276392`. Show it as the same swatch as a plain-text code.
    case "inlineCode": return /^#[0-9a-f]{6}$/i.test(node.value.trim()) ? text(node.value.trim()) : <code>{node.value}</code>;
    case "break": return <br />;
    case "link": {
      const href = safeLink(node.url);
      if (!href) return inline(node.children);
      // A bare address shows without its scheme; the full address stays in the link and its title.
      return <a href={href} title={node.title ?? (writtenAsAddress(node) ? node.url : undefined)} target="_blank" rel="noopener noreferrer nofollow">
        {writtenAsAddress(node) ? shortAddress(node.url) : inline(node.children)}
      </a>;
    }
    case "linkReference": return inline(node.children);
    // Images stay disabled, as in the VM renderer, and raw HTML is shown as text.
    case "image": case "imageReference": return node.alt ?? "";
    case "html": return node.value;
    case "footnoteReference": return <sup>[{node.label ?? node.identifier}]</sup>;
    default: return toString(node);
  }
}

function PaletteGrid({ palette }: { palette: ColorPalette }) {
  return (
    <div className="doc-palette">
      {palette.label && <p className="doc-palette-label">{palette.label}</p>}
      <ul className="doc-palette-grid">
        {palette.colors.map(({ name, hex, note }, index) => (
          <li key={index}>
            <span className="doc-palette-tile" style={{ background: hex }} aria-hidden="true" />
            <span className="doc-palette-text">
              {name && <span className="doc-palette-name">{name}</span>}
              <code>{hex}</code>
              {note && <span className="doc-palette-note">{note}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "Pilot offers:" right above a list labels that list; it reads as the list's heading, not as a sentence. */
function leadIn(node: RootContent, next: RootContent | undefined): node is Paragraph {
  if (node.type !== "paragraph" || next?.type !== "list") return false;
  const text = toString(node).trim();
  return text.length <= 120 && text.endsWith(":");
}

function blocks(nodes: RootContent[], depth = 0, plain = false): ReactNode {
  return nodes.map((node, index) => <Fragment key={index}>
    {!plain && leadIn(node, nodes[index + 1]) ? <p className="doc-lead-in">{inline(node.children)}</p> : block(node, depth, plain)}
  </Fragment>);
}

export { inline as renderDocumentInline };

/** Renders research Markdown, recognizing plain field labels in top-level reference lists. */
export function renderDocumentBlocks(nodes: RootContent[]) {
  return nodes.map((node, index) => node.type === "list"
    ? <DocumentList key={index} list={node} depth={0} plainLabels />
    : leadIn(node, nodes[index + 1]) ? <p key={index} className="doc-lead-in">{inline(node.children)}</p>
      : <Fragment key={index}>{block(node, 0)}</Fragment>);
}

/** `plain` keeps authored copy, such as a social post, as written: no palette, fact, or step layouts. */
function block(node: RootContent, depth: number, plain = false): ReactNode {
  if (depth > maxDepth) return <p>{toString(node)}</p>;
  switch (node.type) {
    case "paragraph": {
      const palette = plain ? undefined : paragraphPalette(node);
      return palette ? <PaletteGrid palette={palette} /> : <p>{inline(node.children)}</p>;
    }
    case "heading": {
      const Tag = ("h" + Math.min(6, Math.max(3, node.depth + 1))) as "h3" | "h4" | "h5" | "h6";
      return <Tag className="doc-subheading">{inline(node.children)}</Tag>;
    }
    case "blockquote": return <blockquote className={plain ? "doc-quote" : "doc-callout"}>{blocks(node.children, depth + 1, plain)}</blockquote>;
    case "list": return plain ? <PlainList list={node} depth={depth} /> : <DocumentList list={node} depth={depth} />;
    case "table": return <DocumentTable table={node} />;
    case "code": return <pre className="doc-code"><code>{node.value}</code></pre>;
    case "thematicBreak": return <hr />;
    case "html": return <p>{node.value}</p>;
    case "footnoteDefinition": return <div className="doc-footnote"><sup>[{node.label ?? node.identifier}]</sup>{blocks(node.children, depth + 1, plain)}</div>;
    case "definition": return null;
    default: return <p>{toString(node)}</p>;
  }
}

function itemContent(item: ListItem, depth: number, plain = false) {
  const [first, ...rest] = item.children;
  const palette = !plain && first?.type === "paragraph" ? paragraphPalette(first) : undefined;
  if (palette) return <><PaletteGrid palette={palette} />{blocks(rest, depth + 1)}</>;
  // Tight list items hold a single paragraph; render it inline so markers line up with the text.
  return first?.type === "paragraph"
    ? <>{inline(first.children)}{blocks(rest, depth + 1, plain)}</>
    : blocks(item.children, depth + 1, plain);
}

function PlainList({ list, depth }: { list: List; depth: number }) {
  const items = list.children.map((item, index) => <li key={index}>{itemContent(item, depth, true)}</li>);
  return list.ordered
    ? <ol className="doc-plain-list" start={list.start ?? undefined}>{items}</ol>
    : <ul className="doc-plain-list">{items}</ul>;
}

function DocumentList({ list, depth, plainLabels = false }: { list: List; depth: number; plainLabels?: boolean }) {
  const layout = listLayout(list, plainLabels);
  const items = list.children;
  if (layout === "palette") return <PaletteGrid palette={{ colors: items.map((item) => itemPaletteColor(item)!) }} />;
  if (layout === "stats" || layout === "facts") {
    const facts = items.map((item) => documentFact(item, plainLabels)!);
    return layout === "stats"
      ? <dl className="doc-stats">{facts.map((fact, index) => (
        <div key={index}><dd>{inline(fact.value)}</dd><dt>{fact.label}</dt></div>
      ))}</dl>
      : <dl className="doc-facts">{facts.map((fact, index) => (
        <div key={index}><dt>{fact.label}</dt><dd>{inline(fact.value)}</dd></div>
      ))}</dl>;
  }
  if (layout === "chips") return <ul className="doc-chips">{items.map((item, index) => <li key={index}>{itemContent(item, depth)}</li>)}</ul>;
  if (layout === "steps") {
    return <ol className="doc-steps" start={list.start ?? undefined}>
      {items.map((item, index) => <li key={index}><div>{itemContent(item, depth)}</div></li>)}
    </ol>;
  }
  if (layout === "tasks") {
    return <ul className="doc-tasks">{items.map((item, index) => {
      const Icon = item.checked ? SquareCheck : Square;
      return <li key={index} data-checked={item.checked ? "" : undefined}>
        <Icon size={15} aria-label={item.checked ? "Done" : "Not done"} /><div>{itemContent(item, depth)}</div>
      </li>;
    })}</ul>;
  }
  return <ul className="doc-points">{items.map((item, index) => <li key={index}>{itemContent(item, depth)}</li>)}</ul>;
}

function DocumentTable({ table }: { table: Table }) {
  const [header, ...rows] = table.children;
  const align = (index: number) => table.align?.[index] ?? undefined;
  return (
    <div className="doc-table">
      <table>
        {header && <thead><tr>{header.children.map((cell, index) => (
          <th key={index} scope="col" style={{ textAlign: align(index) }}>{inline(cell.children)}</th>
        ))}</tr></thead>}
        <tbody>{rows.map((row, rowIndex) => (
          <tr key={rowIndex}>{row.children.map((cell, index) => (
            <td key={index} style={{ textAlign: align(index) }}>{inline(cell.children)}</td>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function GuidanceColumn({ group, kind }: { group: DocumentGroup; kind: "do" | "dont" }) {
  return (
    <div className={"doc-guidance-" + kind}>
      <h3>{inline(group.heading.children)}</h3>
      {group.nodes.map((node, index) => node.type === "list"
        ? <ul key={index}>{node.children.map((item, itemIndex) => (
          <li key={itemIndex}>{itemContent(item, 1)}</li>
        ))}</ul>
        : <Fragment key={index}>{block(node, 1)}</Fragment>)}
    </div>
  );
}

function Section({ section }: { section: DocumentSection }) {
  const headingId = section.id + "-heading";
  return (
    <section className="doc-card" id={section.id} aria-labelledby={headingId}>
      <h3 className="doc-card-title" id={headingId}>{inline(section.heading.children)}</h3>
      <div className="doc-card-body">
        {blocks(section.lead)}
        {section.guidance && (
          <div className="doc-guidance">
            <GuidanceColumn group={section.guidance.dos} kind="do" />
            <GuidanceColumn group={section.guidance.donts} kind="dont" />
          </div>
        )}
        {section.timeline ? (
          <ol className="doc-timeline">
            {section.groups.map((group, index) => {
              const { name, when } = phaseLabel(group.title);
              return (
                <li key={index}>
                  <div className="doc-phase-heading"><h4>{name}</h4>{when && <span>{when}</span>}</div>
                  {blocks(group.nodes, 1)}
                </li>
              );
            })}
          </ol>
        ) : section.groups.length > 0 && (
          <div className="doc-subsections">
            {section.groups.map((group, index) => (
              <article key={index}>
                <h4>{inline(group.heading.children)}</h4>
                {blocks(group.nodes, 1)}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function WorkspaceDocument({ document, name, empty, contents = false }: {
  document: ParsedDocument;
  name?: string;
  empty: string;
  /** Lists the sections above the document, for pages without a side column. */
  contents?: boolean;
}) {
  if (document.empty) return <p className="doc-empty">{empty}</p>;
  const title = document.title && document.title.toLowerCase() !== name?.trim().toLowerCase() ? document.title : undefined;
  return (
    <div className="workspace-document">
      {(title || document.tagline || document.lede.length > 0) && (
        <div className="doc-hero">
          {title && <p className="doc-hero-title">{document.titleHeading ? inline(document.titleHeading.children) : title}</p>}
          {document.tagline && <blockquote>{blocks(document.tagline.children, 1)}</blockquote>}
          {document.lede.length > 0 && <div className="doc-hero-lede">{blocks(document.lede)}</div>}
        </div>
      )}
      {contents && document.sections.length >= 3 && (
        <nav className="doc-inline-contents" aria-label="Document sections">
          <ul>{document.sections.map(({ id, title }) => (
            <li key={id}><a href={"#" + id}>{title}</a></li>
          ))}</ul>
        </nav>
      )}
      {document.intro.length > 0 && <section className="doc-card"><div className="doc-card-body">{blocks(document.intro)}</div></section>}
      {document.sections.map((section) => <Section key={section.id} section={section} />)}
    </div>
  );
}

/** Lists the document's sections for the page's side column. */
export function WorkspaceDocumentContents({ document }: { document: ParsedDocument }) {
  if (document.sections.length < 2) return null;
  return (
    <nav className="record-links doc-contents" aria-label="On this page">
      <h2>On this page</h2>
      <ul>
        {document.sections.map(({ id, title }) => (
          <li key={id}><a href={"#" + id}>{title}</a></li>
        ))}
      </ul>
    </nav>
  );
}

/** Renders short Markdown, such as a chat reply, as plain prose without section cards. */
export function MarkdownContent({ text, id, className, plain }: { text: string; id?: string; className?: string; plain?: boolean }) {
  return <div id={id} className={"doc-prose" + (className ? " " + className : "")}>{blocks(parseMarkdown(text).children, 0, plain)}</div>;
}

/** Renders one short Markdown item, such as a goal, keeping inline formatting without paragraph spacing. */
export function MarkdownInline({ text }: { text: string }) {
  const nodes = parseMarkdown(text).children;
  if (nodes.length === 1 && nodes[0].type === "paragraph") return <>{inline(nodes[0].children)}</>;
  return <MarkdownContent text={text} className="doc-compact" />;
}
