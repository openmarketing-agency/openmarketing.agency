/**
 * Reads a campaign's plan steps as the Plan tab shows them. The team lead writes each step as
 * "Title (roles; timing): what happens", such as "Link gap (researcher; weeks 2-6): list the sites…".
 */

import { agentFaceRole, agentLabel } from "./campaign-agents";
import { agentRole } from "./onboarding-progress";

export type PlanStep = {
  /** The step's short name, when the team lead gave one. */
  title?: string;
  /** What happens, as written. */
  body: string;
  /** When it happens, such as "Weeks 2-6" or "Monthly". */
  times: string[];
  /** The agents who do it, in the order the step names them. */
  who: { id: string; label: string; face: string }[];
};

const step = /^\s*([^():]{2,120}?)\s*\(([^()]{1,160})\)\s*:\s*([^]*)$/;
const timing = /\b(week|month|day|daily|weekly|monthly|quarter|year|hour|ongoing|before|after|first|every|then|once|launch|start)/i;
// The time itself inside what's left, so a role the plan names differently from the roster isn't read as part of it.
const timePhrase = /\b(?:(?:weeks?|months?|days?|quarters?)\s+\d+(?:\s*(?:-|–|to)\s*\d+)?(?:\s+(?:and|or)\s+after|\s+onwards?)?|daily|weekly|monthly|quarterly|yearly|ongoing)\b/i;

function sentence(text: string) {
  const trimmed = text.trim();
  return trimmed ? trimmed[0].toUpperCase() + trimmed.slice(1) : trimmed;
}

/** One plan step, with the agents it names matched to the campaign's own agents. */
export function planStep(text: string, agentIds: string[], orchestrator?: string): PlanStep {
  const match = step.exec(text);
  if (!match) return { body: text.trim(), times: [], who: [] };
  const [, title, meta, body] = match;
  // The coordinator is named "orchestrator" in the plan and "Team lead" everywhere else.
  const roles = agentIds.map((id) => ({
    id, words: id === orchestrator ? ["orchestrator", "team lead", "lead"] : [agentRole(id).toLowerCase()],
  }));
  const who: PlanStep["who"] = [];
  const times: string[] = [];
  for (const part of meta.split(";")) {
    let rest = part;
    const found: { at: number; id: string }[] = [];
    for (const { id, words } of roles) {
      for (const word of words) {
        const at = rest.toLowerCase().search(new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`));
        if (at < 0) continue;
        found.push({ at, id });
        rest = rest.slice(0, at) + " ".repeat(word.length) + rest.slice(at + word.length);
        break;
      }
    }
    for (const { id } of found.sort((a, b) => a.at - b.at)) {
      if (!who.some((agent) => agent.id === id)) {
        who.push({ id, label: agentLabel(id, orchestrator), face: agentFaceRole(id, orchestrator) });
      }
    }
    // What's left once the agents are taken out, such as "weeks 2-6" or "monthly", says when.
    const left = rest.replace(/[,`]/g, " ").replace(/\s+/g, " ").trim().replace(/^(then|and)\b\s*/i, "");
    const when = timePhrase.exec(left)?.[0] ?? left;
    if (when && timing.test(when) && !times.includes(sentence(when))) times.push(sentence(when));
  }
  return { title: title.trim(), body: sentence(body), times, who };
}

const numbers = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

/**
 * The campaign's agents by the role names a plan flow uses: "technical-auditor" for `technical-seo__technical-auditor`,
 * and "orchestrator", "team-lead" or "lead" for the coordinator.
 */
export function flowAgents(agentIds: string[], orchestrator?: string) {
  const agents: Record<string, { label: string; face: string }> = {};
  for (const id of agentIds) {
    const agent = { label: agentLabel(id, orchestrator), face: agentFaceRole(id, orchestrator) };
    const role = id.includes("__") ? id.slice(id.indexOf("__") + 2) : id;
    for (const name of id === orchestrator ? [role, "orchestrator", "team-lead", "lead"] : [role]) agents[name] = agent;
  }
  return agents;
}

/** "Seven steps", or "18 steps" past twelve. */
export function stepCount(count: number) {
  return `${numbers[count] ?? count} step${count === 1 ? "" : "s"}`;
}

/** A sentence that opens with a short label, such as "Output: the decision…" or "Fallback: a patch…". */
const labelled = /(?:^|(?<=[.;!?])\s+)([A-Z][a-z]+(?: [a-z]+){0,2}):\s+/g;

/**
 * A step's text in its parts: what happens, then each labelled part the team lead wrote, such as the output and
 * the fallback, so they can be shown apart instead of in one long paragraph.
 */
export function stepParts(body: string): { label?: string; text: string }[] {
  const parts: { label?: string; text: string }[] = [];
  let label: string | undefined;
  let from = 0;
  for (const match of body.matchAll(labelled)) {
    const text = body.slice(from, match.index).trim();
    if (text) parts.push({ ...(label && { label }), text });
    label = match[1];
    from = match.index + match[0].length;
  }
  const rest = body.slice(from).trim();
  if (rest) parts.push({ ...(label && { label }), text: sentence(rest) });
  return parts.map((part) => ({ ...part, text: sentence(part.text) }));
}
