# Plan flow

The `flow` says what the campaign does. The Console draws it at the top of the campaign's Plan tab as the
campaign's main loop: a few cards on a rail, each with an icon, a short title, one line on what that step does, who
does it and how often, with what it hands to the next card on the rail between them, ending at the goal. A person
should understand what the campaign really does in a few seconds, without reading `plans`. Opening a card shows the
`plans` items it stands for. Write it from the campaign's own `goals` and `plans` whenever you write or revise them.
The `plans` text stays the source agents work from; the flow adds nothing the plans don't say.

It is an overview, not the plan in detail: no phases, no card per plan item, no scope notes or rules.

## Format

```yaml
flow:
  steps:                                   # the main loop, in the order the work happens: usually 4 to 6 cards
    - title: Drafts                        # ≤28: the thing made or done in two or three words, or the tool's name
      text: Writes each post for its channel, ready for approval.   # ≤72: what this step does, one plain line
      agent: content-lead                  # the role part of the agent id, or `you`
      tool: openscreen                     # a campaign integration id (or up to four: [linkedin, youtube, x]), or…
      glyph: draft                         # …a step icon when no tool does the work
      when: Per post                       # optional, ≤16: how often or when (First, Per post, Weekly, On approval)
      handoff: Drafts                      # optional, ≤16: what the next card receives
      from: [3, 4]                         # plan items (1-based) this card stands for
  loop: Next week                          # optional, ≤16: what brings the work back to the first card
  goal: Followers grow from posts people answer and share.   # one short sentence, ≤120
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

1. Ask what the campaign does, start to finish, as one loop a person could retell: what is set up first, what
   is made, where it goes out, who answers, how it is reviewed. That loop is the flow; usually four to six cards.
2. One card per stage of that loop, not per plan item. Fold small steps into the stage they belong to; scope
   notes, limits and rules stay in `plans`.
3. `text` says what the step does for the campaign, in plain words: "Approved posts go out on LinkedIn, YouTube,
   Instagram and X.", not "Run the publisher workflow".
4. Name the tool when the step happens in one of the campaign's `integrations` (several for a step that goes out
   on several channels); otherwise pick the closest glyph.
5. `when` says how often: First for set-up, Per post, Weekly, On approval. `handoff` names what the next card gets.
   Add `loop` when the last card feeds the first again.
6. Every agent in the roster should do at least one card; the person appears only where they really act.
7. Point `from` at the plan items each card stands for, so opening the card shows the details.
8. Plain words, no ids, no tool slugs in titles or text, no Markdown.

A social campaign, for example: Brand kit (the voice, formats and visuals every post follows; Content lead; First)
→ Drafts (writes each post for its channel, ready for approval; Per post) → OpenScreen (records product clips and
cuts them for each format; Producer) → Channels (approved posts go out on LinkedIn, YouTube, Instagram and X;
Publisher; On approval) → Discord (answers questions and brings the recurring ones to the team; Community manager)
→ Review (followers, reach and replies shape next week's posts; Team lead; Weekly), looping back "Next week".

## Saving it

- New campaigns: include `flow` in the staging definition; `validate campaign` and `create` check it.
- Installed campaigns: `plan-tools`, then `plan-save` with `{"plans": [...], "flow": {...}}` (plus `"goals"` and
  `--reason` when you revise them; see [Learn and adapt](learn-and-adapt.md)), or `{"flow": {...}}` to add or fix
  only the flow. New goals or plans saved without a `flow` clear the old one, and so does a person editing the
  goals or plans in the Console; write a new flow in the same turn.
- OMA asks for it by itself: whenever an installed campaign has plans but no flow in this format (on a resume,
  after any member's completed task, or once new goals or plans drop the old flow), it queues one "Write the plan
  flow for the Plan tab" card for the orchestrator. Close that card if `plan-tools` already shows a flow for the
  current plan.
