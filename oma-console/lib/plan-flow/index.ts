/**
 * Plan flow: reads a campaign plan's overview (JSON or YAML), lays it out and times its one-way run.
 * `spec` is the format, `parse` reads it, `layout` places cards and the rail, `timeline` times the animation.
 */

export { glyphStage, glyphStages, PERSON, planFlowSchema, type Glyph, type GlyphStage, type PlanFlow, type PlanFlowPhase, type PlanFlowStep } from "./spec";
export { parsePlanFlow, readSavedPlanFlow, type PlanFlowResult } from "./parse";
export { layoutPlanFlow, WIDE_WIDTH, type FlowGoalNode, type FlowLane, type FlowNode, type FlowStepNode, type PlanFlowLayout } from "./layout";
export { LONGEST_RUN, PACE, planFlowTimeline, type Pace, type PlanFlowTimeline } from "./timeline";
