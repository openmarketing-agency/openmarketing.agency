import assert from "node:assert/strict";
import { test } from "node:test";

import { launchFormFields } from "../components/launch-preview";
import { fieldCount, nameKey, submissionFields, submissionText } from "../lib/submission-fields";

const hunt = {
  tagline: "Release notes your users read", description: "Demo turns changelogs into release notes.",
  pricing: "free_options", topics: ["Developer Tools", "Productivity"], thumbnail_url: "https://demo.example/logo.png",
  maker: true,
};

test("a launch is edited in its board's order, with its labels and limits, and only its text fields", () => {
  const fields = submissionFields("Demo", JSON.stringify(hunt), launchFormFields("product-hunt"));
  assert.ok(fields);
  assert.deepEqual(fields.map(({ key, kind }) => [key, kind]), [
    [nameKey, "line"], ["tagline", "line"], ["additional_links", "list"], ["twitter_handle", "line"], ["description", "long"],
    ["topics", "list"], ["thumbnail_url", "line"], ["gallery_urls", "list"], ["video_url", "line"], ["pricing", "choice"],
    ["first_comment", "long"], ["launch_date", "line"],
  ], "the maker flag isn't a field here");
  const name = fields[0];
  assert.equal(name.label, "Name of the launch");
  assert.deepEqual(name.limit, [1, 40]);
  assert.equal(fields.find(({ key }) => key === "topics")?.value, "Developer Tools\nProductivity");
  assert.deepEqual(fields.find(({ key }) => key === "pricing")?.options?.map(([value]) => value), ["free", "free_options", "payment_required"]);
  const tagline = fields.find(({ key }) => key === "tagline");
  assert.ok(tagline);
  assert.deepEqual(fieldCount(tagline, "x".repeat(61)), { used: 61, max: 60, bad: true });
  assert.deepEqual(fieldCount(tagline, " Short "), { used: 5, max: 60, bad: false });
});

test("edits go back as the same JSON: changed values, cleared fields left out, untouched fields as drafted", () => {
  const text = JSON.stringify(hunt);
  const fields = submissionFields("Demo", text, launchFormFields("product-hunt"));
  assert.ok(fields);
  const values = Object.fromEntries(fields.map(({ key, value }) => [key, value]));
  assert.equal(submissionText(text, fields, values), JSON.stringify(hunt), "nothing changed, nothing differs");
  const edited = JSON.parse(submissionText(text, fields, {
    ...values, tagline: "  Release notes people finish  ", topics: "Developer Tools\n\n  ", first_comment: "Hi, I'm the maker.",
    description: " ",
  }));
  assert.deepEqual(edited, {
    tagline: "Release notes people finish", pricing: "free_options", topics: ["Developer Tools"],
    thumbnail_url: "https://demo.example/logo.png", maker: true, first_comment: "Hi, I'm the maker.",
  });
});

test("a listing without a board form edits each text field it holds; plain-text copy is one block", () => {
  const copy = { tagline: "Release notes your users read", what_it_does: "It writes release notes.", category: 3, tags: ["dev"] };
  const fields = submissionFields("Demo", JSON.stringify(copy));
  assert.deepEqual(fields?.map(({ key, label, kind }) => [key, label, kind]), [
    [nameKey, "Name", "line"], ["tagline", "Tagline", "line"], ["what_it_does", "What it does", "long"], ["tags", "Tags", "list"],
  ]);
  assert.equal(submissionFields("Demo", "Approved description"), null);
});

test("the editor draws a launch as its board's fields and sends the edited JSON as the draft's text", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PublicationEditor } = await import("../components/publication-editor");
  const item = {
    id: "ph", revision: 3, status: "pending_approval", platform: "product-hunt", kind: "product-launch", awaitingPublisher: false,
    createdAt: "2035-01-01T08:00:00+00:00", account: { id: "founder@demo.example", displayName: "", handle: "", avatar: "" },
    accountChoice: null, accountOptions: [], content: { title: "Demo", text: JSON.stringify(hunt), media: [] },
    target: { providerId: "demo.example", url: "https://demo.example/", author: "", text: "" }, approval: null, result: null,
    scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false,
  } as unknown as Parameters<typeof PublicationEditor>[0]["item"];
  const html = renderToStaticMarkup(createElement(PublicationEditor, {
    campaignId: "launch", item, update: async () => ({}), onSaved: () => {}, onCancel: () => {},
  }));
  assert.match(html, /aria-label="Edit the launch"/);
  assert.match(html, /<input type="hidden" name="title" value="Demo"\/>/);
  assert.match(html, new RegExp(`<input type="hidden" name="text" value="${JSON.stringify(hunt).replaceAll('"', "&quot;").replace(/[.[\]]/g, "\\$&")}"/>`));
  assert.match(html, />Name of the launch<span class="pub-edit-required" aria-hidden="true"> \*<\/span><span class="pub-edit-count">4\/40<\/span><\/label>/);
  assert.match(html, />Topics<[^]*?<textarea[^>]*>Developer Tools\nProductivity<\/textarea>[^]*?One per line\./);
  assert.match(html, /<option value="free_options" selected="">Paid \(with a free trial or plan\)<\/option>/);
});
