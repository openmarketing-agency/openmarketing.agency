import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyHosting, connectHosting, HostingEditor, HostingModeFields, HostingPlanReview, HostingSettings, planHosting, readHostingInputs, requestHosting, resumeProvisioning } from "../components/hosting-settings";
import { SettingsNavigation } from "../components/settings-navigation";

const local = { mode: "local", consoleUrl: "http://localhost:3000", managed: false, applied: true } as const;
const publicUrl = "https://console.example.test";
const direct = { mode: "direct", consoleUrl: publicUrl, managed: false, applied: true, acmeEmail: "ops@example.test" } as const;
const publicHttp = { ...local, mode: "public-http", consoleUrl: "http://192.0.2.42:3000", bindAddress: "0.0.0.0", httpPort: 3000 } as const;
const managedPending = { ...local, mode: "managed-tunnel", managed: true, transition: { state: "pending" } } as const;
const byoTunnel = { ...direct, mode: "tunnel", origin: "http://oma-tunnel-origin:8093", connectorState: "ready" } as const;
const connected = { ...local, connectorState: "connected" } as const;

function modeOptions(html: string) {
  const inputs = [...html.matchAll(/<input\b[^>]*name="mode"[^>]*>/g)].map(([input]) => input);
  const value = (input: string) => input.match(/value="([^"]+)"/)?.[1];
  return { enabled: inputs.filter((input) => !input.includes('disabled=""')).map(value),
    disabled: inputs.filter((input) => input.includes('disabled=""')).map(value) };
}
const provisioningUrl = "https://hosting.example.test";

test("host-disabled Hosting shows the address but no configuration or confirmation controls", async (t) => {
  const status = { ...direct, editable: false, publicAccess: "unconfirmed" } as const;
  t.mock.method(globalThis, "fetch", async () => Response.json(status));
  assert.deepEqual(await requestHosting(), status);
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: status }));
  assert.match(html, /https:\/\/console\.example\.test/);
  assert.match(html, /Check status/);
  assert.match(html, /host operator has disabled Hosting changes/i);
  assert.doesNotMatch(html, /id="hosting-mode"|>Confirm public access<|>Resume provisioning</);
});

test("hosting status loads without caching or following redirects", async (t) => {
  const signal = new AbortController().signal;
  const fetchMock = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.cache, "no-store");
    assert.equal(request.credentials, "same-origin");
    assert.equal(request.redirect, "error");
    assert.equal(request.method, "GET");
    assert.equal(request.signal, signal);
    return Response.json(direct);
  });
  assert.deepEqual(await requestHosting(undefined, signal), direct);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("hosting status surfaces API errors and rejects non-JSON success", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("<html>Sign in</html>"));
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ error: "Hosting is unavailable on this host." }, { status: 503 }));
  await assert.rejects(requestHosting(), { message: "Hosting is unavailable on this host." });
  await assert.rejects(requestHosting(), /Could not load hosting settings/);
});

test("the browser accepts public HTTP hosting status", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(publicHttp));
  assert.deepEqual(await requestHosting(), publicHttp);
});

test("automatically verified Console addresses replace their setup and manual confirmation", async (t) => {
  const publicVerifiedAt = "2026-11-30T08:00:00.000Z";
  for (const status of [direct, { ...direct, mode: "external" as const }, byoTunnel]) {
    const verified = { ...status, publicAccess: "verified", publicVerifiedAt, verificationEnabled: true };
    const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(verified));
    const current = await requestHosting();
    fetchMock.mock.restore();
    assert.deepEqual(current, verified);
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: current }));
    assert.match(html, /Public access verified automatically/);
    assert.match(html, /title="2026-11-30T08:00:00.000Z"/);
    assert.match(html, /Last check<\/span><b>Verified automatically on Nov 30, 2026/);
    assert.doesNotMatch(html, /Confirm public access|Publish the Console hostname|Set up public DNS|Open Cloudflare|An operator confirmed|Checking automatically/);
  }
});

test("eligible Console verification keeps manual fallback while checking automatically", () => {
  const render = (initial: Parameters<typeof HostingEditor>[0]["initial"]) => renderToStaticMarkup(createElement(HostingEditor, { initial }));
  const pending = { ...byoTunnel, publicAccess: "unconfirmed", verificationEnabled: true } as const;
  assert.match(render(pending), /Checking automatically.*Publish the Console hostname.*Confirm public access/);
  for (const unavailable of [{ ...pending, verificationEnabled: false }, { ...pending, applied: false }, { ...local, verificationEnabled: true }]) {
    assert.doesNotMatch(render(unavailable), /Checking automatically/);
  }
});

test("a verified managed Console still shows independent controller state", () => {
  for (const state of ["pending", "failed"] as const) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: {
      ...managedPending, consoleUrl: publicUrl, publicAccess: "verified", transition: { state },
    } }));
    assert.match(html, /Public access verified automatically/);
    assert.match(html, new RegExp(`Hosting controller: ${state}`));
  }
});

test("Settings navigation marks Hosting as the current section", () => {
  const html = renderToStaticMarkup(createElement(SettingsNavigation, { current: "hosting" }));
  assert.match(html, /<a class="ds-tab" aria-current="page" href="\/settings\/hosting">.*Hosting<\/a>/);
  assert.doesNotMatch(html, /href="\/settings\/console"/);
});

test("Hosting does not offer changes before loading host settings", () => {
  const html = renderToStaticMarkup(createElement(HostingSettings));
  assert.match(html, /Loading hosting settings/);
  assert.doesNotMatch(html, /<form|<select|Apply hosting/);
  assert.match(html, /SSH port forwarding/);
});

test("Hosting starts with the current configuration and only the first setup step", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: local }));
  assert.match(html, /Current hosting.*Private only.*http:\/\/localhost:3000/);
  assert.match(html, /aria-current="step"[^>]*>.*Choose mode/);
  assert.match(html, /<button[^>]*>Continue/);
  assert.doesNotMatch(html, /name="consoleUrl"|Review hosting change|Apply hosting changes/);
});

test("Cloudflare reconnect and hostname setup resume at configuration rather than mode selection", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: connected }));
  assert.match(html, /aria-current="step"[^>]*>[^]*?<span>Configure<\/span>/);
  assert.match(html, /Set the Console URL.*name="consoleUrl"/);
  assert.doesNotMatch(html, /name="connectorToken"|id="hosting-mode"/);
});

test("private hosting offers distinct Cloudflare and hosting-controller choices", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: local }));
  for (const mode of ["local", "direct", "external"]) assert.match(html, new RegExp(`name="mode"[^>]*value="${mode}"`));
  assert.match(html, /value="tunnel"\/><b><img[^>]*>Tunnel — your Cloudflare<\/b>/);
  assert.match(html, /value="managed-tunnel"\/><b>Managed tunnel — hosting controller<\/b>/);
  assert.doesNotMatch(html, /value="public-http"/);
  assert.doesNotMatch(html, /Apply hosting/);
  assert.match(html, /href="\/apps">Apps<\/a>/);
});

test("public HTTP is shown as the current mode without offering browser activation", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: publicHttp }));
  assert.match(html, /Public HTTP.*Applied; public reachability not verified/);
  assert.match(html, /Console address.*http:\/\/192\.0\.2\.42:3000/);
  assert.match(html, /unencrypted.*OMA CLI/);
  assert.match(html, /exact app aliases.*same port/);
  assert.doesNotMatch(html, /valid HTTPS certificate/);
  assert.match(html, /<input\b(?=[^>]*value="public-http")(?=[^>]*disabled="")(?=[^>]*checked="")[^>]*>/);
  for (const mode of ["local", "direct", "external"]) assert.match(html, new RegExp(`name="mode" value="${mode}"`));
  assert.match(html, /<button[^>]*disabled=""[^>]*>Continue/);
  assert.doesNotMatch(html, /<input(?![^>]*type="radio")/);
  assert.deepEqual(modeOptions(html), { enabled: ["local", "direct", "external", "tunnel"], disabled: ["public-http", "managed-tunnel"] });
});

test("hosting status describes shared public ingress only in public modes", () => {
  const render = (initial: Parameters<typeof HostingEditor>[0]["initial"]) =>
    renderToStaticMarkup(createElement(HostingEditor, { initial }));
  const privateHtml = render(local);
  assert.match(privateHtml, /Access from this host or over SSH\. Nothing is published/);
  assert.doesNotMatch(privateHtml, /shares one Traefik listener/);
  for (const status of [direct, publicHttp, { ...direct, mode: "external" } as const, byoTunnel, managedPending]) {
    const html = render(status);
    assert.match(html, /shares one Traefik listener.*Console hostname.*exact aliases for public app routes/);
    assert.match(html, /Private APIs and recovery.*not exposed/);
  }
});

test("Cloudflare DNS Records are a shortcut for Direct HTTPS and External reverse proxy", () => {
  for (const status of [direct, { ...direct, mode: "external" } as const]) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: status }));
    assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/:zone\/dns\/records" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare DNS Records/);
  }
  for (const [initial, guidance] of [
    [local, /Nothing is published/],
    [publicHttp, /IPv4 address does not need DNS/],
    [managedPending, /How the controller publishes domains/],
  ] as const) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial }));
    assert.match(html, guidance);
    assert.doesNotMatch(html, /Open Cloudflare DNS Records/);
  }
});

test("the user-owned tunnel wizard does not redirect operators to a separate DNS setup", () => {
  for (const initial of [connected, byoTunnel]) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial }));
    assert.doesNotMatch(html, /Go to DNS|Open Cloudflare DNS Records/);
    assert.match(html, /Open Cloudflare Tunnels/);
    if (initial.mode === "tunnel") assert.match(html, /Published application.*Cloudflare creates the DNS record automatically.*No manual DNS record/);
  }
});

test("existing public modes offer a tunnel directly and keep managed hosting behind Private only", () => {
  for (const mode of ["direct", "external"] as const) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...direct, mode } }));
    assert.deepEqual(modeOptions(html), { enabled: ["local", "direct", "external", "tunnel"], disabled: ["managed-tunnel"] });
    assert.match(html, /Managed tunnel enrolls only a Private only installation/);
    assert.doesNotMatch(html, /before setting up a tunnel/);
  }
});

test("a pending hosting change does not unlock tunnel setup", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...local, applied: false, transition: { state: "pending" } },
  }));
  assert.deepEqual(modeOptions(html), { enabled: ["local", "direct", "external"], disabled: ["tunnel", "managed-tunnel"] });
  assert.match(html, /Wait for the current hosting to be applied before setting up a tunnel/);
});

test("a connected connector beside Direct HTTPS resumes tunnel setup without hiding the current mode", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...direct, connectorState: "connected" } }));
  assert.match(html, /Set the Console URL/);
  assert.match(html, /Connector.*Connected/);
  assert.doesNotMatch(html, /Cloudflare connector connected|The Console is still private/);
});

test("a legacy self-managed tunnel is read-only until disabled on the host", () => {
  for (const managed of [true, false]) {
    const initial = { mode: "tunnel" as const, consoleUrl: publicUrl, managed, applied: true };
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial }));
    assert.match(html, /Tunnel — your Cloudflare/);
    assert.match(html, /https:\/\/console\.example\.test/);
    assert.match(html, /Disable the existing tunnel on the host/);
    assert.doesNotMatch(html, /<input|<select|<form|Plan hosting|Apply hosting/);
  }
});

test("a switchable Cloudflare tunnel offers only non-tunnel modes and defaults to Private only", async (t) => {
  const status = { ...byoTunnel, canSwitchFromTunnel: true, publicAccess: "unconfirmed" } as const;
  t.mock.method(globalThis, "fetch", async () => Response.json(status));
  const current = await requestHosting();
  assert.deepEqual(current, status);
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: current }));
  const picker = html.match(/<div id="hosting-mode" role="radiogroup"[^>]*>(.*?)<\/div>/)?.[1];
  assert.ok(picker);
  assert.deepEqual(modeOptions(html), { enabled: ["local", "direct", "external"], disabled: ["tunnel", "managed-tunnel"] });
  assert.match(picker, /Tunnel — your Cloudflare \(current\)/);
  assert.match(picker, /checked="" value="local"\/><b>Private only<\/b>/);
  assert.match(html, /Managed tunnel enrolls only a Private only installation/);
  assert.match(html, /Publish the Console hostname.*From another network.*Confirm public access/);
  assert.doesNotMatch(html, /oma tunnel disable|name="connectorToken"/);
});

test("the tunnel switch capability does not override hosting locks or an in-progress apply", () => {
  const switching = { ...byoTunnel, canSwitchFromTunnel: true, publicAccess: "unconfirmed" } as const;
  for (const initial of [
    { ...switching, editable: false },
    { ...switching, managed: true },
    { ...managedPending, canSwitchFromTunnel: true },
    { ...switching, transition: { state: "applying" } },
    { ...switching, applied: false },
  ] as const) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial }));
    assert.match(html, /Check status/);
    assert.doesNotMatch(html, /id="hosting-mode"|Review change|Apply hosting changes/);
  }
});

test("managed hosting is locked even before the assigned URL is published", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: managedPending }));
  assert.match(html, /Managed tunnel — hosting controller/);
  assert.match(html, /Private recovery address.*http:\/\/localhost:3000/);
  assert.match(html, /The assigned Console URL is not published yet/);
  assert.match(html, /hosting provider manages this installation’s mode and Console address/);
  assert.doesNotMatch(html, /<form|<input|<select|Resume provisioning|From a different network/);
  const live = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...managedPending, consoleUrl: publicUrl, transition: { state: "live" } },
  }));
  assert.match(live, /Live.*Console address.*https:\/\/console\.example\.test/);
  assert.match(live, /publish the assigned Console URL and configured app hostnames using the same private origin.*http:\/\/oma-tunnel-origin:8093.*requires a compatible controller/);
  assert.doesNotMatch(live, /<form|<input|<select|not published yet|href="https:\/\/console\.example\.test|Open Cloudflare Tunnels/);
});

test("managed provisioning can resume only when the host enables it", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...managedPending, canResume: true } }));
  assert.match(html, /type="button"[^>]*>Resume provisioning<\/button>/);
  assert.doesNotMatch(html, /<form|<input|<select/);
});

test("resuming an enrollment posts without new inputs or credentials", async (t) => {
  const result = { ...managedPending, canResume: true, appDomains: [], dnsRequired: false };
  const fetchMock = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.deepEqual(JSON.parse(String(request.body)), { action: "resume", mode: "managed-tunnel" });
    return Response.json(result);
  });
  assert.deepEqual(await resumeProvisioning(), result);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("a saved public address is not a verified or clickable address", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: direct }));
  assert.match(html, /Applied; public reachability not verified/);
  assert.doesNotMatch(html, /href="https:\/\/console\.example\.test/);
});

test("a stale live transition cannot mark unapplied settings as verified", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...direct, applied: false, transition: { state: "live" } } }));
  assert.match(html, /Pending apply/);
  assert.doesNotMatch(html, /· Live/);
});

test("only explicit apply sends the same input that was previewed", async (t) => {
  const input = { mode: "direct", consoleUrl: `${publicUrl}/`, acmeEmail: "ops@example.test" } as const;
  const bodies: unknown[] = [];
  const change = { ...direct, applied: false, appDomains: ["blog.example.test"], dnsRequired: true };
  t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(new Headers(request.headers).get("Content-Type"), "application/json");
    const payload = JSON.parse(String(request.body));
    bodies.push(payload);
    return Response.json(payload.action === "plan" ? change : { ...change, transition: { state: "pending" } });
  });
  const plan = await planHosting(input);
  assert.equal(plan.result.consoleUrl, publicUrl);
  assert.deepEqual(bodies, [{ action: "plan", ...input }]);
  assert.equal((await applyHosting(plan)).transition?.state, "pending");
  assert.deepEqual(bodies, [{ action: "plan", ...input }, { action: "apply", ...input }]);
});

test("a tunnel exit preview explains the local connector stop without changing the Cloudflare tunnel or DNS", async (t) => {
  const input = { mode: "direct", consoleUrl: publicUrl, acmeEmail: "ops@example.test" } as const;
  const result = { ...direct, applied: false, appDomains: [], dnsRequired: true, stopsOwnConnector: true } as const;
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_path: string, request: RequestInit) => {
    const body = JSON.parse(String(request.body));
    bodies.push(body);
    return Response.json(result);
  });
  const plan = await planHosting(input);
  const render = (result: typeof plan.result) => renderToStaticMarkup(createElement(HostingPlanReview, { result, onApply() {}, onEdit() {} }));
  const html = render(plan.result);
  assert.match(html, /stop its local Cloudflare connector after the replacement is ready on this host/);
  assert.match(html, /The Cloudflare tunnel and its DNS records are not changed/);
  assert.match(html, /Applying can briefly disconnect you/);
  assert.match(html, /After applying, configure DNS and verify the address/);
  assert.doesNotMatch(render({ ...plan.result, stopsOwnConnector: undefined }), /stop its local Cloudflare connector/);
  assert.equal((await applyHosting(plan)).stopsOwnConnector, true);
  assert.deepEqual(bodies, [{ ...input, action: "plan" }, { ...input, action: "apply" }]);
});

test("Cloudflare sends the credential only on Connect, before previewing the hostname", async (t) => {
  const input = { mode: "tunnel", consoleUrl: publicUrl } as const;
  const credential = { value: "synthetic-connector-credential" };
  const result = { ...byoTunnel, appDomains: ["blog.example.test"], dnsRequired: true };
  const privateChange = { ...connected, appDomains: [], dnsRequired: false };
  const token = credential.value;
  const responses = [Response.json({ ...privateChange, connectorToken: token }), Response.json(result), Response.json(result)];
  const bodies: unknown[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
    bodies.push(JSON.parse(String(request.body)));
    assert.equal(credential.value, "");
    return responses.shift();
  });
  assert.deepEqual(await connectHosting(credential), privateChange);
  assert.deepEqual(bodies, [{ mode: "tunnel", action: "connect", connectorToken: token }]);
  const plan = await planHosting({ ...input, ...{ connectorToken: token } });
  assert.deepEqual(plan.inputs, input);
  assert.deepEqual(await applyHosting(plan), result);
  assert.deepEqual(bodies, [{ mode: "tunnel", action: "connect", connectorToken: token }, { action: "plan", ...input }, { action: "apply", ...input }]);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("connecting with a pasted Cloudflare Docker command sends only the connector token", async (t) => {
  const result = { ...connected, appDomains: [], dnsRequired: false };
  const token = "synthetic-connector+/=";
  const fetchMock = t.mock.method(globalThis, "fetch", async (_path: string, request: RequestInit) => {
    assert.deepEqual(JSON.parse(String(request.body)), { mode: "tunnel", action: "connect", connectorToken: token });
    return Response.json(result);
  });
  for (const argument of [token, `'${token}'`, `"${token}"`]) {
    const field = { value: `  docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token ${argument}  ` };
    await connectHosting(field);
    assert.equal(field.value, "");
  }
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("unsupported content in the tunnel credential field is cleared and never submitted", async (t) => {
  const result = { ...connected, appDomains: [], dnsRequired: false };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  const command = "docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token";
  for (const value of [command, `${command} synthetic-token; other-command`, `${command} $(other-command)`, `${command} synthetic-token --token another`, "https://example.test", "a".repeat(16385)]) {
    const field = { value };
    await assert.rejects(connectHosting(field), {
      message: "Paste the Cloudflare connector token or the full Docker command shown by Cloudflare.",
    });
    assert.equal(field.value, "");
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("Cloudflare hostname review needs no credential and defers edge setup until after apply", () => {
  const result = { ...byoTunnel, applied: false, appDomains: ["blog.example.test"], dnsRequired: true };
  const html = renderToStaticMarkup(createElement(HostingPlanReview, { result, onApply() {}, onEdit() {} }));
  assert.doesNotMatch(html, /<input|name="connectorToken"/);
  assert.match(html, /No hostname changes have been made/);
  assert.match(html, /Existing app domains.*blog\.example\.test/);
  assert.match(html, /After applying, publish the hostname in Cloudflare\. No separate DNS setup is needed/);
  assert.doesNotMatch(html, /Published application|oma-tunnel-origin|Open Cloudflare Tunnels|href="https?:[^"]*console\.example\.test/);
});

test("Cloudflare status separates connector readiness from public reachability", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...byoTunnel, transition: { state: "live" } } }));
  assert.match(html, /<span>Connector<\/span><b>Ready<\/b>/);
  assert.match(html, /The connector is ready\. If you haven’t published this hostname yet, add the Cloudflare route below/);
  assert.match(html, /Publish the Console hostname.*Published application.*Full hostname.*console\.example\.test.*Service URL.*http:\/\/oma-tunnel-origin:8093.*Path.*HTTP Host Header.*Leave both blank/);
  assert.match(html, /Verify public access.*From another network/);
  assert.match(html, /peer-isolated HTTP origin.*original Host/);
  assert.match(html, /Publish each configured app alias.*same private origin/);
  assert.match(html, /same-zone wildcard.*Traefik still matches only exact configured hostnames/);
  assert.match(html, /Open Cloudflare Tunnels/);
  assert.doesNotMatch(html, />Live<|value="tunnel"|href="http:\/\/oma-tunnel-origin/);
});

test("Cloudflare status explains what to do while the connector is not ready", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...byoTunnel, connectorState: "starting", transition: { state: "applying" }, applied: false },
  }));
  assert.match(html, /Wait for the connector.*Check status/);
  assert.doesNotMatch(html, /Published application|Verify public access/);
});

test("Cloudflare tunnel setup starts with an empty masked connector field and no Console URL", () => {
  const html = renderToStaticMarkup(createElement(HostingModeFields, { mode: "tunnel", status: local }));
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/tunnels" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare Tunnels/);
  assert.match(html, /Connect the Cloudflare tunnel.*Docker.*Don’t run/);
  assert.match(html, /not a Cloudflare management API token/);
  const password = html.match(/<input(?=[^>]*type="password")(?=[^>]*name="connectorToken")[^>]*>/);
  assert.ok(password);
  assert.doesNotMatch(password[0], /value=|pattern=/);
  assert.doesNotMatch(html, /name="consoleUrl"|Publish the Console hostname|Verify public access/);
});

test("a failed Connect clears the field, ignores echoed credentials, and can be retried", async (t) => {
  const token = "synthetic-connector-credential";
  const credential = { value: token };
  const result = { ...connected, appDomains: [], dnsRequired: false };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ error: `Unexpected response: ${token}` }, { status: 502 }));
  await assert.rejects(connectHosting(credential), (error: Error) => {
    assert.match(error.message, /Could not connect the Cloudflare connector on the OMA host/);
    assert.doesNotMatch(error.message, new RegExp(token));
    return true;
  });
  assert.equal(credential.value, "");
  credential.value = token;
  assert.deepEqual(await connectHosting(credential), result);
  assert.equal(credential.value, "");
});

test("reloading after connection restores the URL step and ignores a stale Private-only failure", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...connected, transition: { state: "failed", message: "Old Private-only reset failed" } },
  }));
  assert.match(html, /Private only.*Cloudflare connector connected/);
  assert.match(html, /Console is still private/);
  assert.match(html, /Set the Console URL.*name="consoleUrl"/);
  assert.match(html, /Review change/);
  assert.doesNotMatch(html, /name="connectorToken"|Hosting change failed|Old Private-only reset failed|Verify public access/);
});

test("Connect explains a typed Docker ownership conflict without showing the response's error text", async (t) => {
  const field = { value: "synthetic-connector-credential" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ code: "CONNECTOR_OWNERSHIP_CONFLICT", error: "synthetic-connector-credential" }, { status: 409 }));
  await assert.rejects(connectHosting(field), (error: Error) => {
    assert.match(error.message, /existing Docker tunnel resource belongs to a different connector/);
    assert.doesNotMatch(error.message, /synthetic-connector-credential/);
    return true;
  });
  assert.equal(field.value, "");
});

test("reloading while the private connector starts offers a status check, not the URL step", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...local, connectorState: "starting" } }));
  assert.match(html, /Connecting the Cloudflare connector/);
  assert.match(html, /Check status/);
  assert.doesNotMatch(html, /name="consoleUrl"|Review change|name="connectorToken"/);
});

test("a stopped private connector can be retried without exposing a hostname field", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...local, connectorState: "degraded" } }));
  assert.match(html, /Cloudflare connector not connected/);
  assert.match(html, /name="connectorToken".*>Try connecting again<\/button>/);
  assert.doesNotMatch(html, /name="consoleUrl"|Review change/);
});

test("managed setup requires a host-configured HTTPS origin and confirms it before preview", () => {
  const fields = (hint?: string) => renderToStaticMarkup(createElement(HostingModeFields, {
    mode: "managed-tunnel", status: { ...local, provisioningUrl: hint },
  }));
  assert.match(fields(), /hosting\.trustedProvisioningUrl/);
  assert.doesNotMatch(fields(), /<input/);
  assert.doesNotMatch(fields("http://hosting.example.test"), /<input/);
  const html = fields(provisioningUrl);
  assert.match(html, /name="provisioningUrl"[^>]*value="https:\/\/hosting\.example\.test"/);
  assert.match(html, /name="installationId"/);
  assert.doesNotMatch(html, /name="consoleUrl"|name="enrollmentToken"/);

  const data = new FormData();
  data.set("installationId", "inst_synthetic");
  data.set("provisioningUrl", `${provisioningUrl}/`);
  assert.throws(() => readHostingInputs(data, "managed-tunnel"), /trusted controller origin/);
  assert.deepEqual(readHostingInputs(data, "managed-tunnel", provisioningUrl), {
    mode: "managed-tunnel", provisioningUrl, installationId: "inst_synthetic",
  });
  for (const value of ["https://different.example.test", `${provisioningUrl}/api`, `${provisioningUrl}?`, "http://hosting.example.test", "https://user@hosting.example.test"]) {
    data.set("provisioningUrl", value);
    assert.throws(() => readHostingInputs(data, "managed-tunnel", provisioningUrl), /trusted controller origin/);
  }
  data.set("provisioningUrl", provisioningUrl);
  data.set("installationId", " inst_synthetic ");
  assert.throws(() => readHostingInputs(data, "managed-tunnel", provisioningUrl), /Enter the installation ID/);
});

test("managed enrollment sends the trusted origin and reserved ID in both actions but the token only with apply", async (t) => {
  const inputs = { mode: "managed-tunnel", provisioningUrl, installationId: "inst_synthetic" } as const;
  const password = { value: "synthetic-one-time-credential" };
  const pending = { ...managedPending, provisioningUrl, appDomains: [], dnsRequired: false };
  const bodies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    const body = JSON.parse(String(request.body));
    bodies.push(body);
    return Response.json(body.action === "plan" ? { ...pending, managed: false } : { ...pending, enrollmentToken: body.enrollmentToken });
  });
  const plan = await planHosting({ ...inputs, ...{ enrollmentToken: password.value } });
  assert.deepEqual(plan.inputs, inputs);
  assert.deepEqual(bodies, [{ ...inputs, action: "plan" }]);
  const token = password.value;
  assert.deepEqual(await applyHosting(plan, password), pending);
  assert.deepEqual(bodies, [{ ...inputs, action: "plan" }, { ...inputs, action: "apply", enrollmentToken: token }]);
  assert.equal(password.value, "");
});

test("a stale managed preview cannot offer enrollment after the host locks hosting", async (t) => {
  const inputs = { mode: "managed-tunnel", provisioningUrl, installationId: "inst_synthetic" } as const;
  const result = { ...managedPending, provisioningUrl, appDomains: [], dnsRequired: false };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  await assert.rejects(planHosting(inputs), /Check hosting status/);
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ ...result, managed: false, provisioningUrl: "https://other.example.test" }));
  await assert.rejects(planHosting(inputs), /Check hosting status/);
});

test("managed review shows the pinned origin, identifies the reservation, and warns about locking", () => {
  const result = { ...managedPending, appDomains: [], dnsRequired: false };
  const managedSetup = { provisioningUrl, installationId: "inst_synthetic" };
  const html = renderToStaticMarkup(createElement(HostingPlanReview, { result, managedSetup, onApply() {}, onEdit() {} }));
  assert.match(html, /https:\/\/hosting\.example\.test/);
  assert.match(html, /inst_synthetic/);
  assert.match(html, /controller assigns the Console URL/);
  assert.doesNotMatch(html, /How the controller publishes domains/);
  assert.match(html, /Enrollment locks the hosting mode and Console address/);
  const password = html.match(/<input(?=[^>]*type="password")(?=[^>]*name="enrollmentToken")[^>]*>/);
  assert.ok(password);
  assert.doesNotMatch(password[0], /value=/);
  assert.doesNotMatch(html, /name="consoleUrl"|name="connectorToken"|href="https?:/);
});

test("a preview with a mismatched or managed mode cannot be applied", async (t) => {
  const response = { ...direct, appDomains: [], dnsRequired: true };
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({ ...response, managed: true }));
  await assert.rejects(planHosting({ mode: "direct" }), /Check hosting status/);
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ ...response, mode: "external" }));
  await assert.rejects(planHosting({ mode: "direct" }), /Check hosting status/);
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ ...response, appDomains: undefined }));
  await assert.rejects(planHosting({ mode: "direct" }), /Could not preview/);
});

test("the confirmation shows the exact Console and app domains and defers detailed DNS instructions", () => {
  const result = { ...direct, applied: false, appDomains: ["first.example.test", "second.example.test"], dnsRequired: true };
  const html = renderToStaticMarkup(createElement(HostingPlanReview, { result, onApply() {}, onEdit() {} }));
  assert.match(html, /No changes have been made/);
  for (const address of [result.consoleUrl, ...result.appDomains]) assert.ok(html.includes(address));
  assert.match(html, /After applying, configure DNS and verify the address/);
  assert.doesNotMatch(html, /Set up public DNS|Open Cloudflare DNS Records/);
  assert.match(html, /Existing app domains may/);
  assert.match(html, /Review existing DNS and edge routes, including wildcards/);
  assert.match(html, /turns off public sign-up/);
  assert.match(html, /type="button"[^>]*>Apply hosting changes<\/button>/);
  assert.doesNotMatch(html, /href="https:\/\/console\.example\.test/);
});

test("DNS guidance for applied hosting distinguishes direct HTTPS from an external proxy", () => {
  const render = (mode: "direct" | "external") => renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...direct, mode },
  }));
  assert.match(render("direct"), /A record.*server’s public IPv4.*DNS for each app alias.*AAAA.*TCP 80.*443/);
  assert.match(render("external"), /A record.*proxy’s public IPv4.*not OMA’s private listener.*CNAME.*proxy hostname.*HTTPS.*original Host/);
});

test("public forms only expose settings relevant to their selected hosting mode", () => {
  const render = (status: Parameters<typeof HostingModeFields>[0]["status"]) => renderToStaticMarkup(createElement(HostingModeFields, {
    mode: status.mode === "direct" || status.mode === "external" ? status.mode : "local", status,
  }));
  assert.doesNotMatch(render(local), /name="consoleUrl"|name="trustedProxyIps"|name="acmeEmail"/);
  assert.match(render(direct), /name="acmeEmail"[^>]*value="ops@example\.test"/);
  assert.doesNotMatch(render(direct), /name="trustedProxyIps"/);
  const external = render({ ...direct, mode: "external", bindAddress: "127.0.0.1", httpPort: 8080, trustedProxyIps: ["127.0.0.1", "10.0.0.2/32"] });
  assert.match(external, /name="trustedProxyIps"[^>]*value="127\.0\.0\.1, 10\.0\.0\.2\/32"/);
  assert.match(external, /name="httpPort"[^>]*value="8080"/);
  assert.doesNotMatch(external, /name="acmeEmail"|name="[^"]*(token|secret|apiKey)/i);
});

test("an in-progress apply does not offer another plan; pending and failure stay visible", () => {
  const render = (state: "applying" | "pending" | "failed") => renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...direct, applied: false, transition: { state, message: "Host-side check details" } },
  }));
  const applying = render("applying");
  assert.match(applying, /Applying hosting changes/);
  assert.match(applying, /Check status/);
  assert.doesNotMatch(applying, /Choose how to reach|Review change|Apply hosting changes/);
  assert.match(render("pending"), /Pending verification.*Host-side check details/);
  assert.match(render("failed"), /Hosting change failed.*Host-side check details/);
});

test("pending HTTPS shows an external check only after local settings are applied", () => {
  const render = (applied: boolean) => renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...direct, applied, transition: { state: "pending" } },
  }));
  assert.match(render(true), /From another network, verify DNS.*HTTPS certificate.*expected Console/);
  assert.match(render(false), /Check status again after the host is ready/);
  assert.doesNotMatch(render(false), /From another network/);
});

test("every applied public hosting mode can record a check and replaces setup guidance after confirmation", () => {
  for (const status of [direct, { ...direct, mode: "external" as const }, byoTunnel, publicHttp,
    { ...managedPending, consoleUrl: publicUrl, connectorState: "ready" as const }]) {
    const pending = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...status, publicAccess: "unconfirmed" } }));
    assert.match(pending, /Confirm public access/);
    if (status.mode === "public-http") assert.match(pending, /allowed client.*unencrypted/i);
    const confirmed = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...status, transition: { state: "pending" }, publicAccess: "confirmed" } }));
    assert.match(confirmed, /Public access confirmed/);
    assert.doesNotMatch(confirmed, /Pending verification|Confirm public access|Publish the Console hostname|Set up public DNS/);
  }
  for (const initial of [local, managedPending, { ...byoTunnel, connectorState: "starting" as const }, { ...direct, applied: false }]) {
    assert.doesNotMatch(renderToStaticMarkup(createElement(HostingEditor, { initial })), /Confirm public access/);
  }
});
