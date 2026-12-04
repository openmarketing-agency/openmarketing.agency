/** Estimates the time left in the research stage from typical step durations, so the wait counts down. */

import type { ResearchStep, StepId } from "./onboarding-progress";

const minute = 60_000;

/** Typical durations seen in onboarding runs. Market, search and social posts run side by side after the brand step. */
export const typicalMs: Record<Exclude<StepId, "campaigns">, number> = {
  brand: 4 * minute, market: 4 * minute, search: 6 * minute, posts: 3.5 * minute, playbook: 5 * minute,
};

/** A step running past its typical time is assumed to need about another minute. */
const overrunMs = minute;

function remaining(step: ResearchStep | undefined, typical: number, now: number) {
  if (!step || step.state === "done") return step ? 0 : typical;
  if (step.state !== "running" || step.startedAt === null) return typical;
  return Math.max(overrunMs, typical - (now - step.startedAt));
}

/** Milliseconds left until the plan is ready, or null when a step needs attention and no estimate is honest. */
export function researchRemaining(steps: ResearchStep[], now: number): number | null {
  if (steps.some(({ state }) => state === "blocked")) return null;
  const byId = new Map(steps.map((step) => [step.id, step]));
  return remaining(byId.get("brand"), typicalMs.brand, now)
    + Math.max(
      remaining(byId.get("market"), typicalMs.market, now),
      // Plans drafted before the search step have none to wait for.
      byId.has("search") ? remaining(byId.get("search"), typicalMs.search, now) : 0,
      remaining(byId.get("posts"), typicalMs.posts, now),
    )
    + remaining(byId.get("playbook"), typicalMs.playbook, now);
}

/** "About 6 min left", "About a minute left", or "Almost done". */
export function remainingLabel(ms: number | null) {
  if (ms === null) return "";
  const minutes = Math.round(ms / minute);
  if (ms < 45_000) return "Almost done";
  return minutes <= 1 ? "About a minute left" : `About ${minutes} min left`;
}
