# Plan flow

What a campaign does, told as its main loop: a few cards (an icon, a short title, one line on what the step does,
who does it and how often) on one rail, with what each hands to the next between them, ending at the goal. The team
lead writes it next to the plan's long text; the details stay in the plan.

- `spec.ts`: the format (zod): `steps`, each a `title`, a one-line `text`, an `agent`, a `tool` (or up to four) or
  `glyph`, and optionally `when`, `handoff` and the plan items it stands for (`from`); then an optional `loop` label
  and a one-sentence `goal`. Usually four to six steps; any number is accepted.
- `parse.ts`: `parsePlanFlow(input)` reads JSON or YAML text, an object, or a campaign config with a `flow` key.
  `readSavedPlanFlow` also draws a flow saved in an earlier format with phases, condensed to one card per phase.
- `layout.ts`: `layoutPlanFlow(flow, width)` snakes the cards through rows of up to three from `WIDE_WIDTH`
  pixels (one column below it), places the hand-offs on the rail and closes the loop when the last card sits under
  the first.
- `timeline.ts`: `planFlowTimeline(layout)` times the single run: when the bead reaches each card and each hand-off
  appears. A long flow runs faster, never longer than `LONGEST_RUN`.

`example.yaml` is a complete flow. Steps name their agent by the campaign's role (`technical-auditor`), or `you`
for a person's step; their tile is a campaign tool's logo (`tool`) or a step icon (`glyph`, grouped in stages in
`glyphStages`).

This folder imports nothing from the console, so it can move into its own package. The console draws it with
`components/plan-flow.tsx`.
