"use client";

import { useId, useState } from "react";

import { MarkdownContent } from "./workspace-document";

const previewChars = 600;
const previewLines = 8;

/** The first part of a plain message: at most `previewChars` characters and `previewLines` lines. */
function plainPreview(text: string) {
  const head = text.slice(0, previewChars + 1);
  return head.split("\n", previewLines).join("\n").slice(0, previewChars).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** The start of one long line, cut after a sentence or a word, never inside a link, a bold run or code. */
function cutLine(line: string, room: number) {
  let cut = line.slice(0, room);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  cut = sentence > room / 2 ? cut.slice(0, sentence + 1) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 0));
  const open = cut.lastIndexOf("[");
  if (open >= 0 && !/\]\([^)]*\)/.test(cut.slice(open))) cut = cut.slice(0, open);
  if ((cut.match(/\*\*/g)?.length ?? 0) % 2) cut = cut.slice(0, cut.lastIndexOf("**"));
  if ((cut.match(/`/g)?.length ?? 0) % 2) cut = cut.slice(0, cut.lastIndexOf("`"));
  return cut.trimEnd();
}

/**
 * The first part of a Markdown reply: whole lines up to `previewLines` lines with words and `previewChars`
 * characters, so a link, a list item or a bold run never shows half written. A first line longer than that is cut
 * after a sentence or a word.
 */
export function markdownPreview(text: string) {
  const kept: string[] = [];
  let size = 0;
  let lines = 0;
  for (const line of text.split("\n")) {
    if (line.trim() && lines === previewLines) break;
    if (size + line.length > previewChars) {
      if (!lines) kept.push(cutLine(line, previewChars - size));
      break;
    }
    kept.push(line);
    size += line.length + 1;
    if (line.trim()) lines++;
  }
  // A code block cut in two would swallow the rest of the reply: end before its opening fence.
  const fences = kept.flatMap((line, index) => /^\s*```/.test(line) ? [index] : []);
  if (fences.length % 2) kept.length = fences.at(-1) ?? kept.length;
  return kept.join("\n").trimEnd();
}

/** Shows a chat message with a bounded preview. Agent replies are Markdown; people's messages stay plain text. */
export function ChatMessageText({ text, markdown = false }: { text: string; markdown?: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const preview = markdown ? markdownPreview(text) : plainPreview(text);
  const truncated = Boolean(preview) && preview !== text.trimEnd();
  const shown = !truncated || expanded ? text : preview + "…";
  const body = markdown
    ? <MarkdownContent id={truncated ? id : undefined} className="doc-chat" text={shown} />
    : <p id={truncated ? id : undefined}>{shown}</p>;
  if (!truncated) return body;
  return <>
    {body}
    <button type="button" className="runtime-message-toggle" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show more"}</button>
  </>;
}
