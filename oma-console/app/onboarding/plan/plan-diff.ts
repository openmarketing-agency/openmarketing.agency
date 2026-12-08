/**
 * What a revision of the plan changed, read by comparing the campaigns before a request with the campaigns after it.
 * The plan chat's replies and the cards' "in chat" tags come only from this comparison, never from the agent's word.
 */

import type { CampaignPreview } from "@/lib/onboarding-findings";

export type PlanChange = { kind: "added" | "removed" | "updated"; name: string };

const key = (campaign: CampaignPreview) => campaign.name.trim().toLowerCase();
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, index) => item === b[index]);
const teamOf = (campaign: CampaignPreview) => campaign.team.map(({ role, lead }) => `${lead ? "*" : ""}${role}`);

/** A campaign is the same one when it keeps its id or, if the agent re-created it, its name. */
function counterpart(campaign: CampaignPreview, list: CampaignPreview[]) {
  return list.find(({ id }) => id === campaign.id) ?? list.find((other) => key(other) === key(campaign));
}

export function planDiff(before: CampaignPreview[], after: CampaignPreview[]): PlanChange[] {
  const changes: PlanChange[] = [];
  for (const campaign of after) {
    const earlier = counterpart(campaign, before);
    if (!earlier) changes.push({ kind: "added", name: campaign.name });
    else if (earlier.name !== campaign.name || earlier.description !== campaign.description
      || !sameList(earlier.tools, campaign.tools) || !sameList(teamOf(earlier), teamOf(campaign))) {
      changes.push({ kind: "updated", name: campaign.name });
    }
  }
  for (const campaign of before) if (!counterpart(campaign, after)) changes.push({ kind: "removed", name: campaign.name });
  return changes;
}

const joined = (names: string[]) => names.length < 2 ? names.join("")
  : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The team lead's reply once a revision lands, saying only what the comparison found. */
export function revisionReply(changes: PlanChange[]) {
  const named = (kind: PlanChange["kind"]) => changes.filter((change) => change.kind === kind).map(({ name }) => name);
  const [added, removed, updated] = [named("added"), named("removed"), named("updated")];
  const parts = [
    added.length ? `Added ${joined(added)} to the plan.` : "",
    removed.length ? `Took ${joined(removed)} out of the plan. Tick ${removed.length === 1 ? "it" : "them"} again anytime to bring ${removed.length === 1 ? "it" : "them"} back.` : "",
    updated.length ? `Updated ${joined(updated)}.` : "",
  ].filter(Boolean);
  return parts.length ? `Done. ${parts.join(" ")}` : "Done. No campaign was added, removed or changed.";
}
