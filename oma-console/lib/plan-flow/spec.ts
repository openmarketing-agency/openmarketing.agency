/**
 * The plan flow: a campaign plan told as a one-way path of short cards, phase by phase, ending at the goal.
 * The team lead writes it next to the plan's long text, so a person understands the plan without reading it.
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

// Short limits are the point: each card is read at a glance; the plan's own text has the details.
const line = (max: number) => z.string().trim().min(1).max(max);
const slug = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Use a lowercase id, such as technical-auditor");

export const planFlowStep = z.object({
  /** Two or three words, such as "Fix list" or the tool's name. */
  title: line(28),
  /** What happens, in one short line. */
  text: line(90),
  /** The agent's role as the campaign names it (orchestrator, technical-auditor), or "you" for a person's step. */
  agent: slug,
  /** The campaign tool that does the work; its logo is the card's tile. */
  tool: slug.optional(),
  /** The step icon when no tool does the work. */
  glyph: z.enum(glyphs).optional(),
  /** What this step hands to the next one, shown on the rail after the card. */
  handoff: line(22).optional(),
  /** How often it repeats, such as "Every week". */
  repeat: line(20).optional(),
  /** A milestone this step delivers, such as "First deliverable". */
  milestone: line(28).optional(),
  /** Up to four short parts of the step, such as the fixes it covers. */
  chips: z.array(line(20)).max(4).optional(),
  /** The plan items (1-based) this card summarises, shown when the card is opened. */
  from: z.array(z.number().int().min(1).max(32)).max(12).optional(),
}).strict().refine((step) => step.tool || step.glyph, { message: "Give the step a tool or a glyph", path: ["glyph"] });

export const planFlowPhase = z.object({
  /** The phase's name, such as "Baseline". */
  name: line(24),
  /** When it happens, such as "Weeks 0–2". */
  when: line(24).optional(),
  steps: z.array(planFlowStep).min(1).max(6),
}).strict();

export const planFlowSchema = z.object({
  /** One sentence on what the campaign covers and what stays with the person. */
  scope: line(180).optional(),
  phases: z.array(planFlowPhase).min(1).max(4),
  goal: z.object({
    text: line(160),
    /** Up to three things that show progress, such as "Pages indexed". */
    measures: z.array(line(32)).max(3).optional(),
  }).strict(),
  /** Up to three short side notes, such as hand-offs to another campaign. */
  notes: z.array(line(100)).max(3).optional(),
  /** A fingerprint of the plan text this flow was written from, to spot a flow the plan has outgrown. */
  source: z.string().trim().max(128).optional(),
}).strict().refine((flow) => flow.phases.reduce((sum, phase) => sum + phase.steps.length, 0) <= 12, {
  message: "Keep the flow to 12 steps or fewer", path: ["phases"],
});

export type PlanFlow = z.infer<typeof planFlowSchema>;
export type PlanFlowPhase = z.infer<typeof planFlowPhase>;
export type PlanFlowStep = z.infer<typeof planFlowStep>;
