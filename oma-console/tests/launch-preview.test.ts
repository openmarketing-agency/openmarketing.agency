/** Verifies that a product launch is reviewed as its board's own submission form, filled in with what OMA will send. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { LaunchPreview, fieldProblem, launchDay } from "../components/launch-preview";
import { NativePreview } from "../components/native-preview";
import type { CampaignPublication } from "../lib/server/agent-publications";

function launch(platform: string, fields: Record<string, unknown> | string, extra: Partial<CampaignPublication> = {}): CampaignPublication {
  return {
    id: "l1", revision: 1, status: "pending_approval", platform, kind: "product-launch", awaitingPublisher: false,
    createdAt: "2035-01-01T08:00:00+00:00", account: { id: "maker@ledgerkit.app", displayName: "", handle: "", avatar: "" },
    accountChoice: null, accountOptions: [],
    content: { title: "Ledgerkit", text: typeof fields === "string" ? fields : JSON.stringify(fields), media: [] },
    target: { providerId: "", url: "https://ledgerkit.app/", text: "", author: "", authorName: "", handle: "", avatar: "", title: "", community: "",
      postedAt: null, stats: {}, parent: null }, approval: null, result: null, answers: null, rationale: "", checks: [], author: "",
    scheduledAt: null, scheduleVersion: 0, scheduleEditable: false, scheduledHold: false, canPostNow: false, ...extra,
  };
}

const productHunt = {
  tagline: "Invoices that send themselves",
  description: "Recurring invoices for freelance designers.",
  pricing: "free_options",
  topics: ["Invoicing", "Freelance"],
  thumbnail_url: "https://ledgerkit.app/logo.png",
  gallery_urls: ["https://ledgerkit.app/one.png", "https://ledgerkit.app/two.png"],
  first_comment: "Hi Product Hunt, I'm Priya.",
  launch_date: "2035-01-15",
};

test("draws a Product Hunt launch as Product Hunt's form, with its sections, limits, choices and images", () => {
  const html = renderToStaticMarkup(createElement(NativePreview, { item: launch("product-hunt", productHunt) }));
  assert.match(html, /aria-label="Product Hunt submission form, filled in"/);
  assert.match(html, /aria-label="Main info"[^]*aria-label="Images and media"[^]*aria-label="Makers"[^]*aria-label="Extras"[^]*aria-label="Launch"/,
    "sections follow the form's order");
  assert.match(html, /Name of the launch[^]*9\/40[^]*Ledgerkit/);
  assert.match(html, /Tagline[^]*29\/60[^]*Invoices that send themselves/);
  assert.match(html, /<li>Invoicing<\/li><li>Freelance<\/li>/);
  assert.match(html, /role="radio" aria-checked="true" data-on="true">[^]*Paid \(with a free trial or plan\)/, "the chosen pricing is checked");
  assert.match(html, /role="radio" aria-checked="true" data-on="true">[^]*I worked on this product/, "the maker is added unless the draft says not");
  assert.match(html, /<img src="https:\/\/ledgerkit.app\/one.png" alt="Gallery image 1"/);
  assert.match(html, /Launch date[^]*Monday, January 15, 2035[^]*12:01 a\.m\. Pacific/);
  assert.doesNotMatch(html, /Video|X account of the launch/, "optional fields the draft leaves empty aren't drawn");
  assert.doesNotMatch(html, /&quot;tagline&quot;/, "the raw JSON isn't shown");
});

test("flags a field that is empty or outside the board's limits before the reviewer approves", () => {
  const over = { ...productHunt, tagline: "x".repeat(65) };
  const missing = Object.fromEntries(Object.entries(over).filter(([key]) => key !== "thumbnail_url"));
  const html = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("product-hunt", missing) }));
  assert.match(html, /data-problem=""[^]*Tagline[^]*data-over="true">65\/60[^]*5 over the limit/);
  assert.match(html, /Thumbnail[^]*Not filled in/);
  assert.equal(fieldProblem({ key: "d", label: "D", kind: "long", limit: [50, 500] }, "short"), "45 short of the minimum");
});

test("gives every launch board its own form", () => {
  const tiny = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("tinylaunch", {
    tagline: "Invoices that send themselves", description: "Recurring invoices.", category: "Finance",
    logo_url: "https://ledgerkit.app/logo.png", maker: { first_name: "Priya", last_name: "Nair", handle: "priya_n" } }) }));
  assert.match(tiny, /TinyLaunch[^]*Launch your startup[^]*Maker profile[^]*<strong>Priya Nair<\/strong><span>@priya_n<\/span>/);
  assert.match(tiny, /The first open day/, "next-free is the first free date");

  const saas = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("saas-page", {
    tagline: "Invoices that send themselves", description: "d".repeat(60), longDescription: "l".repeat(240),
    logo: "https://ledgerkit.app/logo.png", images: ["https://ledgerkit.app/one.png"], category: "Finance", tags: "invoicing, freelance",
    productType: "Web App", pricingModel: "Freemium", hasFreePlan: true, developmentStage: "Live", weekStart: "next-open" }) }));
  assert.match(saas, /Short description[^]*60\/500[^]*Long description[^]*240\/5000/);
  assert.match(saas, /<li>invoicing<\/li><li>freelance<\/li>/, "comma-separated tags become chips");
  assert.match(saas, /Free plan[^]*Yes/);

  const toolfound = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("toolfound-mcp", "Invoicing for freelance designers.") }));
  assert.match(toolfound, /Submit a tool[^]*Description[^]*Invoicing for freelance designers\./, "a plain-text board shows its text");

  const devhunt = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("devhunt", {
    tagline: "Invoices", description: "Recurring invoices.", logo_url: "https://ledgerkit.app/logo.png",
    github_url: "https://github.com/ledgerkit/ledgerkit" }) }));
  assert.match(devhunt, /DevHunt[^]*GitHub repository[^]*github.com\/ledgerkit/);
});

test("shows the booked launch day once the board confirms it, and the first open day before", () => {
  assert.equal(launchDay("next-open"), "The first open day");
  assert.equal(launchDay(undefined), "The first open day");
  assert.equal(launchDay("2035-01-15"), "Monday, January 15, 2035");
  const booked = renderToStaticMarkup(createElement(LaunchPreview, { item: launch("product-hunt", { ...productHunt, launch_date: "next-open" },
    { launchDate: "2035-01-22" }) }));
  assert.match(booked, /class="np-launch-day">[^]*Monday, January 22, 2035/);
});
