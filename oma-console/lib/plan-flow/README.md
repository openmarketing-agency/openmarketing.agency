# Plan flow

An overview of a campaign plan, told as a one-way path: phases of small cards (an icon, a short title and who does
it), ending at the goal. The team lead writes it next to the plan's long text; the details stay in the plan.

- `spec.ts`: the format (zod): phases of steps, each a `title`, an `agent`, a `tool` or `glyph`, and the plan items
  it stands for (`from`); then a one-sentence `goal`. Any number of phases and steps.
- `parse.ts`: `parsePlanFlow(input)` reads JSON or YAML text, an object, or a campaign config with a `flow` key.
- `layout.ts`: `layoutPlanFlow(flow, width)` places cards, phase lanes and one rail (SVG path). Four columns from
  `WIDE_WIDTH` pixels, one column below it.
- `timeline.ts`: `planFlowTimeline(layout)` times the single run: when the bead reaches each card and each phase
  lights up. A long plan runs faster, never longer than `LONGEST_RUN`.

`example.yaml` is a complete flow. Steps name their agent by the campaign's role (`technical-auditor`), or `you`
for a person's step; their tile is a campaign tool's logo (`tool`) or a step icon (`glyph`, grouped in stages in
`glyphStages`).

This folder imports nothing from the console, so it can move into its own package. The console draws it with
`components/plan-flow.tsx`.
