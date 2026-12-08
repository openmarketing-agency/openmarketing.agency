import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConsoleDomainEditor, ConsoleDomainSettings, requestConsoleDomain } from "../components/console-domain-settings";
import { SettingsNavigation } from "../components/settings-navigation";

test("the Console URL settings load and stage through the same-origin API", async (t) => {
  const current = { url: "http://localhost:3000", applied: true };
  const staged = { url: "https://console.example.test", applied: false };
  const signal = new AbortController().signal;
  const fetchMock = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/console-domain");
    if (request.method === "GET") {
      assert.equal(request.signal, signal);
      assert.equal(request.cache, "no-store");
      return Response.json(current);
    }
    assert.equal(request.method, "POST");
    assert.equal(new Headers(request.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(request.body)), { url: staged.url });
    return Response.json(staged);
  });

  assert.deepEqual(await requestConsoleDomain(undefined, signal), current);
  assert.deepEqual(await requestConsoleDomain({ url: staged.url }), staged);
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("host unavailability preserves the operator-safe message", async (t) => {
  const error = "Console URL settings are unavailable on this host.";
  t.mock.method(globalThis, "fetch", async () => Response.json({ error }, { status: 503 }));

  await assert.rejects(requestConsoleDomain(), { message: error });
});

test("a non-JSON response is not reported as a successful save", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>Sign in</html>"));

  await assert.rejects(requestConsoleDomain({ url: "https://console.example.test" }), {
    message: "Could not confirm the Console URL was saved. Reload Settings before trying again.",
  });
});

test("the Console URL editor shows whether the displayed URL is applied or pending", () => {
  const url = "https://console.example.test";
  const render = (applied: boolean) => renderToStaticMarkup(createElement(ConsoleDomainEditor, { initial: { url, applied } }));

  assert.match(render(true), /role="status"[^>]*>Applied: <strong[^>]*>https:\/\/console\.example\.test/);
  const pending = render(false);
  assert.match(pending, /role="status"[^>]*>Saved, pending apply: <strong[^>]*>https:\/\/console\.example\.test/);
  assert.match(pending, /<input[^>]*type="url"[^>]*value="https:\/\/console\.example\.test"/);
});

test("the Settings panel explains DNS, TLS and how to apply before enabling edits", () => {
  const html = renderToStaticMarkup(createElement(ConsoleDomainSettings));
  assert.match(html, /Loading Console URL/);
  assert.doesNotMatch(html, /<form|<input/);
  assert.match(html, /DNS.*shared ingress.*TLS/);
  assert.match(html, /stop and restart.*make dev/);
  assert.match(html, /sudo oma stop.*sudo oma setup.*sudo oma start/);
  assert.match(html, /does not restart OMA or navigate/);
});

test("a managed Console URL is visible but never editable", async (t) => {
  const managed = { url: "https://managed.console.example.test", applied: true, managed: true };
  t.mock.method(globalThis, "fetch", async () => Response.json(managed));
  assert.deepEqual(await requestConsoleDomain(), managed);
  const html = renderToStaticMarkup(createElement(ConsoleDomainEditor, { initial: managed }));
  assert.match(html, /Managed by OMA/);
  assert.match(html, /managed\.console\.example\.test/);
  assert.doesNotMatch(html, /<input|<form|Save URL/);
});

test("Settings navigation has one entry for the Console address and hosting mode", () => {
  const html = renderToStaticMarkup(createElement(SettingsNavigation, { current: "hosting" }));
  assert.match(html, /<a class="ds-tab" aria-current="page" href="\/settings\/hosting">.*Hosting<\/a>/);
  assert.doesNotMatch(html, /href="\/settings\/console"/);
});
