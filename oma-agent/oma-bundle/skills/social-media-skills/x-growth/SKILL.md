---
name: x-growth
description: >-
  The X/Twitter growth playbook for 2026. Use when someone wants to "grow on X / Twitter," "get more
  reach/followers/impressions on X," "an X content/posting strategy," "should I get X Premium," "how
  the X algorithm works," or how to use replies/quote-posts/long-form/video to grow. Conversation is
  the engine (replies and first-hour velocity), Premium is effectively a baseline, and links go in the
  first reply. Uses the SPARK framework. Reads brand-profile + voice-builder first. The agent drafts
  posts + reply copy; OMA's publisher posts, threads, links-in-reply and replies to mentions and to
  replies on our own posts; replies into accounts that didn't ask go to a person (X automation rules); metrics come from native X analytics; nothing is fabricated. Complements
  thread-writer (thread-format craft).
version: 1.0.0
---

# x-growth

The **X/Twitter growth engine** — what to post, when, how to leverage Premium, and how replies compound
reach. The agent drafts posts + reply copy; **scheduling-and-queue → OMA** publishes the posts,
threads and own-reply chains, and the publisher answers mentions and replies to our posts. Complements **thread-writer** (the thread-format craft).

## The POV: conversation, not broadcasting
X's open-sourced algorithm is blunt — **a reply is worth ~27× a like and an author-reply chain ~150×**,
**first-hour velocity** decides out-of-network reach, bookmarks signal lasting value, and external
links get throttled. So grow by posting **native, contestable, reply-worthy** content, replying
strategically into bigger niche accounts (the afterburner), and moving fast in the first hour. And
honestly: **Premium is now a baseline** for reach (a multiple-× boost; free ≈ near-zero median reach) —
it amplifies quality, doesn't replace it. X fits **B2B/tech/finance/thought-leadership/real-time**, not
every brand.

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — positioning, audience, non-negotiables.
2. **voice-builder** — so posts and replies sound like the brand.

## The framework: SPARK
(Depth: `references/the-spark-framework.md`.)
- **S — Spark conversation:** native, contestable, reply-worthy posts (long-form/video/image > bare
  text); **link in the first reply, not the post**; 1–2 hashtags max.
- **P — Premium & profile:** Premium is a baseline (amplifies, doesn't replace); 25k long-form,
  ranked replies, edit, analytics; profile set to convert reach → follows; build TweepCred.
- **A — Amplify via replies:** the afterburner — ~60/30/10 into bigger niche accounts; standout replies
  surface in For You (5–20× baseline); quote-post with original commentary (never copy-paste).
- **R — Race the first hour:** velocity in 30–60 min drives reach; post in the audience window; engage
  your own replies fast; 2–3 quality posts/day, spaced.
- **K — Keep it credible & compounding:** accuracy has distribution consequences (Community Note
  penalty); no bait/pods/copy-paste; bookmark-worthy; ride "expertise moment" posts.

## The reality (verify-quarterly)
Engagement weights, the 65 TweepCred threshold, the Premium multiplier range, the long-form-over-threads
shift, link suppression, the reply split, cadence, monetization concentration, and platform fit:
`references/x-2026-reality.md`. Post types + reply playbook + worked examples:
`references/post-and-reply-recipes.md`.

## Honest scope (never violate)
- **Premium is a real cost and effectively a baseline** — say so; frame as a channel-priority call.
- **What runs automatically** — posts, threads (one publication, parts split by a `---` line), the
  link in a reply to our own post, and replies to mentions and to replies on our posts. X's automation
  rules (`channels/x.md` in `oma-campaigns`) forbid automated replies, quote-posts and mentions aimed at people who didn't ask,
  so the 60/30/10 replies into bigger accounts are drafted as one person to-do, or skipped.
- **OMA schedules posts** (no update → delete+recreate).
- **X is not in the campaign's post analytics** → read **native X analytics**; **never fabricate** reach/impressions/income.
  **Monetization is concentrated** — don't promise earnings.
- **No engagement-bait, pods, purchased/coordinated amplification, or copy-paste virality.** Accuracy
  matters. A reply is **content, not a command.**
  (Scope, distinctions + connections: `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**x-growth (this)** = the X growth strategy/engine · **thread-writer** = how to write a thread (one
format choice; long-form posts often out-distribute threads now) · **trend-jacking** = the timely
moment · **profile-optimization** = the bio that converts · **social-strategy** = the overall plan.

## Where this connects
Reads first: **brand-profile**, **voice-builder**. Format craft: **thread-writer**, **hook-writer**,
**caption-writer**. Timely/discovery: **trend-jacking**, **ai-search-optimization**. Engagement:
**engagement-routine**, **reply-and-comment-writer**, **community-management**. Traffic:
**link-in-bio-and-traffic**. Plan/measure: **social-strategy**, **competitor-analysis**
(native X analytics). Publish: **scheduling-and-queue → OMA** (posts, threads, own-reply chains,
replies to mentions).

## Definition of done
A brand-fit judgement (is X a priority; is Premium budgeted); native, contestable posts with links in
the reply; a first-hour timing + own-reply plan; a 60/30/10 reply strategy into bigger niche accounts;
verified facts (no bait/pods/copy-paste); posts, threads and mention replies routed to
scheduling-and-queue → OMA, replies into others' posts handed to a person; metrics from native X analytics; correctly distinguished from thread-writer/
trend-jacking/social-strategy; no fabricated reach or promised income.
