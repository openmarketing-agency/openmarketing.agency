/** Checks the team lead's chat blocks on their own: Connect and Start, the ground rules, and the first draft. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ChatBlockActions } from "../components/chat-blocks";
import type { FirstApproval, FirstSessionState, SessionCampaign } from "../lib/first-session";
import type { CampaignPublication } from "../lib/server/agent-publications";

// Times show in the reader's zone. The tests read them in UTC, wherever they run, before anything formats a time.
process.env.TZ = "UTC";
const require = createRequire(import.meta.url);
// The reader's clock: null as on the server, unless a test sets the minute it reads the page at.
let clock: number | null = null;
const useNowPath = require.resolve("../components/use-now.ts");
const useNowStub = new Module(useNowPath);
useNowStub.exports = { useNow: () => clock };
useNowStub.loaded = true;
require.cache[useNowPath] = useNowStub;

const React = require("react") as typeof import("react");
const blocks = require("../components/chat-blocks.tsx") as typeof import("../components/chat-blocks");
const { CampaignsWaiting, ChatBlockContext, ConnectAccounts, DraftPreview, GroundRules, SettingChoice, Tip } = blocks;
const { createElement } = React;

/**
 * Runs `draw` with some of React's hooks replaced, then puts them back. The server renders each block once, with its
 * action's first state and no effects; this lets a test render the state after an action, and run the effects it names.
 */
function withHooks<T>(hooks: Record<string, unknown>, draw: () => T): T {
  const react = React as unknown as Record<string, unknown>;
  const kept = Object.fromEntries(Object.keys(hooks).map((name) => [name, react[name]]));
  Object.assign(react, hooks);
  try {
    return draw();
  } finally {
    Object.assign(react, kept);
  }
}

/** The action's state as it is after the action ran, with `send` standing in for the action. */
const afterAction = (state: object, send: (form: FormData) => void = () => {}) => ({
  useActionState: () => [state, send, false],
});

/** Effects that list `refresh`, run as the block draws: the ones that read the workspace again. */
const effectsWith = (refresh: () => void) => ({
  useEffect: (effect: () => void, deps?: unknown[]) => {
    if (deps?.includes(refresh)) effect();
  },
});

type Drawn = { type: unknown; props: Record<string, unknown> };
type Create = (type: unknown, props: Record<string, unknown>, key?: unknown) => unknown;
const runtime = require("react/jsx-runtime") as Record<"jsx" | "jsxs", Create>;

/** Every element the blocks create while `draw` runs, with its props, as the browser would get them. */
function watching(draw: () => string) {
  const drawn: Drawn[] = [];
  const { jsx, jsxs } = runtime;
  const watch = (create: Create): Create => (type, props, key) => {
    drawn.push({ type, props });
    return create(type, props, key);
  };
  runtime.jsx = watch(jsx);
  runtime.jsxs = watch(jsxs);
  try {
    return { html: draw(), drawn };
  } finally {
    runtime.jsx = jsx;
    runtime.jsxs = jsxs;
  }
}

const campaign = (fields: Partial<SessionCampaign> & Pick<SessionCampaign, "id" | "name">): SessionCampaign => ({
  state: "ready", revision: "rev-1", mode: "approve", replies: "approve", tools: [], ...fields,
});
const pulse = campaign({ id: "presentation-pulse", name: "Presentation Pulse", tools: [
  { id: "resend", name: "Resend", connected: false }, { id: "google-analytics", name: "Google Analytics", connected: false },
] });
const listening = campaign({ id: "buying-intent", name: "Buying-Intent Listening", tools: [{ id: "reddit", name: "Reddit", connected: false }] });
const connectedListening = { ...listening, tools: [{ id: "reddit", name: "Reddit", connected: true }] };
const tutorials = campaign({ id: "youtube-tutorials", name: "YouTube tutorials", state: "setting-up", tools: [
  { id: "youtube", name: "YouTube", connected: false },
] });

const draftId = "4f1c9e2a7b3d4c5e8f9a0b1c2d3e4f5a";
const draft: CampaignPublication = {
  id: draftId, revision: 2, status: "pending_approval", platform: "reddit", kind: "reply", awaitingPublisher: false,
  createdAt: "2035-01-01T07:30:00+00:00", account: { id: "acct-1", displayName: "Presenton", handle: "presenton_dev", avatar: "" },
  accountChoice: null, accountOptions: [], content: { text: "Depends how much AI you want in the loop.", media: [] },
  target: {
    providerId: "1", url: "https://www.reddit.com/r/selfhosted/comments/abc/x/", text: "Self-hosted alternative to Gamma?",
    author: "kdelta", authorName: "", handle: "", avatar: "", title: "", community: "r/selfhosted", postedAt: null, stats: {}, parent: null,
  },
  approval: null, result: null, answers: null, rationale: "", checks: [], author: "", scheduledAt: null, scheduleVersion: 0,
  scheduleEditable: false, scheduledHold: false, canPostNow: false,
};

function session(fields: Partial<FirstSessionState> = {}): FirstSessionState {
  return {
    brand: "Presenton", confirmed: true, phase: "launching", finished: false, started: false,
    setup: { steps: [], running: false, problem: "" },
    campaigns: [pulse, listening, tutorials], draft: null, waiting: 0, approved: null,
    rules: { saved: false }, apps: { telegram: false, slack: false, whatsapp: false, discord: false }, tips: [], today: [],
    ...fields,
  };
}

const noAction = async () => ({});
const actions: ChatBlockActions = { saveRules: noAction, closeTip: async () => {}, changeRun: noAction, updatePublication: noAction };

/** One block as Home draws it: inside the app router, with the workspace and the actions in context. */
function render(block: ReactElement, state: FirstSessionState, refresh = () => {}, blockActions = actions) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(ChatBlockContext.Provider, { value: { session: state, actions: blockActions, refresh } }, block)));
}

const connect = (item: SessionCampaign, refresh?: () => void) =>
  render(createElement(ConnectAccounts, { campaignId: item.id }), session({ campaigns: [item] }), refresh);

/** A time as the reader's browser shows it, in the format the blocks use. */
const time = (iso: string) => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(iso));

function shows(html: string, text: string) {
  assert.ok(html.includes(text), `expected "${text}" in:\n${html}`);
}

test("Connect is the step to take while an account is missing, and Start comes after it", () => {
  const one = connect(listening);
  assert.match(one, /<a data-tone="navy"[^>]*href="\/campaigns\/buying-intent\?view=tools">Connect<\/a>/);
  shows(one, `<span class="cb-hint">Connect Reddit, then start it here.</span>`);
  assert.doesNotMatch(one, /<button|Start this campaign/, "no Start, and no grey button, before it can run");
  // Two missing: the first is the step to take now, the next waits its turn.
  const two = connect(pulse);
  assert.deepEqual([...two.matchAll(/<a data-tone="(\w+)"[^>]*href="([^"]+)">Connect<\/a>/g)].map(([, tone, href]) => [tone, href]), [
    ["navy", "/campaigns/presentation-pulse?view=tools"], ["white", "/campaigns/presentation-pulse?view=tools"],
  ]);
  shows(two, "Connect Resend and Google Analytics, then start it here.");
});

test("Start shows only when the campaign can run", () => {
  const ready = connect(connectedListening);
  assert.match(ready, /<button data-tone="navy"[^>]*type="submit"[^>]*>Start this campaign<\/button>/);
  assert.doesNotMatch(ready, /disabled/);
  shows(ready, "Nothing goes out without your OK.");
  assert.doesNotMatch(ready, />Connect</, "a connected account has nothing to connect");

  // Being set up: Start would install the campaign before its setup finishes, and so would the pages a link opens.
  const settingUp = connect({ ...connectedListening, state: "setting-up" });
  assert.doesNotMatch(settingUp, /Start this campaign|<button|<a /);
  shows(settingUp, "You can start it when its setup finishes.");
  const settingUpMissing = connect({ ...listening, state: "setting-up" });
  assert.doesNotMatch(settingUpMissing, /Start this campaign|<a /);
  shows(settingUpMissing, "You can connect these accounts and start it once setup finishes.");

  const pausing = connect({ ...connectedListening, state: "stopping" });
  assert.doesNotMatch(pausing, /Start this campaign/);
  shows(pausing, "It’s pausing. You can start it again once it has stopped.");
  const unread = connect({ ...connectedListening, revision: null });
  assert.doesNotMatch(unread, /Start this campaign/);
  shows(unread, "Couldn’t read its settings. Reload the page to try again.");

  const running = connect({ ...connectedListening, state: "running" });
  assert.doesNotMatch(running, /Start this campaign/);
  assert.match(running, /<p class="ds-done-line" role="status" tabindex="-1">.*Running\. The agents are at work/);
});

test("a refused Start reads the workspace again, so the next Start names the campaign as it is now", () => {
  let reads = 0;
  const refresh = () => { reads += 1; };
  const html = withHooks({ ...afterAction({ error: "This campaign changed. Try again." }), ...effectsWith(refresh) },
    () => connect(connectedListening, refresh));
  assert.equal(reads, 1);
  assert.match(html, />Start this campaign<\/button>/);
  shows(html, `<p class="ds-problem" role="alert">This campaign changed. Try again.</p>`);
  // Started: the done line says so, and the workspace is read again too.
  const started = withHooks({ ...afterAction({ state: "resumed" }), ...effectsWith(refresh) }, () => connect(connectedListening, refresh));
  assert.equal(reads, 2);
  assert.match(started, /tabindex="-1">.*Running\. The agents are at work/);
});

test("campaigns that can wait link to their Setup tab, and not while they are being set up", () => {
  const running = { ...connectedListening, state: "running" as const };
  const html = render(createElement(CampaignsWaiting, { campaignIds: [pulse.id, tutorials.id, running.id] }),
    session({ campaigns: [pulse, tutorials, running] }));
  assert.match(html, /Presentation Pulse<\/b><small>Needs Resend and Google Analytics before it can start<\/small><\/span><a [^>]*href="\/campaigns\/presentation-pulse\?view=tools">Connect<\/a>/);
  assert.match(html, /YouTube tutorials<\/b><small>Being set up\. It needs YouTube before it can start<\/small><\/span><\/li>/);
  assert.match(html, /Buying-Intent Listening<\/b><small>Running<\/small><\/span><a [^>]*href="\/campaigns\/buying-intent">Open<\/a>/);
  assert.doesNotMatch(html, /\/connect"/);
});

test("the approval choice is controlled: a save that fails keeps the person's choice, with the error and Save", () => {
  const sent: FormData[] = [];
  const { html, drawn } = withHooks(afterAction({ error: "Couldn’t save the rules. Try again." }, (form) => sent.push(form)),
    () => watching(() => render(createElement(GroundRules, null, createElement(SettingChoice, { setting: "approvals" })), session())));
  const radios = drawn.filter(({ type, props }) => type === "input" && props.name === "approvals").map(({ props }) => props);
  assert.deepEqual(radios.map(({ value, checked }) => [value, checked]), [["all", true], ["big", false], ["none", false]]);
  for (const radio of radios) {
    assert.equal(typeof radio.onChange, "function");
    assert.equal(radio.defaultChecked, undefined, "a default would come back when the form resets");
  }
  // React resets a form after its action runs, which would put the choice back. This form sends the save itself.
  const form = drawn.find(({ type, props }) => type === "form" && props["aria-label"] === "Ground rules")?.props;
  assert.ok(form);
  assert.equal(form.action, undefined);
  assert.doesNotMatch(html, /<form[^>]*action=/);
  shows(html, `<p class="ds-problem" role="alert">Couldn’t save the rules. Try again.</p>`);
  assert.match(html, /<button data-tone="navy"[^>]*type="submit"[^>]*>.*Save these rules<\/button>/);
  assert.doesNotMatch(html, /<fieldset[^>]*disabled/, "the choice stays open to change");

  // Save: no page load, and the action gets the form's fields.
  const element = { form: "ground rules" };
  const RealFormData = globalThis.FormData;
  const made: unknown[] = [];
  globalThis.FormData = class {
    constructor(from: unknown) { made.push(from); }
  } as unknown as typeof FormData;
  let prevented = false;
  try {
    (form.onSubmit as (event: unknown) => void)({ preventDefault: () => { prevented = true; }, currentTarget: element });
  } finally {
    globalThis.FormData = RealFormData;
  }
  assert.ok(prevented);
  assert.deepEqual(made, [element]);
  assert.equal(sent.length, 1);
});

test("saved rules fold to a line that takes focus, with Change", () => {
  const html = render(createElement(GroundRules, null, createElement(SettingChoice, { setting: "approvals" })),
    session({ rules: { saved: true } }));
  assert.match(html, /<p class="ds-done-line" role="status" tabindex="-1">.*Saved\. Everything waits for your OK\.<\/span><button type="button" class="cb-link">Change<\/button><\/p>/);
  assert.match(html, /<fieldset disabled="">/);
});

const approval = (fields: Partial<FirstApproval>): FirstApproval => ({
  id: draftId, campaignId: "buying-intent", title: "Reply in r/selfhosted", platform: "reddit", at: null, status: "approved",
  sentAt: null, by: "person", ...fields,
});
const approved = (fields: Partial<FirstApproval>) =>
  render(createElement(DraftPreview, { campaignId: "buying-intent", publicationId: draftId }),
    session({ campaigns: [connectedListening], approved: approval(fields) }));

test("an approved first draft says when it went out, or when it goes out", () => {
  clock = Date.parse("2035-01-01T12:00:00Z");
  try {
    const sent = approved({ status: "published", sentAt: "2035-01-01T09:40:00Z" });
    shows(sent, `Approved. It went out at ${time("2035-01-01T09:40:00Z")}.`);
    assert.match(sent, /<p class="ds-done-line" role="status" tabindex="-1">/);
    assert.doesNotMatch(sent, /<button|Ask for changes|Edit</, "nothing is left to approve");
    shows(approved({ status: "published", sentAt: "2034-12-31T21:15:00Z" }), `Approved. It went out yesterday at ${time("2034-12-31T21:15:00Z")}.`);
    shows(approved({ at: "2035-01-01T15:00:00Z" }), `Approved. It goes out at ${time("2035-01-01T15:00:00Z")}.`);
    shows(approved({ at: "2035-01-02T09:00:00Z" }), `Approved. It goes out tomorrow at ${time("2035-01-02T09:00:00Z")}.`);
    shows(approved({ status: "publishing" }), "Approved. It’s going out now.");
    // "In a few minutes" is only for a draft approved with no time of its own.
    shows(approved({}), "Approved. It goes out in a few minutes.");
    assert.doesNotMatch(approved({ at: "2035-01-01T15:00:00Z" }), /few minutes/);

    // The ground rules let it out: no one approved it, so it says it went out on its own, and why.
    const auto = approved({ by: "auto", status: "published", sentAt: "2035-01-01T09:40:00Z" });
    shows(auto, `It went out on its own at ${time("2035-01-01T09:40:00Z")}, because your ground rules allow it.`);
    assert.doesNotMatch(auto, /Approved|<button|Ask for changes/);
    shows(approved({ by: "auto", at: "2035-01-01T15:00:00Z" }),
      `It goes out on its own at ${time("2035-01-01T15:00:00Z")}, because your ground rules allow it.`);
  } finally {
    clock = null;
  }
  // The server has no reader's clock: it leaves the time out, and the browser fills it in.
  shows(approved({ status: "published", sentAt: "2035-01-01T09:40:00Z" }), "Approved. It went out.");
  shows(approved({ by: "auto", status: "published", sentAt: "2035-01-01T09:40:00Z" }), "It went out on its own, because your ground rules allow it.");
});

test("approving folds the draft to its done line and closes the tip on approving", async () => {
  const closed: string[] = [];
  let reads = 0;
  const refresh = () => { reads += 1; };
  const state = session({ campaigns: [connectedListening], draft: { campaignId: "buying-intent", item: draft } });
  const html = withHooks({ ...afterAction({ message: "Approved." }), ...effectsWith(refresh) }, () =>
    render(createElement(DraftPreview, { campaignId: "buying-intent", publicationId: draftId }), state, refresh,
      { ...actions, closeTip: async (tip) => { closed.push(tip); } }));
  shows(html, "Approved. It goes out in a few minutes.");
  assert.match(html, /tabindex="-1"/);
  assert.doesNotMatch(html, /<button/);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(closed, ["approving"]);
  assert.equal(reads, 1);
});

test("a draft whose time passed says so, with Approve and post now, and Pick a new time", () => {
  const late = { ...draft, scheduledAt: "2035-01-01T10:00:00+00:00", scheduleVersion: 1 };
  const card = (item: CampaignPublication) =>
    render(createElement(DraftPreview, { campaignId: "buying-intent", publicationId: draftId }),
      session({ campaigns: [connectedListening], draft: { campaignId: "buying-intent", item } }));
  clock = Date.parse("2035-01-01T12:00:00Z");
  try {
    const html = card(late);
    shows(html, `<p class="ds-warn">It was due today at ${time("2035-01-01T10:00:00Z")}. Post it now, or pick a new time.</p>`);
    assert.match(html, /<button data-tone="navy"[^>]*type="submit"[^>]*>.*Approve and post now<\/button>/);
    assert.match(html, new RegExp(`<a data-tone="white"[^>]*href="/approvals/buying-intent/${draftId}">Pick a new time</a>`));
    assert.doesNotMatch(html, /goes out/);

    const onTime = card({ ...late, scheduledAt: "2035-01-01T15:00:00+00:00" });
    shows(onTime, `<span class="cb-when">goes out at ${time("2035-01-01T15:00:00Z")}</span>`);
    assert.doesNotMatch(onTime, /ds-warn|Pick a new time|Approve and post now/);
    assert.match(onTime, />Approve<\/button>/);
  } finally {
    clock = null;
  }
  // The draft keeps one frame: its preview sits in the card, which the stylesheet flattens.
  assert.match(card(draft), /<article class="cb-card ds-card cb-draft"[^>]*>.*<div class="cb-preview"><article class="np np-/);
});

test("the tip on approving is true for a draft whose time passed, and leaves a done line once closed", () => {
  const html = render(createElement(Tip, { tip: "approving" }), session());
  shows(html, "sends it at its planned time, or soon if it has none or that time has passed.");
  assert.equal(render(createElement(Tip, { tip: "approving" }), session({ tips: ["approving"] })), "");
});

/** A selector list split at its own commas, not at the commas inside `:is(...)`. */
function selectors(list: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  [...list].forEach((char, at) => {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(list.slice(start, at).trim());
      start = at + 1;
    }
  });
  return [...parts, list.slice(start).trim()];
}

test("the blocks' styles use the design system's colours, keep to their own card, and stop moving when asked", () => {
  const css = readFileSync(new URL("../components/chat-blocks.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, "colours come from tokens");
  assert.doesNotMatch(css, /\.cb-choice/);
  // The ground rules' reset is for the form's own fieldset; each rule keeps its padding and divider.
  assert.doesNotMatch(css, /\.cb-rules fieldset/);
  assert.match(css, /\.cb-rules > fieldset \{[^}]*padding: 0/);
  assert.match(css, /\.cb-rule \{[^}]*padding: 16px 18px[^}]*border-top: 1px solid/);
  // Platform styles change only inside the draft card.
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
  for (const { selector } of rules.filter(({ selector }) => /\.np\b/.test(selector))) {
    assert.ok(selectors(selector).every((part) => part.startsWith(".cb-draft ") || !/\.np\b/.test(part)), selector);
  }
  // Each thing that moves stops under reduced motion.
  const still = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  for (const { selector, body } of rules) {
    if (still.includes(selector + " {") || !/(transition|animation):(?!\s*none)/.test(body)) continue;
    assert.fail(`${selector} moves, and nothing stops it under reduced motion`);
  }
  assert.match(still, /\.cb-place \{ transition: none; \}/);
});
