---
name: linkedin-growth
description: >-
  The LinkedIn personal-profile growth playbook for 2026. Use when someone wants to "grow on
  LinkedIn," "get more LinkedIn followers/reach," "a LinkedIn strategy," "how the LinkedIn algorithm
  works," or how to use commenting/newsletters/video/connections to grow. Dwell time + early
  meaningful comments are the engine, personal profiles massively out-reach company pages, links go
  in the first comment, and strategic commenting on target accounts is the cheapest reach on the
  platform. Uses the LADDER framework. Reads brand-profile + voice-builder first. The agent drafts
  posts + comment copy and designs the system; OMA publishes posts, the link in the first comment
  and replies to comments on our posts; commenting on others, invites and DMs have no API, so they
  are one person to-do; metrics come from native LinkedIn analytics (SSI as a directional
  check); nothing is fabricated. Single-post craft → linkedin-post-writer; company page →
  linkedin-company-pages.
version: 1.0.0
---

# linkedin-growth

The **LinkedIn personal-profile growth engine** — the profile as a landing page, what to post and how
often, strategic commenting on target accounts, the golden hour, newsletters/video, and connections
vs followers. The agent drafts posts + comment copy and designs the system; **scheduling-and-queue →
OMA** publishes the posts and replies on our own posts; comments on others' posts and invites, which the
API doesn't offer, are a person to-do. Complements
**linkedin-post-writer** (the single-post craft) and **linkedin-company-pages** (the page).

## The POV: dwell + comments, on a personal profile
LinkedIn's algorithm rewards **dwell time** (people actually reading) and **early, meaningful
comments** — likes barely move distribution, and engagement bait is down-ranked. The feed is
structurally tilted to **people, not logos** (personal profiles get ~65% of feed allocation; pages
~1–5%), external **links in the body suppress reach** (put them in the first comment), and posts now
have a **long shelf life** via suggested feeds — a good post travels for days or weeks. The cheapest
growth lever isn't posting more: it's **thoughtful comments on bigger accounts in your niche**, which
put your name in front of their audience daily. And in a feed where ~half the long posts are
AI-written, **a specific, lived, first-person POV is the differentiator** — not volume.

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — positioning, audience, non-negotiables.
2. **voice-builder** — so posts and comments sound like one credible human.

## The framework: LADDER
(Depth: `references/the-ladder-framework.md`.)
- **L — Landing-page profile:** headline = value proposition (not job title); About opens with the
  3 visible lines; Featured = the CTA; Follow-primary once inbound outpaces outbound. Every post's
  job ends at a profile visit — the profile converts it. → **profile-optimization**.
- **A — Author for dwell:** win the "…see more" tap, format for the read, mix text / document
  carousel / native video / newsletter; **link in the first comment**. → **linkedin-post-writer**.
- **D — Deploy strategic comments:** 5–10 substantive comments/day on target accounts in the niche —
  the afterburner. A comment is content, not a courtesy. → **reply-and-comment-writer**.
- **D — Drive the golden hour:** first 60–90 min decides reach; post in the audience window, reply
  to every comment, comment around your own post time. Max **1 post/day**, 3–5/week.
- **E — Expand with native surfaces:** newsletter (notification + email push), native video (the
  2026 push), audio events; SSI as a directional health check, never the goal.
- **R — Relationships & network hygiene:** connections (capped, ~100 invites/week) vs followers
  (unlimited); no-pitch invites; DMs warm, not pitch-slaps. → **social-selling-and-dm**.

## The reality (verify-quarterly)
Feed allocation and reach decline, dwell + comment weighting, the golden hour, link suppression,
format hierarchy (carousels/video/text), the see-more cutoff, creator mode's retirement, connection
caps, newsletters, SSI, the AI-content flood, cadence: `references/linkedin-2026-reality.md`. Post
types + the commenting playbook + worked examples: `references/comment-and-post-recipes.md`.

## Honest scope (never violate)
- **What runs automatically** — posts, the link in the first comment, and replies to comments on our
  posts, through the connected account. LinkedIn's API can't comment on others' posts, send invites or
  DMs (`channels/linkedin.md`), so those are drafted as one person to-do. No unofficial
  auto-commenting or auto-connect tools (a restriction risk on LinkedIn specifically).
- **OMA schedules the posts** (text + media + optional link; native document carousels,
  polls, newsletters, and audio events are posted/run natively). No update → delete + recreate. For
  link-in-first-comment, OMA posts the post and then the comment.
- **Post analytics:** impressions, reach, reactions, comments, and clicks come from **OMA**
  (LinkedIn Pages also reports engagement rate). **Profile viewers, followers, and SSI** stay on
  **native LinkedIn**. **Never fabricate metrics.**
- **No engagement bait, pods, mass-tagging, bought followers, or broetry theatre** — down-ranked by
  the algorithm and quietly judged by the exact professionals you're trying to reach.
  (Scope, distinctions + connections: `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**linkedin-growth (this)** = the PERSONAL-profile growth system (profile, cadence, commenting,
golden hour, features, network) · **linkedin-post-writer** = how to write one post well ·
**linkedin-company-pages** = the page strategy + employee advocacy (advocates' personal posting
routes back here) · **reply-and-comment-writer** = drafting the comments/replies themselves ·
**engagement-routine** = the recurring daily engagement block · **social-strategy** = the
cross-platform plan.

## Where this connects
Reads first: **brand-profile**, **voice-builder**. Post craft: **linkedin-post-writer**,
**hook-writer**, **carousel-writer** (document-carousel slides), **talking-head-and-piece-to-camera**
(native video). Profile: **profile-optimization**. Engagement: **engagement-routine**,
**reply-and-comment-writer**, **community-management**. Discovery: **social-seo** (headline/About
keywords), **ai-search-optimization** (LinkedIn is a B2B AI-answer source), **trend-jacking**.
Pipeline: **social-selling-and-dm**, **lead-magnets-and-funnels**; long-form owned channel:
**email-and-newsletter**. Plan/measure: **social-strategy**, **goals-and-kpis**,
**analytics-and-reporting** (native LinkedIn analytics). Publish: **scheduling-and-queue →
OMA** (posts, first comments, replies on our posts; comments on others, invites and DMs are a person to-do).

## Definition of done
A profile audited as a landing page (headline = value prop, Featured = CTA, Follow-primary decision
made); a 3–5 posts/week plan, max 1/day, with links in the first comment and format mix mapped to
dwell; a named list of 10–20 target accounts with a 5–10 comments/day playbook (drafted by the
agent, handed to a person since the API can't comment on others' posts); a golden-hour routine (audience window, reply-to-every-comment); native
surfaces decided deliberately (newsletter yes/no, video cadence); connection-request hygiene with
no-pitch invite copy; posts and replies routed to scheduling-and-queue → OMA, API-less engagement
handed to a person; metrics from native LinkedIn analytics + SSI directionally; no bait/pods/bought followers/
broetry; correctly distinguished from linkedin-post-writer and linkedin-company-pages.
