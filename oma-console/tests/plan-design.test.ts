/** Checks the campaign plan's OpenUI page: what the model is told, how its drafts are checked, and how the page draws. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Renderer } from "@openuidev/react-lang";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { PlanDesign } from "../components/plan-design";
import { planStep } from "../lib/campaign-plan";
import { fallbackPlanProgram, planCounts, planLayoutMessage } from "../lib/plan-layout";
import { PlanContent, planLibrary } from "../lib/plan-library";
import { DocumentLayoutValidationError } from "../lib/server/layout-error";
import { examplePlan, exampleProgram, planLayoutBands, planLayoutPrompt, validatePlanLayout } from "../lib/server/plan-layout";
import spec from "../lib/server/plan-library.spec.json";

const agents = ["press__orchestrator", "press__researcher", "press__writer", "press__publisher"];
const message = planLayoutMessage(examplePlan);

function rejection(source: string) {
  try {
    validatePlanLayout(source, message);
  } catch (error) {
    assert.ok(error instanceof DocumentLayoutValidationError);
    return `${error.retryHint}: ${error.message}`;
  }
  assert.fail("expected the draft to be rejected");
}

test("the model is told about exactly the components the page draws, in a short prompt with a checked example", () => {
  assert.deepEqual(spec, JSON.parse(JSON.stringify(planLibrary.toSpec())));
  assert.match(planLayoutPrompt, /PlanPhase\(name: string, when: string, steps: number\[\]\)/);
  assert.ok(planLayoutPrompt.includes(exampleProgram));
  assert.match(planLayoutPrompt, /every plan item number exactly once/);
  // Small enough to leave the model room, and far under the agent's limit.
  assert.ok(planLayoutPrompt.length < 9_000, `prompt is ${planLayoutPrompt.length} characters`);
  assert.equal(validatePlanLayout(exampleProgram, message), exampleProgram);
});

test("numbers every goal and plan item for the model, and reads the counts back", () => {
  assert.match(message, /^Campaign: Press coverage\n1 goal and 6 plan items\. Place each one exactly once, by its number\.\n\nGoal 1: Earn three/);
  assert.match(message, /\nPlan item 6: KPIs \(recorded weekly\): mentions/);
  assert.deepEqual(planCounts(message), { goals: 1, items: 6 });
});

test("repairs the slips models make: a fence, chatter, labelled arguments, curly and quoted numbers", () => {
  const slips = [
    "Here is the layout:", "```openui",
    "root = PlanPage([goals, all])",
    "goals = PlanGoals(heading: “What it’s for”, goals: [\"1\"])",
    "all = PlanPhase(\"The work\", \"\", [1, 2, 3, 4, 5, 6])",
    "```", "Let me know if you want changes.",
  ].join("\n");
  assert.equal(validatePlanLayout(slips, message), [
    "root = PlanPage([goals, all])", "goals = PlanGoals(\"What it’s for\", [1])", "all = PlanPhase(\"The work\", \"\", [1, 2, 3, 4, 5, 6])",
  ].join("\n"));
});

test("names exactly what a draft got wrong, so the one retry can fix it", () => {
  const goals = "goals = PlanGoals(\"Goal\", [1])";
  assert.equal(rejection(`root = PlanPage([goals, a])\n${goals}\na = PlanPhase("All", "", [1, 2, 2, 9])`),
    "evidence: Place each goal and plan item exactly once: there is no plan item 9 (there are 6); plan item 2 appears more than once; plan item 3, 4, 5, 6 are missing.");
  assert.equal(rejection("root = PlanPage([a])\na = PlanPhase(\"All\", \"\", [1, 2, 3, 4, 5, 6])"),
    "evidence: Place each goal and plan item exactly once: goal 1 is missing.");
  assert.equal(rejection(`root = PlanPage([goals, a, b])\n${goals}\na = PlanPhase("All", "", [1, 2, 3, 4, 5, 6])`),
    "structure: Define b or remove it from the lists that use it.");
  assert.match(rejection(`root = PlanPage([goals, a])\n${goals}\na = PlanStep(1)`), /^components: .*PlanStep is not available; refer to plan items by their numbers/);
  assert.match(rejection(`root = PlanPage([goals, a])\n${goals}\na = PlanPhase("A phase name far longer than three plain words", "", [1, 2, 3, 4, 5, 6])`),
    /^components: Shorten PlanPhase name "A phase name far longer than three plain words" to 32 characters or fewer\.$/);
  assert.match(rejection("The plan has three phases."), /^structure: Return only the program, starting with root = PlanPage/);
});

test("lays a plan out without a model from its own timings, and that layout always passes the check", () => {
  const plain = fallbackPlanProgram(examplePlan, agents, "press__orchestrator");
  assert.equal(plain, [
    "root = PlanPage([goals, phase1, phase2, phase3, notes])",
    "goals = PlanGoals(\"Goal\", [1])",
    "phase1 = PlanPhase(\"Weeks 0-2\", \"\", [2, 3])",
    "phase2 = PlanPhase(\"Weeks 2-6\", \"\", [4])",
    "phase3 = PlanPhase(\"Weekly\", \"\", [5, 6])",
    "notes = PlanNotes(\"Also in the plan\", [1], \"neutral\")",
  ].join("\n"));
  assert.equal(validatePlanLayout(plain, message), plain);
  const untimed = { name: "Plain", goals: [], plans: ["Write the article.", "Publish it."] };
  assert.equal(fallbackPlanProgram(untimed, [], undefined), "root = PlanPage([phase1])\nphase1 = PlanPhase(\"Steps\", \"\", [1, 2])");
});

test("describes a saved layout for a redesign by its sections and numbers, never its words", () => {
  assert.deepEqual(planLayoutBands(exampleProgram), [
    "PlanGoals[1]", "PlanNotes[1]", "PlanPhase[2,3]", "PlanPhase[4]", "PlanRow(PlanPhase[5] | PlanNotes[6])",
  ]);
});

test("draws each goal and plan item in its own words, with its agents, timing, output and fallback", () => {
  const content = { goals: examplePlan.goals, items: examplePlan.plans.map((plan) => planStep(plan, agents, "press__orchestrator")) };
  const html = renderToStaticMarkup(createElement(PlanContent, { value: content },
    createElement(Renderer, { response: exampleProgram, library: planLibrary, isStreaming: false })));
  assert.match(html, /<section class="pp-goals" data-tint="sky">.*?<h3 class="pp-eyebrow">.*?What it&#x27;s for<\/h3><p class="pp-aim">Earn three trade-press mentions/);
  assert.match(html, /<section class="pp-notes" data-tone="warning">.*?<h3>Scope and limits<\/h3><\/div><ul><li><b>Scope: <\/b>Trade press only/);
  // Phases are numbered in reading order and take the Harbor colours in turn; the phase says when and its steps don't repeat it.
  assert.match(html, /<section class="pp-phase" data-tint="sky"><header class="pp-phase-head"><span class="pp-num" aria-hidden="true">1<\/span><div class="pp-phase-title"><h3>Prepare<\/h3><span class="pp-phase-meta">.*?Weeks 0–2.*?2 steps<\/span>/);
  assert.match(html, /<div class="pp-card-head"><span class="pp-idx" aria-label="Plan item 2">2<\/span><h4>Media list<\/h4><\/div><p class="pp-lead">List twenty reporters/);
  assert.match(html, /<li data-label="output">.*?<b>Output<\/b> The list with each reporter&#x27;s recent story\.<\/span><\/li>/);
  assert.match(html, /<li data-label="fallback">.*?<b>Fallback<\/b> Draft them for the founder to send\.<\/span><\/li>/);
  assert.match(html, /title="Publisher".*?<\/span>Publisher<\/span>/);
  assert.match(html, /<div class="pp-row"><div><section class="pp-phase" data-tint="peach"><header class="pp-phase-head"><span class="pp-num" aria-hidden="true">3<\/span><div class="pp-phase-title"><h3>Every week<\/h3>/);
  // The phase header shows everyone who works in it.
  assert.match(html, /<span class="ds-crew"[^>]*role="img" aria-label="Researcher, Writer"/);
  // Every plan item is on the page once.
  assert.equal(html.match(/class="pp-card"/g)?.length, 4);

  // A one-step phase named after its step, or a note headed with its own title, says it once.
  const echoed = 'root = PlanPage([goals, a, b, c, d])\ngoals = PlanGoals("Goal", [1])\na = PlanNotes("Scope", [1], "warning")\nb = PlanPhase("Prepare", "", [2, 3])\nc = PlanPhase("Pitches", "Weeks 2-6", [4])\nd = PlanNotes("Also", [5, 6])';
  const once = renderToStaticMarkup(createElement(PlanContent, { value: content },
    createElement(Renderer, { response: echoed, library: planLibrary, isStreaming: false })));
  assert.match(once, /<h3>Scope<\/h3><\/div><ul><li>Trade press only/);
  // A step without a name of its own starts with its number.
  assert.match(once, /<h3>Pitches<\/h3>.*?<ol class="pp-cards" data-count="1"><li class="pp-card"><p class="pp-lead"><span class="pp-idx" aria-label="Plan item 4">4<\/span>Send each approved pitch/);
  assert.match(once, /<h3>Also<\/h3><\/div><ul><li><b>Follow-ups: <\/b>/);
});

test("shows the saved arrangement, else the plain layout while the agent arranges it", () => {
  const props = { campaignId: "press", goals: examplePlan.goals, plans: examplePlan.plans, agentIds: agents, orchestrator: "press__orchestrator" };
  const designed = renderToStaticMarkup(createElement(PlanDesign, {
    ...props, state: { contentHash: "a".repeat(64), generating: false, layout: { source: exampleProgram, generatedAt: 1 } },
  }));
  assert.match(designed, /<div class="pp" data-designed="">/);
  assert.match(designed, /<h3>Prepare<\/h3>/);
  assert.match(designed, /Rearrange<\/button>/);
  const waiting = renderToStaticMarkup(createElement(PlanDesign, { ...props, state: { contentHash: "b".repeat(64), generating: false } }));
  assert.match(waiting, /role="status">.*Arranging the plan…<\/span>/);
  assert.match(waiting, /<h3>Weeks 0-2<\/h3>/);
  assert.doesNotMatch(waiting, /data-designed/);
  // Where the console can't read saved layouts, the plain layout shows without asking the agent.
  const plain = renderToStaticMarkup(createElement(PlanDesign, props));
  assert.match(plain, /<h3>Weeks 0-2<\/h3>/);
  assert.doesNotMatch(plain, /pp-bar/);
});

test("asks the agent for the plan's layout, retries one bad draft, and keeps it apart from document layouts", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { createServer } = await import("node:http");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "oma-plan-layout-"));
  const env = { OMA_DATA_DIR: dir, OMA_WORKSPACE_SOCKET: join(dir, "ws") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const old = new DatabaseSync(join(dir, "oma.sqlite"));
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, onboarding_state TEXT); INSERT INTO users VALUES ('owner', NULL);
    CREATE TABLE document_layouts (user_id TEXT NOT NULL, content_hash TEXT NOT NULL, source TEXT, generated_at INTEGER, attempt TEXT, lease_until INTEGER, PRIMARY KEY (user_id, content_hash));
    PRAGMA user_version = 9;`);
  old.close();

  const requests: { prompt: string; message: string; previous?: string }[] = [];
  const drafts: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "Content-Type": "application/x-ndjson" });
    response.write(JSON.stringify({ type: "delta", text: drafts.shift() ?? "" }) + "\n");
    response.end(JSON.stringify({ type: "done" }) + "\n");
  });
  await new Promise<void>((resolve) => server.listen(env.OMA_WORKSPACE_SOCKET, resolve));
  const { getDb } = await import("../lib/db");
  const { generateDocumentLayout, readDocumentLayout } = await import("../lib/server/document-layout");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    getDb().close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const missing = exampleProgram.replace("[2, 3]", "[2]");
  drafts.push(missing, exampleProgram);
  const layout = await generateDocumentLayout("owner", message, undefined, true, undefined, "plan");
  assert.equal(layout.source, exampleProgram);
  assert.deepEqual(requests.map(({ message: sent }) => sent), [message, message]);
  assert.equal(requests[0].prompt, planLayoutPrompt, "no document brief or rules reach the plan's prompt");
  assert.equal(requests[1].previous, missing);
  assert.match(requests[1].prompt, /Correct the following validation issue in a new complete program: Place each goal and plan item exactly once: plan item 3 is missing\./);
  assert.equal(readDocumentLayout("owner", message, "plan").layout?.source, exampleProgram);
  // Read as a document, the same row isn't a valid page, so the two kinds never open each other's layouts.
  assert.equal(readDocumentLayout("owner", message).layout, undefined);

  // A redesign hears the saved arrangement as numbers only.
  const regrouped = exampleProgram.replace("[goals, scope, prepare, pitch, weekly]", "[goals, prepare, pitch, weekly, scope]");
  drafts.push(regrouped);
  assert.equal((await generateDocumentLayout("owner", message, undefined, false, undefined, "plan")).source, regrouped);
  assert.match(requests[2].prompt, /The reader chose Redesign\. The saved page's sections, top to bottom, were: PlanGoals\[1\]; PlanNotes\[1\]; PlanPhase\[2,3\]/);
  assert.doesNotMatch(requests[2].prompt.slice(requests[2].prompt.indexOf("The reader chose Redesign")), /What it's for|Scope and limits|Prepare/);
});
