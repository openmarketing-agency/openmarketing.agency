import assert from "node:assert/strict";
import test from "node:test";

import { asked, landed, steered, unsteered, type PlanChatState } from "../app/onboarding/plan/plan-chat";
import { planDiff, revisionReply } from "../app/onboarding/plan/plan-diff";
import type { CampaignPreview } from "../lib/onboarding-findings";

const campaign = (id: string, name: string, patch: Partial<CampaignPreview> = {}): CampaignPreview => ({
  id, name, description: `${name} work`, team: [{ role: "Team lead", lead: true }, { role: "Writer", lead: false }], tools: ["Gmail"], ...patch,
});

const seo = campaign("seo", "Content & Commercial Pages");
const pr = campaign("pr", "Authority & Digital PR");
const social = campaign("social", "Social & Community");

test("a revision is read as what it added, took out and changed", () => {
  const newsletter = campaign("news", "Newsletter");
  const after = [seo, { ...social, description: "Lead with LinkedIn, then YouTube." }, newsletter];
  assert.deepEqual(planDiff([seo, pr, social], after), [
    { kind: "updated", name: "Social & Community" },
    { kind: "added", name: "Newsletter" },
    { kind: "removed", name: "Authority & Digital PR" },
  ]);
  // A campaign the agent re-created under a new id is the same campaign when its name is.
  assert.deepEqual(planDiff([seo], [{ ...seo, id: "seo-2" }]), []);
  assert.deepEqual(planDiff([seo], [{ ...seo, team: [{ role: "Writer", lead: false }] }]), [{ kind: "updated", name: seo.name }]);
});

test("the team lead's reply says only what the comparison found", () => {
  assert.equal(revisionReply([{ kind: "added", name: "Newsletter" }]), "Done. Added Newsletter to the plan.");
  assert.equal(revisionReply([{ kind: "removed", name: "A" }, { kind: "removed", name: "B" }]),
    "Done. Took A and B out of the plan. Tick them again anytime to bring them back.");
  assert.equal(revisionReply([]), "Done. No campaign was added, removed or changed.");
});

test("the chat keeps what a revision took out, so it can be ticked back", () => {
  const start: PlanChatState = { messages: [], removed: [], marks: {}, pending: null };
  const sent = asked(start, "Skip digital PR for now", [seo, pr]);
  assert.deepEqual(sent.messages, [{ id: 1, from: "you", text: "Skip digital PR for now" }]);
  assert.deepEqual(sent.pending, { before: [seo, pr], sent: false });

  const out = landed(sent, [seo]);
  assert.equal(out.pending, null);
  assert.deepEqual(out.removed, [pr]);
  assert.deepEqual(out.order, [seo.name, pr.name], "a campaign taken out keeps its place");
  assert.equal(out.messages[1].from, "lead");
  assert.deepEqual(out.messages[1].changes, [{ kind: "removed", name: pr.name }]);

  const back = landed(asked(out, "Bring back the Authority & Digital PR campaign.", [seo]), [seo, pr]);
  assert.deepEqual(back.removed, []);
  assert.deepEqual(back.marks, { [pr.name]: "added" });
  assert.equal(landed(start, [seo]), start);
});

test("guidance sent while a revision runs joins the conversation and leaves the request pending", () => {
  const start: PlanChatState = { messages: [], removed: [], marks: {}, pending: null };
  const sent = { ...asked(start, "Skip digital PR for now", [seo, pr]), pending: { before: [seo, pr], sent: true } };
  const guided = steered(sent, "Keep the newsletter too");
  assert.deepEqual(guided.messages[1], { id: 2, from: "you", text: "Keep the newsletter too", steer: true });
  assert.deepEqual(guided.pending, sent.pending);

  const out = landed(guided, [seo]);
  assert.equal(out.pending, null);
  assert.deepEqual(out.messages.map(({ from }) => from), ["you", "you", "lead"]);
  assert.deepEqual(out.messages[2].changes, [{ kind: "removed", name: pr.name }]);
});

test("guidance stays before the reply when the revision lands while it is on its way, and a refused one is taken back", () => {
  const start: PlanChatState = { messages: [], removed: [], marks: {}, pending: null };
  const sent = { ...asked(start, "Skip digital PR for now", [seo, pr]), pending: { before: [seo, pr], sent: true } };
  // Shown as it is sent; the revision then lands before the steer request returns.
  const out = landed(steered(sent, "Keep the newsletter too"), [seo]);
  assert.deepEqual(out.messages.map(({ from, steer }) => [from, steer ?? false]), [["you", false], ["you", true], ["lead", false]]);

  const refused = unsteered(steered(sent, "Drop TikTok"), "Drop TikTok");
  assert.deepEqual(refused.messages, sent.messages);
  assert.equal(unsteered(sent, "Skip digital PR for now"), sent, "only guidance is ever taken back");
});
