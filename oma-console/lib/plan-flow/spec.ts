/**
 * The plan flow: what a campaign does, told as its main loop in a few cards. Each card says in one line what that
 * step does, who does it and how often, and what it hands to the next card; the goal says what it is all for.
 * The team lead writes it next to the plan's long text, which keeps the details.
 * Self-contained on purpose (zod only, no console imports), so it can move into its own package.
 */

import { z } from "zod";

/** Step icons for steps no tool does, grouped by the stage whose colour their tile takes. */
export const glyphStages = {
  research: ["baseline", "keywords", "listening", "mentions", "competitors", "audience", "trends", "news", "ai-answers", "crawl"],
  plan: ["plan", "brief", "query-map", "goal", "prospects", "brand-kit", "priorities", "go-no-go", "schedule"],
  create: [
    "draft", "article", "script", "graphic", "video", "screen-recording", "demo", "clip", "podcast", "voiceover", "post",
    "landing-page", "case-study", "translation", "launch-kit", "slides",
  ],
  review: ["review", "approve", "polish", "fact-check", "gate", "notes", "blocked"],
  publish: ["publish", "email", "scheduled", "release", "version", "deploy", "submit-url", "live-link", "share"],
  engage: ["reply", "community", "outreach", "link-request", "partners", "events", "live", "reviews", "support", "giveaway"],
  measure: ["results", "growth", "funnel", "signups", "stars", "clicks", "experiment", "speed", "report", "revenue", "re-check"],
  fix: ["fix", "bug", "refresh", "redirect", "alert", "security", "patch", "archive"],
} as const;

export type GlyphStage = keyof typeof glyphStages;
export type Glyph = (typeof glyphStages)[GlyphStage][number];

const glyphs = Object.values(glyphStages).flat() as [Glyph, ...Glyph[]];

/** The stage a step icon belongs to. */
export function glyphStage(glyph: Glyph): GlyphStage {
  return (Object.keys(glyphStages) as GlyphStage[]).find((stage) => (glyphStages[stage] as readonly string[]).includes(glyph))!;
}

/** The reserved agent name for a step a person does, such as merging a pull request. */
export const PERSON = "you";

// Each card is read at a glance: a short title and one line on what it does. The plan's own text has the details.
const line = (max: number) => z.string().trim().min(1).max(max);
const slug = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Use a lowercase id, such as technical-auditor");

export const planFlowStep = z.object({
  /** The thing made or done, in two or three words, or the tool's name: "Brand kit", "Drafts", "Discord". */
  title: line(28),
  /** What this step does, in one plain line: "Writes each post for its channel, ready for approval." */
  text: line(72),
  /** The agent's role as the campaign names it (orchestrator, content-lead), or "you" for a person's step. */
  agent: slug,
  /** The campaign tool that does the work, or up to four when the step goes out on several; their logos are the tile. */
  tool: z.union([slug, z.array(slug).min(1).max(4)]).optional(),
  /** The step icon when no tool does the work. */
  glyph: z.enum(glyphs).optional(),
  /** How often or when: "First", "Per post", "Weekly", "On approval". */
  when: line(16).optional(),
  /** What the next card receives: "Drafts", "Media", "Pull request". */
  handoff: line(16).optional(),
  /** The plan items (1-based) this card stands for, shown when the card is opened. */
  from: z.array(z.number().int().min(1).max(32)).max(12).optional(),
}).strict().refine((step) => step.tool || step.glyph, { message: "Give the step a tool or a glyph", path: ["glyph"] });

export const planFlowSchema = z.object({
  /** The campaign's main loop, in the order the work happens: usually four to six cards. */
  steps: z.array(planFlowStep).min(1),
  /** What brings the work back to the first card, when it repeats: "Next week". */
  loop: line(16).optional(),
  /** What the campaign is for, in one short sentence. */
  goal: line(120),
}).strict();

export type PlanFlow = z.infer<typeof planFlowSchema>;
export type PlanFlowStep = z.infer<typeof planFlowStep>;

/** The tools a step names, as a list. */
export function stepTools(step: Pick<PlanFlowStep, "tool">): string[] {
  return step.tool === undefined ? [] : Array.isArray(step.tool) ? step.tool : [step.tool];
}
