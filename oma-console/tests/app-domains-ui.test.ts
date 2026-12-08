import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicDomainRoutes } from "../components/app-domains";
import type { AppDomains } from "../lib/apps";
import { appsClient } from "../lib/apps-client";

const routes: AppDomains["routes"] = [
  { name: "web", host: "wordpress.localhost", domains: ["news.example.test"] },
  { name: "media", host: "media.wordpress.localhost", domains: [] },
];
const render = (routes: AppDomains["routes"], hosting?: Parameters<typeof PublicDomainRoutes>[0]["hosting"]) => renderToStaticMarkup(createElement(PublicDomainRoutes, {
  routes, hosting, disabled: false, onChange: async () => true,
}));

test("host-disabled Domains shows configured aliases without edit or publication prompts", () => {
  const pending = { ...routes[0], public_access: [{ host: "news.example.test", url: "http://news.example.test:3000", revision: "a".repeat(64) }] };
  const html = renderToStaticMarkup(createElement(PublicDomainRoutes, {
    routes: [pending], hosting: { mode: "public-http" }, editable: false, disabled: false, onChange: async () => true,
  }));
  assert.match(html, /http:\/\/news\.example\.test:3000/);
  assert.match(html, /Pending verification/);
  assert.match(html, /host operator has disabled domain changes/i);
  assert.doesNotMatch(html, /name="host"|>Add alias<|Remove alias|Open Cloudflare DNS Records|>Confirm public access</);
});

test("public routes show generated default hostnames and only configured aliases can be removed", () => {
  const html = render(routes);
  assert.match(html, /<b>Default address · web<\/b><span>wordpress\.localhost<\/span>/);
  assert.match(html, /<b>Default address · media<\/b><span>media\.wordpress\.localhost<\/span>/);
  assert.match(html, /name="host"/);
  assert.match(html, /Add domain/);
  assert.match(html, /Remove alias news\.example\.test from web/);
  assert.doesNotMatch(html, /Remove alias [^"]*localhost/);
  assert.match(html, /No domains yet/);
});

test("the domain editor comes before the publication step", () => {
  const html = render(routes, { mode: "direct" });
  assert.match(html, /wordpress\.localhost.*news\.example\.test.*Add domain.*<h3 class="ds-group-title">Publish it<\/h3>.*Open Cloudflare DNS Records/);
});

test("the editor distinguishes saved aliases from public DNS and HTTPS verification", () => {
  const html = render(routes, { mode: "direct" });
  assert.match(html, /Saving a domain doesn’t publish it or check DNS or HTTPS/);
  assert.match(html, /<details\b[^>]*>.*exact alias.*Traefik listener shared with the Console.*<\/details>/);
});

test("app domains keep DNS shortcuts for Direct HTTPS and External reverse proxy", () => {
  for (const input of [routes, [{ ...routes[0], domains: [] }]]) {
    for (const mode of ["direct", "external"] as const) {
      const html = render(input, { mode });
      assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/:zone\/dns\/records" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare DNS Records/);
      assert.match(html, mode === "direct" ? /Direct HTTPS.*public Traefik host/ : /External reverse proxy.*original hostname/);
      assert.doesNotMatch(html, /Open Cloudflare Tunnels/);
    }
  }
});

test("own-tunnel app domains link only to Cloudflare Tunnels and explain automatic DNS", () => {
  const html = render(routes, { mode: "tunnel", origin: "http://oma-tunnel-origin:8093" });
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/tunnels" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare Tunnels/);
  assert.match(html, /Cloudflare creates DNS automatically.*Open Cloudflare Tunnels.*<details\b[^>]*>/);
  const details = html.match(/<details\b([^>]*)>(.*?)<\/details>/);
  assert.ok(details, "Tunnel setup details should be available on demand");
  assert.doesNotMatch(details[1], /\bopen\b/);
  assert.match(details[2], /Routes → Add route → Published application.*exact alias/);
  assert.match(details[2], /same Service URL as the Console: <code>http:\/\/oma-tunnel-origin:8093<\/code>/);
  assert.match(details[2], /<strong>Path<\/strong> blank.*<strong>HTTP Host Header<\/strong> unset.*original hostname/);
  assert.match(details[2], /same-zone wildcard.*exact configured aliases/);
  assert.doesNotMatch(html, /Open Cloudflare DNS Records/);
});

test("own-tunnel setup without an origin still identifies the Console's Service URL", () => {
  const html = render(routes, { mode: "tunnel" });
  assert.match(html, /<details\b[^>]*>.*same Service URL as the Console.*<\/details>/);
});

test("Public HTTP app aliases need DNS even though the Console's IPv4 address does not", () => {
  const html = render(routes, { mode: "public-http" });
  assert.match(html, /Public HTTP.*Point DNS at the Console’s IPv4 address.*same port.*unencrypted/);
  assert.match(html, /<details\b[^>]*>.*Console’s IPv4 address does not need DNS.*<\/details>/);
  assert.match(html, /Open Cloudflare DNS Records/);
  assert.doesNotMatch(html, /Open Cloudflare Tunnels/);
});

test("managed tunnels defer app publication to the controller", () => {
  for (const [hosting, guidance] of [
    [{ mode: "managed-tunnel" }, /Managed tunnel.*oma console provision.*compatible controller publishes the app hostnames on the same tunnel as the Console/],
    [undefined, /Check the current hosting mode/],
  ] as const) {
    const html = render(routes, hosting);
    assert.match(html, guidance);
    assert.doesNotMatch(html, /Open Cloudflare DNS Records|Open Cloudflare Tunnels/);
  }
});

test("Private only can save aliases but cannot publish them", () => {
  const html = render(routes, { mode: "local" });
  assert.match(html, /<button\b(?![^>]*\sdisabled=)[^>]*type="submit">Add domain/);
  assert.match(html, /Private only.*Aliases can be saved but not published in this mode/);
  assert.doesNotMatch(html, /Open Cloudflare DNS Records|Open Cloudflare Tunnels/);
});

test("a catalog app with no public routes offers no domain edits", () => {
  const html = render([], { mode: "tunnel" });
  assert.match(html, /This app has no public routes/);
  assert.doesNotMatch(html, /<form|<input|<button|Publish it|Open Cloudflare/);
});

test("mixed Public HTTP alias status offers manual confirmation only for the exact pending alias", () => {
  const html = render([{ ...routes[0], domains: ["news.example.test", "new.example.test", "local.localhost"], public_access: [
    { host: "news.example.test", url: "http://news.example.test:3080", revision: "a".repeat(64), confirmed_at: "2026-11-30T08:00:00.000Z" },
    { host: "new.example.test", url: "http://new.example.test:3080", revision: "b".repeat(64) },
  ] }], { mode: "public-http" });
  assert.match(html, /news\.example\.test.*Public access confirmed/);
  assert.match(html, /new\.example\.test.*Pending verification/);
  assert.match(html, /Open Cloudflare DNS Records.*another network.*href="http:\/\/new\.example\.test:3080"/);
  assert.match(html, /type="checkbox"[^>]*required/);
  assert.match(html, /Confirm public access for new\.example\.test/);
  assert.doesNotMatch(html, /Confirm public access for (news\.example\.test|local\.localhost)/);
  assert.match(html, /not continuously monitored/i);
});

test("confirmed aliases retain their receipt without instructing operators to republish", () => {
  const html = render([{ ...routes[0], public_access: [
    { host: "news.example.test", url: "https://news.example.test", revision: "a".repeat(64), confirmed_at: "2026-11-30T08:00:00.000Z" },
  ] }], { mode: "managed-tunnel" });
  assert.match(html, /Public access confirmed/);
  assert.doesNotMatch(html, /Pending verification|Confirm public access|oma console provision/);
});

test("mixed alias receipts keep publishing, automatic checking and manual fallback scoped to pending aliases", async (t) => {
  const verified_at = "2026-11-30T08:00:00.000Z";
  const public_access = [
    { host: "news.example.test", url: "https://news.example.test", revision: "a".repeat(64), verified_at },
    { host: "manual.example.test", url: "https://manual.example.test", revision: "b".repeat(64), confirmed_at: verified_at },
    { host: "pending.example.test", url: "https://pending.example.test", revision: "c".repeat(64), verification_enabled: true },
  ];
  const payload = { routes: [{ ...routes[0], domains: [...public_access.map(({ host }) => host), "private.localhost"], public_access }] };
  t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  const read = await appsClient.domains({ app_id: "wordpress" });
  assert.deepEqual(read, payload);
  const html = render(read.routes, { mode: "direct" });
  assert.match(html, /news\.example\.test<\/strong><span data-tone="good" title="2026-11-30T08:00:00.000Z">Public access verified automatically/);
  assert.match(html, /manual\.example\.test<\/strong><span[^>]*>Public access confirmed/);
  assert.match(html, /pending\.example\.test<\/strong><span>Pending verification.*Checking automatically/);
  const publication = html.split("Publish it")[1].split("Confirm public access")[0];
  assert.match(publication, /pending\.example\.test/);
  assert.doesNotMatch(publication, /news\.example\.test|manual\.example\.test|private\.localhost/);
  assert.match(html, /Confirm public access for pending\.example\.test/);
  assert.doesNotMatch(html, /Confirm public access for (news\.example\.test|manual\.example\.test|private\.localhost)/);
});

test("a verified alias does not get publication guidance even with a private alias on the route", () => {
  const html = render([{ ...routes[0], domains: ["news.example.test", "private.localhost"], public_access: [
    { host: "news.example.test", url: "https://news.example.test", revision: "a".repeat(64), verified_at: "2026-11-30T08:00:00.000Z" },
  ] }], { mode: "managed-tunnel" });
  assert.match(html, /Public access verified automatically/);
  assert.doesNotMatch(html, /Publish it|Confirm public access|Checking automatically|oma console provision/);
});
