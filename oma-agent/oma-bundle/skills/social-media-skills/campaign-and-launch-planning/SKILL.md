---
name: campaign-and-launch-planning
description: >-
  Plan and orchestrate a product launch or social media campaign end to end — the multi-week arc,
  channel by channel. Use when someone wants to plan a launch, product drop, campaign, big
  announcement, waitlist/pre-launch push, or coordinated multi-platform moment. Plans a time-boxed
  campaign as ONE story across three phases (tease -> launch -> sustain) toward a single goal, and
  schedules the coordinated social posts via OMA. Uses the STORY framework. Reads
  brand-profile + goals-and-kpis first. OMA schedules + publishes the social posts on the
  timeline; the waitlist/hub, email sequence, checkout, paid ads, press/creator outreach, and
  livestream are external/native, and conversion/ROI come from native analytics + the store (never
  fabricated). Urgency must be credible (no fake countdowns/scarcity). Distinct from
  content-calendar (the ongoing always-on cadence) and goals-and-kpis (the targets a campaign
  serves).
version: 1.0.0
---

# campaign-and-launch-planning

A **strategy/orchestration skill** — plan the time-boxed campaign (goal, phases, week-by-week map, the brief,
the posts) and let **OMA schedule + publish the coordinated social posts** on the timeline. The agent
**plans + writes + schedules the social side**; the **waitlist/hub, email, ads, checkout, press, and
livestream are external/native.**

## The POV: the spotlight event, told as one story
Your content calendar **keeps the lights on**; a **campaign is the spotlight event** — time-boxed, toward
**one goal**, across **three phases (tease → launch → sustain)** told as **ONE story**, not three
disconnected campaigns. Three forces win it: **anticipation** (a waitlist/emotional investment turns launch
day into a confirmation — launches with real pre-launch marketing see ~30% higher day-one sales; Waitlister,
vendor-directional), **velocity** (a concentrated coordinated push
beats a slow drip — algorithms reward it), and **proof** (post-launch is where you compound trust or confirm
it was noise). OMA's role is the thing a launch needs most: **coordinated multi-platform publishing**
on the timeline.

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — audience/voice.
2. **goals-and-kpis** — the one primary goal + success metric.

## The framework: STORY
(Depth: `references/the-story-framework.md`.)
- **S — Set one goal + the brief:** one goal/metric; launch type (soft/hard/phased); 1–3 platforms; the
  one-page launch brief; discipline over speed.
- **T — Tease to build demand:** waitlist (specific promise; pre-launch ≈ +30% day-one, vendor) + referral;
  one campaign hub;
  BTS/teasers/proof drops; beta group; personalized press/creator outreach (not a mass release).
- **O — One coordinated launch:** concentrated cross-platform push (velocity rewarded); one CTA + remove
  friction; **credible urgency** (real scarcity/bonus/deadline — never fake/resetting timers); drop/
  countdown/live.
- **R — Reinforce with proof:** testimonials/UGC/demos/objection-answers; sustain (don't go quiet); close
  the signed-up → used gap.
- **Y — Yield: measure + debrief:** numbers vs targets per channel; debrief; feed the next campaign; never
  fabricate.

## The reality (verify-quarterly)
Campaign-as-spotlight + the three-phase funnel as one story; pre-launch (anticipation/emotional investment,
waitlist + referral (pre-launch ≈ +30% day-one, vendor), one hub, BTS/proof drops, beta, personalized
press/creator outreach);
launch (velocity rewarded, one CTA, credible urgency — no fake timers, drop/countdown/live); post-launch
(proof, sustain, signed-up→used gap); launch types (soft/hard/phased); orchestration (1–3 platforms,
repurpose-not-copy, hero posts/phase, parallel email sequence); planning discipline (one-page brief,
readiness, week-by-week map): `references/launch-2026-reality.md`. The brief + week-by-week map + phase×
platform grid + urgency mechanics + worked examples: `references/launch-plan-and-recipes.md`.

## Honest scope (never violate)
- **The agent** plans the campaign + writes the **brief**, the **week-by-week map**, and the **posts**, and
  designs the phases/urgency/hero moments.
- **OMA schedules + publishes the coordinated social posts** on the timeline (`SCHEDULE_FOR_LATER` +
  per-platform fields; validate via `platform-specs-and-validation`). It does **not** host the **waitlist/
  landing-page/hub**, send the **email sequence** (an ESP does), process **checkout/the sale**, run **paid
  ads**, do **press/creator outreach** (human/DM), run the **livestream** (native), or measure **conversions/
  ROI** (native analytics + the store).
- **Credible urgency only** (no fake/resetting countdowns or invented scarcity/signup counts); **never
  fabricate** anticipation or results; **coordinate, don't spam.** (Scope, distinctions + connections:
  `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**campaign-and-launch-planning (this)** = the time-boxed spotlight campaign (phases toward one goal) ·
**content-calendar** = the ongoing always-on cadence · **goals-and-kpis** = the targets a campaign serves ·
**collabs-and-cross-promotion** / **lead-magnets-and-funnels** / **email-and-newsletter** /
**link-in-bio-and-traffic** / **livestream-and-realtime** / **ugc-and-influencer** = the pieces a launch
orchestrates.

## Where this connects
Reads first: **brand-profile**, **goals-and-kpis**, **competitor-analysis**. Orchestrates:
**lead-magnets-and-funnels**/**link-in-bio-and-traffic** (the hub/waitlist), **email-and-newsletter** (the
parallel sequence), **collabs-and-cross-promotion**/**ugc-and-influencer** (press/creator/partner moments),
**livestream-and-realtime** (the live), the **format skills** + **thumbnail-design** (assets),
**cross-platform-repurposing** (one asset → many cuts). Publishes via: **scheduling-and-queue → OMA**
(the coordinated timeline) + **platform-specs-and-validation**; **content-calendar** reserves the slots.
Measures with: **analytics-and-reporting** + the store. Hub, email, ads, checkout, press, live + conversion
measurement stay external/native.

## Definition of done
One primary goal + metric set and a one-page launch brief written; a launch type chosen and 1–3 platforms
picked; the three-phase arc designed as one story with a week-by-week map and 1–2 hero moments per phase; a
waitlist/hub + referral and BTS/proof/press in pre-launch; a coordinated launch-day push behind one CTA with
credible urgency; a post-launch proof + sustain plan that closes the signed-up→used gap; per-channel numbers
read against targets; the social posts scheduled/published via OMA while the hub, email, ads, checkout,
press, live, and conversion measurement stay external/native; nothing fabricated and no fake urgency;
correctly distinguished from content-calendar and goals-and-kpis.
