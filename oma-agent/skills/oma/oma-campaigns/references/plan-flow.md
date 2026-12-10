# Plan flow

The `flow` is the plan's short form. The Console draws it on the campaign's Plan tab: one card per step on a rail,
phase by phase, ending at the goal, so a person understands the plan in seconds without reading `plans`.
Write it from the campaign's own `goals` and `plans` whenever you write or revise them. The `plans` text stays the
source agents work from; the flow adds nothing the plans don't say.

## Format

```yaml
flow:
  scope: Technical SEO for www.example.com. You merge and deploy every change.   # optional, ≤180
  phases:                                  # as many phases as the plan has
    - name: Baseline                       # ≤24
      when: Weeks 0–2                      # optional, ≤24
      steps:                               # as many as the phase needs, in the order the work happens
        - title: Search Console            # ≤28: the tool's name, or two or three words
          text: Confirms the property and reads what Google indexes.   # ≤90, one line
          agent: orchestrator              # the role part of the agent id, or `you`
          tool: google-search-console      # a campaign integration id, or…
          glyph: priorities                # …a step icon when no tool does the work
          handoff: Index data              # optional, ≤22: what the next step receives
          repeat: Every week               # optional, ≤20
          milestone: First deliverable     # optional, ≤28
          chips: [Markup, Sitemap]         # optional, up to 4 × ≤20
          from: [4]                        # plan items (1-based) this card summarises
  goal:
    text: Searchers reach fast, indexed pages that lead to the free check.   # ≤160
    measures: [Pages indexed, Mobile speed]   # optional, up to 3 × ≤32
  notes: [Hands thin pages to the Search Content campaign.]   # optional, up to 3 × ≤100
```

`agent` is the role after `<campaign_id>__` (`technical-auditor` for `technical-seo__technical-auditor`;
`orchestrator` for the team lead). Use `you` for a step only a person does, such as merging a pull request or
posting from their own account; the Console marks it so the person sees where they act.

Glyphs, by stage (the tile takes the stage's colour):

| Stage | Glyphs |
| --- | --- |
| research | baseline, keywords, listening, mentions, competitors, audience, trends, news, ai-answers, crawl |
| plan | plan, brief, query-map, goal, prospects, brand-kit, priorities, go-no-go, schedule |
| create | draft, article, script, graphic, video, screen-recording, demo, clip, podcast, voiceover, post, landing-page, case-study, translation, launch-kit, slides |
| review | review, approve, polish, fact-check, gate, notes, blocked |
| publish | publish, email, scheduled, release, version, deploy, submit-url, live-link, share |
| engage | reply, community, outreach, link-request, partners, events, live, reviews, support, giveaway |
| measure | results, growth, funnel, signups, stars, clicks, experiment, speed, report, revenue, re-check |
| fix | fix, bug, refresh, redirect, alert, security, patch, archive |

## Writing it

1. Group the plan into phases by when the work happens (first weeks, then the steady cadence). Scope notes,
   limits and rules are not steps: put the one thing a person must know in `scope`, the rest stays in `plans`.
2. One card per thing that is made or done, in order, as many as the plan needs. Keep a card to one thing: a step
   with several small parts (the fixes in one brief) can list them as `chips`.
3. Name the tool when a step happens in one of the campaign's `integrations`; otherwise pick the closest glyph.
4. Say what passes between steps in `handoff` (Brief, Draft, Pull request, Live URL). Put cadence in `repeat`.
5. Every agent in the roster should appear on at least one card; the person appears only where they really act.
6. The goal is one sentence from `goals`, with up to three measures.
7. Plain words, no ids, no tool slugs in text, no Markdown.

## Saving it

- New campaigns: include `flow` in the staging definition; `validate campaign` and `create` check it.
- Installed campaigns: `plan-tools`, then `plan-save` with `{"plans": [...], "flow": {...}}`, or `{"flow": {...}}`
  to add or fix only the flow. New `plans` saved without a `flow` clear the old one, and so does a person editing
  the goals or plans in the Console; write a new flow in the same turn.
- OMA asks for it by itself: whenever an installed campaign has plans but no flow (on a resume, after any member's
  completed task, or once new goals or plans drop the old flow), it queues one "Write the plan flow for the Plan
  tab" card for the orchestrator. Close that card if `plan-tools` already shows a flow for the current plan.
