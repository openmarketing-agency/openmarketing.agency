import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyHosting, HostingEditor, HostingModeFields, HostingPlanReview, HostingSettings, planHosting, readHostingInputs, requestHosting, resumeProvisioning } from "../components/hosting-settings";
import { SettingsNavigation } from "../components/settings-navigation";

const local = { mode: "local", consoleUrl: "http://localhost:3000", managed: false, applied: true } as const;
const publicUrl = "https://console.example.test";
const direct = { mode: "direct", consoleUrl: publicUrl, managed: false, applied: true, acmeEmail: "ops@example.test" } as const;
const publicHttp = { ...local, mode: "public-http", consoleUrl: "http://192.0.2.42:3000", bindAddress: "0.0.0.0", httpPort: 3000 } as const;
const managedPending = { ...local, mode: "managed-tunnel", managed: true, transition: { state: "pending" } } as const;
const byoTunnel = { ...direct, mode: "tunnel", origin: "http://oma-tunnel-origin:8093", connectorState: "ready" } as const;
const provisioningUrl = "https://hosting.example.test";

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

test("Settings navigation marks Hosting as the current section", () => {
  const html = renderToStaticMarkup(createElement(SettingsNavigation, { current: "hosting" }));
  assert.match(html, /<a aria-current="page" href="\/settings\/hosting">Hosting<\/a>/);
  assert.doesNotMatch(html, /href="\/settings\/console"/);
});

test("Hosting does not offer changes before loading host settings", () => {
  const html = renderToStaticMarkup(createElement(HostingSettings));
  assert.match(html, /Loading hosting settings/);
  assert.doesNotMatch(html, /<form|<select|Apply hosting/);
  assert.match(html, /SSH port forwarding/);
});

test("private hosting offers distinct Cloudflare and hosting-controller choices", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: local }));
  for (const mode of ["local", "direct", "external"]) assert.match(html, new RegExp(`<option value="${mode}"`));
  assert.match(html, /<option value="tunnel">Tunnel — your Cloudflare<\/option>/);
  assert.match(html, /<option value="managed-tunnel">Managed tunnel — hosting controller<\/option>/);
  assert.doesNotMatch(html, /<option[^>]*value="public-http"/);
  assert.doesNotMatch(html, /Apply hosting/);
  assert.match(html, /href="\/apps">Apps<\/a>/);
});

test("public HTTP is shown as the current mode without offering browser activation", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: publicHttp }));
  assert.match(html, /Public HTTP · Applied; public reachability not verified/);
  assert.match(html, /Console address:.*http:\/\/192\.0\.2\.42:3000/);
  assert.match(html, /unencrypted.*OMA CLI/);
  assert.doesNotMatch(html, /valid HTTPS certificate/);
  assert.match(html, /<option\b(?=[^>]*value="public-http")(?=[^>]*disabled="")(?=[^>]*selected="")[^>]*>/);
  for (const mode of ["local", "direct", "external"]) assert.match(html, new RegExp(`<option value="${mode}"`));
  assert.match(html, /<button[^>]*disabled=""[^>]*>Plan hosting change<\/button>/);
  assert.doesNotMatch(html, /<input|<option value="(?:managed-)?tunnel"/);
});

test("Cloudflare DNS Records are reachable from Console hosting in every mode", () => {
  for (const status of [local, direct, publicHttp, { ...direct, mode: "external" } as const, byoTunnel, managedPending]) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: status }));
    assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/:zone\/dns\/records" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare DNS Records/);
  }
  assert.match(renderToStaticMarkup(createElement(HostingEditor, { initial: local })), /Private only does not need public DNS/);
  assert.match(renderToStaticMarkup(createElement(HostingEditor, { initial: managedPending })), /The hosting controller manages DNS for the assigned Console hostname/);
});

test("existing public modes require a switch to Private only before tunnel setup", () => {
  for (const mode of ["direct", "external"] as const) {
    const html = renderToStaticMarkup(createElement(HostingEditor, { initial: { ...direct, mode } }));
    assert.match(html, /<option value="local">Private only<\/option>/);
    assert.doesNotMatch(html, /<option value="(?:managed-)?tunnel"/);
    assert.match(html, /Switch to Private only.*before setting up a tunnel/);
  }
});

test("a pending switch to Private only does not unlock tunnel setup", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...local, applied: false, transition: { state: "pending" } },
  }));
  assert.doesNotMatch(html, /<option value="(?:managed-)?tunnel"/);
  assert.match(html, /Wait for private hosting to be applied before setting up a tunnel/);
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

test("managed hosting is locked even before the assigned URL is published", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: managedPending }));
  assert.match(html, /Managed tunnel — hosting controller/);
  assert.match(html, /Private recovery address:.*http:\/\/localhost:3000/);
  assert.match(html, /The assigned Console URL is not published yet/);
  assert.match(html, /hosting provider manages this installation’s mode and Console address/);
  assert.doesNotMatch(html, /<form|<input|<select|Resume provisioning|From a different network/);
  const live = renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...managedPending, consoleUrl: publicUrl, transition: { state: "live" } },
  }));
  assert.match(live, /Live.*Console address:.*https:\/\/console\.example\.test/);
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

test("Cloudflare preview never sends the connector credential; apply clears and sends it once", async (t) => {
  const input = { mode: "tunnel", consoleUrl: publicUrl } as const;
  const credential = { value: "synthetic-connector-credential" };
  const result = { ...byoTunnel, appDomains: [], dnsRequired: true };
  const responses = [new Response(JSON.stringify(result)), Response.json({ ...result, connectorToken: credential.value })];
  const bodies: unknown[] = [];
  const fetchMock = t.mock.method(globalThis, "fetch", async (path: string, request: RequestInit) => {
    assert.equal(path, "/api/settings/hosting");
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
    bodies.push(JSON.parse(String(request.body)));
    if (bodies.length === 2) assert.equal(credential.value, "");
    return responses.shift();
  });
  const plan = await planHosting({ ...input, ...{ connectorToken: credential.value } });
  assert.deepEqual(plan.inputs, input);
  assert.deepEqual(bodies, [{ action: "plan", ...input }]);
  const token = credential.value;
  assert.deepEqual(await applyHosting(plan, credential), result);
  assert.deepEqual(bodies, [{ action: "plan", ...input }, { action: "apply", ...input, connectorToken: token }]);
  assert.equal(fetchMock.mock.callCount(), 2);
});

test("Cloudflare review collects an empty password and shows the private origin instructions", () => {
  const result = { ...byoTunnel, applied: false, appDomains: [], dnsRequired: true };
  const html = renderToStaticMarkup(createElement(HostingPlanReview, { result, onApply() {}, onEdit() {} }));
  assert.match(html, /<input type="password"[^>]*name="connectorToken"[^>]*>/);
  assert.doesNotMatch(html.match(/<input type="password"[^>]*>/)?.[0] ?? "", /value=/);
  assert.match(html, /Published application.*Hostname:.*console\.example\.test.*Service URL:.*http:\/\/oma-tunnel-origin:8093.*HTTP Host Header.*original Host/);
  assert.match(html, /not a Cloudflare management API token/);
  assert.match(html, /Cloudflare creates the DNS record when you save the route/);
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/tunnels"/);
  assert.doesNotMatch(html, /Point public DNS at your reverse proxy|href="https?:[^"]*(?:oma-tunnel-origin|console\.example\.test)/);
});

test("Cloudflare status separates connector readiness from public reachability", () => {
  const html = renderToStaticMarkup(createElement(HostingEditor, { initial: byoTunnel }));
  assert.match(html, /Connector status:.*ready/);
  assert.match(html, /Published application.*Hostname:.*console\.example\.test.*Service URL:.*http:\/\/oma-tunnel-origin:8093.*HTTP Host Header.*original Host/);
  assert.match(html, /Open Cloudflare Tunnels/);
  assert.match(html, /From a different network, verify DNS/);
  assert.doesNotMatch(html, /<option value="tunnel"|href="http:\/\/oma-tunnel-origin/);
});

test("Cloudflare tunnel setup links to the dashboard before a connector token is entered", () => {
  const html = renderToStaticMarkup(createElement(HostingModeFields, { mode: "tunnel", status: local }));
  assert.match(html, /href="https:\/\/dash\.cloudflare\.com\/\?to=\/:account\/tunnels" target="_blank" rel="noopener noreferrer"[^>]*>Open Cloudflare Tunnels/);
  assert.doesNotMatch(html, /name="connectorToken"/);
});

test("a failed credential-bearing apply clears the field without displaying an echoed token", async (t) => {
  const token = "synthetic-connector-credential";
  const credential = { value: token };
  const inputs = { mode: "tunnel", consoleUrl: publicUrl } as const;
  const result = { ...byoTunnel, appDomains: [], dnsRequired: false };
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: `Unexpected response: ${token}` }, { status: 502 }));
  await assert.rejects(applyHosting({ inputs, result }, credential), /Could not confirm the hosting change/);
  assert.equal(credential.value, "");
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
  assert.match(html, /Enrollment locks the hosting mode and Console address/);
  const password = html.match(/<input type="password"[^>]*name="enrollmentToken"[^>]*>/);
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

test("the confirmation shows exact Console and app domains plus DNS work before Apply", () => {
  const result = { ...direct, applied: false, appDomains: ["first.example.test", "second.example.test"], dnsRequired: true };
  const html = renderToStaticMarkup(createElement(HostingPlanReview, { result, onApply() {}, onEdit() {} }));
  assert.match(html, /No changes have been made/);
  for (const address of [result.consoleUrl, ...result.appDomains]) assert.ok(html.includes(address));
  assert.match(html, /DNS.*TCP 80.*443/);
  assert.match(html, /Existing app domains may/);
  assert.match(html, /turns off public sign-up/);
  assert.match(html, /type="button"[^>]*>Apply hosting changes<\/button>/);
  assert.doesNotMatch(html, /href="https:\/\/console\.example\.test/);
});

test("public forms only expose settings relevant to their selected hosting mode", () => {
  const render = (initial: Parameters<typeof HostingEditor>[0]["initial"]) =>
    renderToStaticMarkup(createElement(HostingEditor, { initial }));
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
  assert.doesNotMatch(applying, /Plan hosting|Apply hosting changes/);
  assert.match(render("pending"), /Pending verification.*Host-side check details/);
  assert.match(render("failed"), /Hosting change failed.*Host-side check details/);
});

test("pending HTTPS shows an external check only after local settings are applied", () => {
  const render = (applied: boolean) => renderToStaticMarkup(createElement(HostingEditor, {
    initial: { ...direct, applied, transition: { state: "pending" } },
  }));
  assert.match(render(true), /From a different network, verify DNS.*HTTPS certificate.*expected Console/);
  assert.match(render(false), /Check status again after the host is ready/);
  assert.doesNotMatch(render(false), /From a different network/);
});
