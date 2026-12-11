/**
 * The plan flow: an overview of a campaign plan, told as a one-way path of small cards (icon, title, agent), phase
 * by phase, ending at the goal. The team lead writes it next to the plan's long text; the details stay there.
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

// A card is read at a glance, so it has a short title and nothing else to read; the plan's own text has the
// details. A plan has as many phases and cards as it needs.
const line = (max: number) => z.string().trim().min(1).max(max);
const slug = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Use a lowercase id, such as technical-auditor");

export const planFlowStep = z.object({
  /** Two or three words, such as "Fix list" or the tool's name. */
  title: line(28),
  /** The agent's role as the campaign names it (orchestrator, technical-auditor), or "you" for a person's step. */
  agent: slug,
  /** The campaign tool that does the work; its logo is the card's tile. */
  tool: slug.optional(),
  /** The step icon when no tool does the work. */
  glyph: z.enum(glyphs).optional(),
  /** The plan items (1-based) this card stands for, shown when the card is opened. */
  from: z.array(z.number().int().min(1).max(32)).max(12).optional(),
}).strict().refine((step) => step.tool || step.glyph, { message: "Give the step a tool or a glyph", path: ["glyph"] });

export const planFlowPhase = z.object({
  /** The phase's name, such as "Baseline". */
  name: line(24),
  /** When it happens, such as "Weeks 0–2". */
  when: line(24).optional(),
  steps: z.array(planFlowStep).min(1),
}).strict();

export const planFlowSchema = z.object({
  phases: z.array(planFlowPhase).min(1),
  /** What the plan is for, in one short sentence. */
  goal: line(120),
}).strict();

export type PlanFlow = z.infer<typeof planFlowSchema>;
export type PlanFlowPhase = z.infer<typeof planFlowPhase>;
export type PlanFlowStep = z.infer<typeof planFlowStep>;
