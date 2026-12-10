# Plan flow

A campaign plan told as a one-way path: phases of short step cards, joined by hand-offs, ending at the goal.
The team lead writes it next to the plan's long text, so a person understands the plan without reading it.

- `spec.ts`: the format (zod). Short limits are on purpose: a card is read at a glance.
- `parse.ts`: `parsePlanFlow(input)` reads JSON or YAML text, an object, or a campaign config with a `flow` key.
- `layout.ts`: `layoutPlanFlow(flow, width)` places cards, phase lanes, hand-off pills and one rail (SVG path).
  Three columns from `WIDE_WIDTH` pixels, one column below it.
- `timeline.ts`: `planFlowTimeline(layout)` times the single run: when the bead reaches each card, each pill
  appears and each phase lights up.

`example.yaml` is a complete flow. Steps name their agent by the campaign's role (`technical-auditor`), or
`you` for a person's step; their tile is a campaign tool's logo (`tool`) or a step icon (`glyph`, grouped in
stages in `glyphStages`). `from` lists the plan items a card summarises.

This folder imports nothing from the console, so it can move into its own package. The console draws it with
`components/plan-flow.tsx`.
