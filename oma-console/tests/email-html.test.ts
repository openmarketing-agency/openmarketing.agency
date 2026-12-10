/** Verifies that a newsletter written as HTML is drawn as an email, in a frame where nothing can run. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { NativePreview } from "../components/native-preview";
import { draftSummary } from "../lib/draft-identity";
import { emailDocument, htmlText, isHtmlEmail, plainWords } from "../lib/email-html";
import type { CampaignPublication } from "../lib/server/agent-publications";

const html = `<!-- PRESENTATION PULSE - daily issue -->
<div style="display:none">Cora rolls out today &amp; keeps everything editable.&nbsp;&#8203;</div>
<style>.x { color: red }</style>
<table role="presentation"><tr><td><h1>Canva&rsquo;s new agent</h1><p>One agent for the whole suite.</p></td></tr></table>`;

function newsletter(text: string, title = ""): CampaignPublication {
  return {
    id: "n1", revision: 1, status: "published", platform: "listmonk", kind: "post", awaitingPublisher: false, createdAt: "2035-01-01T08:00:00+00:00",
    account: { id: "list-5", displayName: "Presentation Pulse", handle: "", avatar: "" }, accountChoice: null, accountOptions: [],
    content: { text, ...(title && { title }), media: [] }, target: null, approval: null, result: null, answers: null, rationale: "", checks: [],
    author: "", scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false,
  };
}

test("tells an HTML email from Markdown and reads its words", () => {
  assert.equal(isHtmlEmail(html), true);
  assert.equal(isHtmlEmail("## Setup\n\nRun it **locally**."), false);
  assert.equal(isHtmlEmail("<b>Hi</b> there"), false, "a little inline markup in Markdown is still Markdown");
  assert.equal(htmlText(html), "Cora rolls out today & keeps everything editable. Canva’s new agent One agent for the whole suite.");
  assert.equal(plainWords("Run it **locally**."), "Run it locally.");
  assert.equal(draftSummary(newsletter(html)), "Cora rolls out today & keeps everything editable. Canva’s new agent…");
});

test("draws an HTML newsletter in a frame where nothing runs, and lists it by its words", () => {
  const page = emailDocument("<p>Hi</p>");
  assert.match(page, /Content-Security-Policy" content="default-src 'none'; img-src https: data:;/);
  assert.match(page, /<body><p>Hi<\/p><\/body>/);

  const preview = renderToStaticMarkup(createElement(NativePreview, { item: newsletter(html, "Canva replaces its AI tools") }));
  assert.match(preview, /<iframe class="np-email-html" title="The email" sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc="/);
  assert.doesNotMatch(preview, /allow-scripts/);
  assert.match(preview, /<b>Canva replaces its AI tools<\/b> – Cora rolls out today &amp; keeps everything editable\./, "the inbox line has words, not tags");
  assert.doesNotMatch(preview.replace(/srcDoc="[^"]*"/, ""), /&lt;!-- PRESENTATION PULSE|&lt;table/, "outside the frame, the markup is never shown as text");

  const markdown = renderToStaticMarkup(createElement(NativePreview, { item: newsletter("## Setup\n\nRun it **locally**.", "Local LLM") }));
  assert.doesNotMatch(markdown, /<iframe/);
  assert.match(markdown, /<strong>locally<\/strong>/);
});
