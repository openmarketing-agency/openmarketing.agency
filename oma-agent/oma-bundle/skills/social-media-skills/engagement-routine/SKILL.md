---
name: engagement-routine
description: >-
  Use to design a sustainable engagement routine — the operating system that turns the engagement
  craft into a daily/weekly habit. Run when the user asks how to keep up with comments/DMs, how much
  time to spend engaging, when to engage, how to build an engagement habit/system/cadence, or how to
  engage without burning out. Reads brand-profile/social-strategy. Covers time-boxed daily/weekly
  engagement windows built around the golden hour after posting, triage order, mapping engagement
  to a goal, and anti-burnout boundaries. The flywheel: batch and schedule content
  (scheduling-and-queue, batch-content-plan) to
  free the time, then spend it engaging. In OMA the routine runs automatically: scheduled checks
  read new comments, mentions and messages through the connected accounts, and the agent drafts
  replies via reply-and-comment-writer that OMA's publisher sends; post performance is
  analytics-and-reporting. Never fakes engagement. Pairs with reply-and-comment-writer
  (the craft), the growth skills, community-management, and crisis-and-moderation.
metadata:
  version: 1.0.0
license: MIT
---

# Engagement Routine

The **operating system** for engagement. `reply-and-comment-writer` is the *craft* (what to say);
this is the *cadence* (when, how much, in what order, sustainably). The growth skills all call for "an
engagement routine" — this is it.

The data is blunt: **replying is the highest-return activity on every platform**, the **first ~15–20
minutes** after posting matter most, and **comments/DMs outweigh likes.** But it only works as a
**habit** — and the habit only survives if it's **sustainable** (≈46% of social pros have considered
quitting over stress). So this skill optimizes for **return *and* longevity.**

## Step 0 — Read the context
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.


Load the brand profile / the social strategy: who the ICP is, which platforms actually matter, and
how much time the user realistically has. Right-size everything to that.

## Step 1 — Set the cadence (windows, not all-day)

Design **time-boxed engagement windows** instead of all-day grazing — e.g. **~20 min morning + ~20 min
afternoon**, plus a **golden-hour pass** right after each post publishes. Order within each window:
**comments → DMs → urgent/negative → proactive comments** on ICP/peers/leaders. See
`references/the-daily-and-weekly-routine.md`.

## Step 2 — Free the time (the flywheel)

"No time to engage" is solved by **batching + scheduling content** (→ `batch-content-plan`,
`scheduling-and-queue`) to reclaim the hours, then spending them engaging. The flywheel: **schedule →
freed time → genuine engagement → reach/relationships → more reach.** Time posts for windows you can be
present. See `references/the-scheduling-engagement-flywheel.md`.

## Step 3 — Triage & aim at a goal

When time is short, do the **highest-return things first** (golden-hour comments → DMs → negative →
proactive), focus on **the right people (ICP/peers), not vanity volume**, and map the routine to a
**goal** with 2–3 meaningful signals you can read **natively** (no the campaign's analytics). See
`references/triage-priorities-and-goals.md`.

## Step 4 — Make it sustainable

Build in **boundaries**: notification discipline, **set + communicate response windows**, protect
off-hours, and prefer a **small repeatable routine you keep** over a heroic one you abandon.
**Consistency at a holdable pace** beats sprints. See `references/sustainability-and-boundaries.md`.

## How it runs in OMA

- **Scheduled checks are the inbox.** The orchestrator runs a recurring activity check that reads new
  comments, replies, mentions and messages through each connected account and queues only actionable
  ones; the golden hour after each post gets a closer check. Post performance is
  `analytics-and-reporting`, not this skill, and it never invents a best time.
- **Replies go out through OMA.** The agent drafts each reply (→ `reply-and-comment-writer`) and saves
  it as an OMA `reply` publication; the publisher sends it from the same account. Only actions the
  platform's API can't do (`channels/<platform>.md`) go to a person as one to-do.
- **Genuine only.** No bots posing as people, mass or copy-paste comments, pods, or bought engagement —
  detected, penalized, self-defeating. Every reply answers a real comment or message.

## Quality bar — self-check

- Did I design a **concrete, time-boxed** daily + weekly cadence, centered on the **golden hour**?
- Did I use the **flywheel** (schedule to free the time) and right-size to the user's **time/platforms**?
- Did I give a **triage order**, aim at a **goal with native signals** (no fabricated analytics), and
  focus on **the right people**?
- Did I make it **sustainable** (boundaries, response windows, not always-on)?
- Did I set the **checks and reply flow through OMA** and keep it **genuine** (no fake or mass engagement)?

## Edge cases & pushback

- **"Mass-comment for me"** → refuse bulk or copy-paste comments; individual replies through OMA.
- **"OMA: pull my comments + tell me the best time"** → comments come from the connected accounts on the scheduled checks; post analytics are not a timing model; native inbox +
  agent drafts.
- **"No time to engage"** → batch + schedule to free time (the flywheel); don't engage less.
- **"Reply to everyone everywhere"** → triage + the right people; done beats perfect.
- **"I'm burning out checking all day"** → windows + notification discipline + response boundaries.
- **"How do I know it's working?"** → goal + native signals (comment depth, DM convos); no vanity, no
  fabricated numbers.

## Related

- `reply-and-comment-writer` — the craft this schedules (drafts the replies/comments/DMs).
- `scheduling-and-queue`, `batch-content-plan` — the flywheel's first half (free the time).
- `instagram-growth`, `tiktok-growth`, `linkedin-growth` — call for this routine; strategic commenting.
- `community-management` — deeper community; `crisis-and-moderation` — real crises; `social-strategy` — the goals.

## References

- `references/the-daily-and-weekly-routine.md` — the concrete cadence: windows, the golden hour, order of operations, weekly rhythm, scaling.
- `references/the-scheduling-engagement-flywheel.md` — freeing time by scheduling, the flywheel, and the honest OMA boundary.
- `references/triage-priorities-and-goals.md` — what to do first, the right people, and goal/signals without analytics.
- `references/sustainability-and-boundaries.md` — anti-burnout boundaries, consistency at a holdable pace, genuine-only.
