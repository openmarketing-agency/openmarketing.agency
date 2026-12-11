# Learn and adapt

The team lead owns the campaign's goals and plan and keeps them true to what the campaign finds out. There is no
review schedule: every card OMA queues for the orchestrator (a teammate's finished work, a blocked card, changed
tools, new results) ends by asking for this step, so the campaign learns whenever something happens.

## 1. Read what you already know

Run `hermes --run-module hermes_cli.oma_campaigns plan-tools <campaign_id>` in `terminal`. It returns the goals,
the plan, the flow, `learnings` (the campaign's `learnings.md`), its `learnings_path`, the latest
`recent_changes`, `tools_digest` and `plans_revision`. Read results with
`hermes --run-module hermes_cli.oma_campaigns analytics-read <campaign_id>` when the card is about them.

## 2. Write down what this run taught you

Add a finding to `learnings.md` at `learnings_path` with `patch` (or `write_file` when it doesn't exist yet) only
when the run showed something about the campaign that should shape later work:

```markdown
- 2026-12-11 · Comparison pages convert best: 3 of 4 trial sign-ups from organic search came from /vs pages
  (GA4, Nov 10 – Dec 9). Confidence: medium.
```

- One line per finding: date, the claim, the evidence (metric and period, or the card or artifact), confidence.
- Learn from outcomes, not activity: what moved a goal's measure, what a venue or audience rejected or rewarded,
  what turned out impossible, what a person told the team.
- Keep the file short enough to read every run (about 60 lines). When a newer finding confirms, refines or
  contradicts an older one, rewrite that line instead of adding another. Remove findings the plan already
  absorbed and nothing still depends on.
- Nothing new learned? Leave the file as it is.

## 3. Decide whether the goals or plan should change

Change them when a finding is strong or keeps repeating, not on one noisy data point:

- **Plan:** move effort to what works (topics, formats, channels, cadence), drop a step that keeps failing or
  turned out impossible, add a step a finding calls for, or add a time-boxed test:
  `Test: <what>, until <date>; success = <measure and threshold>`. When a test's date passes, keep, change or
  drop it from its result.
- **Goals:** retarget a goal that is met, out of reach, or measuring the wrong thing, and add one the evidence
  shows matters. Keep each goal measurable and say how it is measured.
- Give a step time to work: judge it only after a period comparable to the one it is compared with, and don't
  undo your own recent change without new evidence.
- Stay inside what the campaign has: its connected tools, its roster, its approval mode. A change that needs a
  new tool, account or teammate goes to the person on a Blocked card instead.

## 4. Save the change

Write the full revised lists (not a diff) and the rewritten flow to a file, then run in `terminal`:

```bash
hermes --run-module hermes_cli.oma_campaigns plan-save <campaign_id> \
  --reviewed <tools_digest> --revision <plans_revision> \
  --reason "Moved two articles a month to comparison pages: they bring 3 of 4 trial sign-ups (GA4, last 30 days)." \
  < revised.json
```

`revised.json` holds `{"goals": [...], "plans": [...], "flow": {...}}`; leave out `goals` or `plans` when they
don't change. Changed goals or plans need `--reason` with the finding and its evidence: the Console shows it to
the person, with a way to restore what it replaced. Rewrite the flow in the same save ([plan flow](plan-flow.md));
changes without a flow clear the old one. If `plan-save` says the plan or tools changed, run `plan-tools` again.

## 5. Bring the board in line

Close or supersede open cards the change made pointless, and queue only work the new goals and plan make due
and that open cards don't already cover. Say in the card's completion what you learned and what you changed, or
that nothing needed to change.
