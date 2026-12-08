"use client";

/** Reads saved workspace Markdown in source order, with its links, sections and responsive contents intact. */

import { ChevronDown, List } from "lucide-react";
import { useEffect, useId, useState } from "react";

import type { DocumentSection, WorkspaceDocument } from "../lib/workspace-document";
import { renderDocumentBlocks, renderDocumentInline } from "./workspace-document";

/** The section being read: the last whose heading has scrolled past the top third of the window. */
function useCurrentSection(ids: string[]) {
  const [current, setCurrent] = useState<string>();
  const key = ids.join(" ");
  useEffect(() => {
    const sections = key.split(" ").map((id) => document.getElementById(id)).filter((node): node is HTMLElement => Boolean(node));
    if (!sections.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = window.innerHeight / 3;
      setCurrent(sections.filter((node) => node.getBoundingClientRect().top <= line).at(-1)?.id);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
    };
  }, [key]);
  return current;
}

function ReaderContents({ sections }: { sections: DocumentSection[] }) {
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const current = useCurrentSection(sections.map(({ id }) => id));
  return (
    <nav className="reader-contents" aria-label="On this page">
      <div className="reader-contents-title"><List size={16} aria-hidden="true" />On this page</div>
      <button className="reader-contents-toggle" type="button" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(!expanded)}>
        <List size={16} aria-hidden="true" />On this page<ChevronDown size={15} aria-hidden="true" />
      </button>
      <ul id={listId}>{sections.map(({ id, title }) => (
        <li key={id}><a href={"#" + id} aria-current={current === id ? "location" : undefined} onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          setExpanded(false);
          document.getElementById(id)?.focus({ preventScroll: true });
        }}>{title}</a></li>
      ))}</ul>
    </nav>
  );
}

export function DocumentReader({ document, name }: { document: WorkspaceDocument; name?: string }) {
  const { title, titleHeading, tagline, lede, intro, sections } = document;
  const onlyTitle = !tagline && !lede.length && !intro.length && !sections.length;
  const titleContainsLink = titleHeading?.children.some((node) => node.type === "link");
  const showTitle = title && (onlyTitle || titleContainsLink || title.toLowerCase() !== name?.trim().toLowerCase());
  return (
    <div className="document-reader">
      <div className="reader-page">
        {sections.length >= 3 && <ReaderContents sections={sections} />}
        <article className="reader-article workspace-document">
          {(showTitle || tagline || lede.length > 0) && (
            <header className="reader-opening">
              {showTitle && <h3>{titleHeading ? renderDocumentInline(titleHeading.children) : title}</h3>}
              {tagline && <blockquote>{renderDocumentBlocks(tagline.children)}</blockquote>}
              {lede.length > 0 && <div className="reader-lede">{renderDocumentBlocks(lede)}</div>}
            </header>
          )}
          {intro.length > 0 && <div className="reader-blocks">{renderDocumentBlocks(intro)}</div>}
          {sections.map((section) => <ReaderSection key={section.id} section={section} />)}
        </article>
      </div>
    </div>
  );
}

function ReaderSection({ section }: { section: DocumentSection }) {
  const { guidance, groups } = section;
  // The standard view pairs do/don’t guidance. Restore the author's order for continuous reading.
  const orderedGroups = guidance
    ? [...groups, guidance.dos, guidance.donts].sort((a, b) => (a.heading.position?.start.offset ?? 0) - (b.heading.position?.start.offset ?? 0))
    : groups;
  const shortPair = groups.length === 2 && groups.every(({ heading, nodes }) => {
    const start = heading.position?.start.offset;
    const end = (nodes.at(-1) ?? heading).position?.end.offset;
    return start !== undefined && end !== undefined && end - start <= 320;
  });
  const GroupList = section.timeline ? "ol" : "div";
  const Group = section.timeline ? "li" : "div";
  return (
    <section className="reader-section" id={section.id} aria-labelledby={section.id + "-heading"} tabIndex={-1}
      data-timeline={section.timeline || undefined} data-paired={(!section.timeline && (Boolean(guidance) || shortPair)) || undefined}>
      <h3 id={section.id + "-heading"}>{renderDocumentInline(section.heading.children)}</h3>
      {section.lead.length > 0 && <div className="reader-blocks">{renderDocumentBlocks(section.lead)}</div>}
      {orderedGroups.length > 0 && (
        <GroupList className="reader-groups">
          {orderedGroups.map((group, i) => (
            <Group key={i}>
              <h4>{renderDocumentInline(group.heading.children)}</h4>
              {group.nodes.length > 0 && <div className="reader-blocks">{renderDocumentBlocks(group.nodes)}</div>}
            </Group>
          ))}
        </GroupList>
      )}
    </section>
  );
}
