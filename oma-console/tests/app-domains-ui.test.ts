import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PublicDomainRoutes } from "../components/app-domains";
import type { AppDomains } from "../lib/apps";

const routes: AppDomains["routes"] = [
  { name: "web", host: "wordpress.localhost", domains: ["news.example.test"] },
  { name: "media", host: "media.wordpress.localhost", domains: [] },
];
const render = (routes: AppDomains["routes"]) => renderToStaticMarkup(createElement(PublicDomainRoutes, {
  routes, disabled: false, onChange: async () => true,
}));

test("public routes show generated default hostnames and only configured aliases can be removed", () => {
  const html = render(routes);
  assert.match(html, /Default hostname:.*wordpress\.localhost/);
  assert.match(html, /Default hostname:.*media\.wordpress\.localhost/);
  assert.match(html, /name="host"/);
  assert.match(html, /Add alias/);
  assert.match(html, /Remove alias news\.example\.test from web/);
  assert.doesNotMatch(html, /Remove alias [^"]*localhost/);
  assert.match(html, /No aliases configured/);
});

test("the editor distinguishes saved aliases from public DNS and HTTPS verification", () => {
  const html = render(routes);
  assert.match(html, /DNS.*shared ingress target/);
  assert.match(html, /Saving an alias does not verify public DNS or HTTPS/);
});

test("app domains link to Cloudflare DNS before and after aliases are saved", () => {
  for (const input of [routes, [{ ...routes[0], domains: [] }]]) {
    const html = render(input);
    assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/:zone\/dns\/records" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare DNS Records/);
    assert.match(html, /Direct HTTPS.*public Traefik host/);
    assert.match(html, /External reverse proxy.*original hostname/);
    assert.match(html, /Private only.*Public DNS alone won’t make the app reachable/);
    assert.match(html, /Tunnel.*Console-only.*does not publish this app/);
  }
});

test("a catalog app with no public routes offers no domain edits", () => {
  const html = render([]);
  assert.match(html, /This app has no public routes/);
  assert.doesNotMatch(html, /<form|<input|<button|Open Cloudflare DNS Records/);
});
