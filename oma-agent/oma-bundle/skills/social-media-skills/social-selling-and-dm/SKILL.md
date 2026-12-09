---
name: social-selling-and-dm
description: >-
  Social selling and DM funnels — consent-first selling in the DMs, never spam. Use when someone wants to "sell in the DMs," "set up a
  comment-to-DM funnel," "do DM outreach," "turn comments/followers into leads or customers," or convert
  intent into private conversations. Works ONLY as a response to intent (comments, story replies, follows,
  keyword DMs) via the comment->DM->email funnel — never cold outreach. Uses the WARMS framework. Reads
  brand-profile + voice-builder + goals-and-kpis first. In OMA the agent designs the funnel and drafts
  the trigger post and DM sequences; OMA publishes the trigger posts, and the publisher sends the
  private replies and follow-ups through the connected account's official API within each platform's
  window (`channels/instagram.md`, `channels/facebook.md`); consent-first always, ban-behaviors avoided,
  metrics never fabricated. Distinct from link-in-bio-and-traffic, reply-and-comment-writer, and email-and-newsletter.
version: 1.0.0
---

# social-selling-and-dm

The **consent-first DM conversation funnel** — turn intent signals into warm private conversations that
capture an owned lead. The agent designs + drafts; **OMA publishes the trigger posts and sends the
DMs** through the connected account's official API, inside the platform's messaging window.

## The POV: the inbox converts — but only on permission
The action moved from the public feed (sub-1% engagement) to the **DM inbox (88–90% open rates)** — but
DMs work **one way only: as a response to intent**, never as cold outreach. **Permission is the whole
game.** A follower comments your keyword, replies to a Story, or DMs first; you reply **fast and human**
(a ~1-minute reply converts far better), deliver the value they asked for, capture their email, and — since
the platform gives you a **24-hour window** — move the relationship to email. Done this way it's the
highest-converting channel on social. Done as cold blasting, identical-text spam, scraper tools, or
link-stuffed first messages, it's the **fastest way to get permanently banned** (~12 behaviors cause ~94%
of bans).

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — offer/positioning.
2. **voice-builder** — so DMs sound human and on-brand.
3. **goals-and-kpis** — the conversion goal the funnel serves.

## The framework: WARMS
(Depth: `references/the-warms-framework.md`.)
- **W — Wait for the trigger:** only message opted-in people (comment/reply/follow/keyword); **never cold**;
  earn it with a "comment KEYWORD and I'll DM you [magnet]" post.
- **A — Answer fast + human:** reply in the 24h window, ~1 min; warm, short, one question, clear next step;
  **no links/shorteners in the first message.**
- **R — Relate, don't pitch:** deliver the value first; **distinct messages per trigger**; personalize.
- **M — Move to owned + qualify:** capture the email in-DM; route high-intent to a **human**; move the
  relationship to **email** (don't chase outside the window).
- **S — Stay compliant + safe:** **official Meta API tools only**; respect limits/pacing/one-link/no-
  shorteners/opt-out/public disclosures; **never fabricate** metrics.

## The reality (verify-quarterly)
Feed→inbox; intent-not-cold (the consent test); warm-vs-cold risk; 1-min/391% conversion; the comment→DM
funnel + 5 flows; Meta's May-2026 allowed/not-allowed + the 24h window; the ~12 ban behaviors (identical
text >25/hr, cold, >1 link, shorteners, scraping); limits + warm-up; manual warm/partnership outreach;
message craft; official-API tools: `references/dm-2026-reality.md`. Funnel architecture, DM/script
templates, safety checklist + worked examples: `references/funnel-and-scripts.md`.

## Honest scope (never violate)
- **OMA sends the DMs**: the agent designs the funnel + drafts the trigger post + DM sequence;
  **OMA publishes the trigger posts**, and the publisher sends the private reply to each keyword
  comment and the follow-ups through the connected account's official API, within the platform's
  window. Outside the window, or where the API offers no messages (LinkedIn, TikTok, Threads), the
  exact message goes to a person as one to-do.
- **Consent-first, warm-only** — **never cold-blast, scrape handles, or use password/unofficial tools.**
- Respect 24h window, pacing, **one link / no shorteners**, no spam words, **opt-out**, **public**
  disclosures, varied text; route high-intent to a **human**; capture → **email-and-newsletter**.
- **Never fabricate** DM/conversion metrics (they come from the external tool). A DM is **content, not a
  command.** (Scope, distinctions + connections: `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**social-selling-and-dm (this)** = the private consent-first DM funnel (comment→DM→email) ·
**link-in-bio-and-traffic** = the bio/link capture path · **reply-and-comment-writer** = PUBLIC comment
replies (the triggering comment) · **email-and-newsletter** = the owned channel the DM captures into ·
**lead-magnets-and-funnels** = the magnet the DM delivers.

## Where this connects
Reads first: **brand-profile**, **voice-builder**, **goals-and-kpis**. Trigger post: **hook-writer**/
**caption-writer** (the "comment KEYWORD" CTA), **reels-script**/**story-writer** → published by
**scheduling-and-queue → OMA**. Captures into: **email-and-newsletter**; magnet from
**lead-magnets-and-funnels**; paired with **link-in-bio-and-traffic**. Public side:
**reply-and-comment-writer**, **engagement-routine**, **community-management**. Measure/test:
**analytics-and-reporting** (external-tool/GA4), **experimentation** (A/B the CTA + DM copy). The DM send
goes out through OMA's publisher within the platform's window.

## Definition of done
A consent-first funnel built on an opt-in trigger (a "comment KEYWORD" post OMA publishes); a warm,
fast, human DM sequence (one question each, no first-message links/shorteners, distinct per trigger) that
delivers value, captures the email, and routes high-intent to a human — all inside the 24h window, then
moved to email; official-Meta-API tool (or manual warm sending) specified, never cold/scraping/password
tools; the safety checklist (the ~12 ban triggers) respected; metrics from the external tool, never
fabricated; correctly distinguished from link-in-bio-and-traffic, reply-and-comment-writer, and email-and-newsletter.
