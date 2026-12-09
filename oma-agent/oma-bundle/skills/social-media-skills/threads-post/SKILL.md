---
name: threads-post
description: >-
  Write and publish single posts on Meta's Threads — the Threads format-execution skill. Use when
  someone wants a "Threads post," to "post to Threads," grow on Meta's Threads, or publish a Threads
  post via OMA. Writes a Threads-native conversation post (text <=500 + optional media) built
  to earn replies — Threads is conversation-first: replies outweigh likes and engagement velocity
  drives distribution. Uses the REPLY framework. Reads brand-profile + goals-and-kpis first.
  OMA publishes the Threads post from the connected account, a chain as one publication split by
  `---` lines, and the replies that drive reach (reply-and-comment-writer); metrics never
  fabricated; no engagement bait. Distinct from thread-writer (a user saying "write a thread" wants
  that multi-post X chain, not this), x-growth (sibling text platform, different culture) and
  caption-writer (text only).
version: 1.0.0
---

# threads-post

A **format-execution skill** — write a Threads-native conversation post (built to earn replies) **and**
carry the OMA Threads publish facts. The agent writes the **post + topic tag + media direction +
reply angles**; **OMA publishes/schedules the single post**; the **replying that drives reach is
human.**

## The POV: conversation-first — reply more than you post
Threads rewards what most platforms only claim to: **genuine conversation.** **Replies outweigh likes**,
**conversation depth** and **velocity** (first 30–90 min) drive distribution, and the **For You feed
surfaces new/smaller accounts** — an open (but tightening, post-ads) window. Mosseri's rule is blunt:
**"reply much more than you post."** So write a **conversation starter** (question / hot take / opinion),
keep a **consistent niche** with **one topic tag** (topic-neighbourhoods), put **links inline** (the old
penalty was reversed), and treat the post as the *smaller half* — the replies win the reach, and that part
is human.

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — niche + voice (Threads punishes press-release tone).
2. **goals-and-kpis** — the goal (replies / profile visits / follower growth, not vanity likes).

## The framework: REPLY
(Depth: `references/the-reply-framework.md`.)
- **R — Reason to reply:** a conversation starter (question/hot take/opinion), not a broadcast; no bait.
- **E — Engagement velocity first:** the first 30–90 min decide reach — post at a peak window, reply fast.
- **P — Personality + niche:** authentic/original (not promo); consistent niche + **one topic tag.**
- **L — Light media + link if it fits:** photos out-engage text-only (~+60%); **links inline** (no
  first-comment tax); stay ≤500 chars.
- **Y — You reply more than you post:** the post is the smaller half; **OMA publishes it, a human
  (→ community-management) does the replying.**

## The reality (verify-quarterly)
Platform stats (text-first, ~400M MAU, passed X in daily mobile, ~6.25% ER, ads global Jan 2026 →
tightening); conversation-first + Mosseri "reply more than you post"; ranking (replies>likes, depth,
velocity 30–90 min, For You surfaces new accounts); Mosseri specifics (links rewarded, bait crackdown,
credibility/originality, Account Status, Dear Algo); topic tags + niche-neighbourhoods; formats (500 chars,
photos +60%, video 5min, polls/voice/GIF native-only); avoid-list: `references/threads-2026-reality.md`.
Post types, anatomy, the OMA Threads publish block + worked examples:
`references/post-recipes-and-publish.md`.

## Honest scope (never violate)
- **OMA publishes the Threads post** (`content.text` ≤500 + optional media, links inline). A chain is
  one publication split by `---` lines, posted as replies to the opener. **Replies** to comments go out
  as OMA `reply` publications (`reply-and-comment-writer`). Threads has no messages API.
- **No update endpoint** → edit = delete + recreate (only while `NOT_STARTED`).
- **No engagement bait** (penalized + dishonest); **no press-release tone** (suppressed). **Never promise a
  reach multiple; never fabricate metrics** (native analytics only). (Scope, distinctions + connections:
  `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**threads-post (this)** = the Threads-native conversation post + the OMA Threads publish facts ·
**thread-writer** = the multi-post chain ("write a thread" means that; this is ONE post; chains use `---`) · **x-growth** = the sibling text platform, different culture (X real-time/credit-metered,
links-in-reply; Threads conversation/reply-driven, links-inline) · **caption-writer**/**hook-writer** =
the post line · **community-management** = the replies that win reach.

## Where this connects
Reads first: **brand-profile**, **goals-and-kpis**. Copy: **hook-writer**, **caption-writer**. Media
(external to OMA): **image-prompt**/**ideogram**/**nano-banana**, the **video** cluster. Publish:
**scheduling-and-queue → OMA** (single Threads post to a velocity window),
**platform-specs-and-validation** (validate + field rules), **content-calendar** (cadence). Engage/measure:
**community-management** (the reply work), **analytics-and-reporting** (replies/reach/profile-visits),
**experimentation-and-ab-testing** (A/B hooks/times). Replies + polls/voice stay native.

## Definition of done
A conversation-starting post (question/hot take/opinion) in the brand's voice, ≤500 chars, with one genuine
reply prompt (not bait), one niche topic tag, optional supporting media and an inline link if useful;
scheduled to a velocity window with a reply plan for the first 30–90 min; published by OMA from the
connected account, validated first, edits via delete+recreate; replies sent through OMA, nothing fabricated and no promised reach multiple; correctly
distinguished from x-growth and caption-writer.
