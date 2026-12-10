/** Newsletter bodies written as HTML, as an email template gives them, rather than as Markdown. */

import { markdownText } from "@/lib/workspace-document";

/** Whether a body is an HTML email: it starts with markup and closes a block of it. */
export function isHtmlEmail(text: string) {
  return /^\s*(?:<!--|<!doctype|<(?:html|head|body|table|div|center|p|h[1-6]|style)\b)/i.test(text)
    && /<\/(?:table|div|p|td|body|html|center|h[1-6])>/i.test(text);
}

const named: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", zwnj: "", zwj: "",
};

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== "#") return named[code.toLowerCase()] ?? entity;
    const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

/** The words an HTML email shows, in reading order: no comments, styles or tags. */
export function htmlText(html: string) {
  return decode(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")).replace(/[­͏​-‍⁠﻿]/g, "").replace(/\s+/g, " ").trim();
}

/** A draft's words without their markup, whether Markdown or an HTML email. */
export const plainWords = (text: string) => isHtmlEmail(text) ? htmlText(text) : markdownText(text);

/**
 * The page an HTML email is drawn in. Nothing in it can run, submit or open anything: the frame's sandbox allows no
 * scripts, and the page's own policy loads only images, styles and fonts over HTTPS.
 */
export function emailDocument(html: string) {
  return "<!doctype html><html><head><meta charset=\"utf-8\">"
    + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src https: data:; style-src 'unsafe-inline' https:; font-src https: data:\">"
    + "<meta name=\"referrer\" content=\"no-referrer\"><style>html,body{margin:0;background:#fff}</style></head><body>" + html + "</body></html>";
}
