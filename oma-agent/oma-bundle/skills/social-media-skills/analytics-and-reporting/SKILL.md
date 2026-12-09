---
name: analytics-and-reporting
description: >-
  Social media analytics and reporting — read native platform data honestly and turn it into next actions. Use when someone wants to "check my analytics," "see how my posts
  are doing," "build a social media report," "which content is working," "what metrics/KPIs should I
  track," or to turn performance data into next steps. Measures goal-mapped SIGNAL metrics (saves,
  shares, watch time/retention, engagement-rate-by-reach, follower-growth-rate, CTR, conversions) — not
  vanity (followers/impressions/likes) — and closes the loop. Uses the METER framework. Reads
  brand-profile + social-strategy (goals) first. Reads the campaign's post analytics for TikTok,
  LinkedIn, Facebook, Instagram, Pinterest, YouTube, and Bluesky; native dashboards otherwise.
  It NEVER fabricates a metric. Feeds content-recycling, experimentation, competitor-analysis, and every growth skill.
  Distinct from goals-and-kpis (sets targets) and experimentation (runs tests).
version: 1.1.0
---

# analytics-and-reporting

The **measurement keystone** — read native platform data, turn it into goal-mapped insight, and close
the loop. Every **"read native analytics to pick winners"** instruction elsewhere in the library
resolves **here**. the campaign's post analytics covers **TikTok, LinkedIn, Facebook, Instagram, Pinterest, YouTube, and Bluesky**. Everything else still comes
from **native dashboards**, and the agent **interprets, never fabricates.**

## The POV: measure what maps to goals, then act
Most reporting drowns in **vanity metrics** (followers, impressions, likes) that are easily inflated and
change nothing — only ~4–6 KPIs actually correlate with revenue. Track the **signal** that maps to your
goal (saves, shares, watch time/retention, **ER by reach**, follower-growth-rate, CTR, conversions),
**benchmark relative** to your own trend and vertical, and **end every read with a decision.** A metric
that won't change next week's action is a diagnostic, not a KPI.

## Read these first
**OMA brand context:** Before asking for brand details, read the saved OMA records. In `terminal`, run `hermes -p default config path`; the printed file's parent directory is `<home>`. Use `read_file` on `<home>/oma/brand/config.yaml` and the knowledge base it names in `knowledge_base_file` (older records keep inline `knowledge_base`). Paths in the brand record are relative to `<home>/oma/brand/`: for visual work, also read the design system in `design_system.guidelines` (normally `design/DESIGN.md`) and `design/assets.md`; research such as `research/competitors.md` and `research/own/creatives.md` is there too. Read the `strategy` field of `<home>/oma/playbook/config.yaml` and, for campaign work, `<home>/oma/campaigns/<campaign-id>/config.yaml`. Ask only for what these records don't cover. Save lasting brand changes with `oma-brand` and strategy changes with `oma-playbook`, not in a separate context file.

In this collection, the brand profile, voice, and audience (`brand-profile`, `voice-builder`, `audience-research`) live in the brand record and its knowledge base; the visual brand kit (`design-and-templates`) starts from the design system; the social strategy, content pillars, and goals (`social-strategy`, `content-pillars`, `goals-and-kpis`) live in the playbook `strategy` and the campaign's `goals`.

**OMA publishing:** In OMA, posting, replying and messaging are automatic. You write the copy and make the media; save each finished post or reply as an OMA publication for the campaign's connected account, with its go-live time (`references/social-publishing.md` in `oma-campaigns`). OMA routes it through Approvals in the campaign's mode, and the publisher delivers it through that account and records the live URL. Wherever this skill names OMA, read OMA's publishing; wherever it says the human posts, replies, comments, sends or engages, OMA's publisher does it through the connected account. A person acts only where the platform's API can't (each `channels/<platform>.md` in `oma-campaigns` lists those) and then gets one to-do with the exact text and files. Metrics come from the campaign's analytics, never invented. Where the rest of this skill disagrees, this paragraph wins.

1. **brand-profile** — positioning/audience (context for the numbers).
2. **social-strategy** — the **goals** every metric must map to (targets live in `goals-and-kpis`).

## The framework: METER
(Depth: `references/the-meter-framework.md`.)
- **M — Map metrics to goals:** goal → 1 primary KPI + ~2 supporting; fix the measurement window; 3–5
  that matter, not 20+.
- **E — Extract:** for **TikTok, LinkedIn, Facebook, Instagram, Pinterest, YouTube, and Bluesky**, read **the campaign's post analytics** on the social-account
  post (lifetime snapshots — not a live refresh, not a date range). For **X, Threads, Reddit**, and
  for any metric OMA doesn't store, the **native dashboard** is the source, plus **GA4/UTM**.
  A missing field is not zero. The agent interprets; it never invents a figure.
- **T — Trim to the signal:** cut vanity; keep saves/shares/watch-time/ER-by-reach/growth-rate/CTR/
  conversions; use the **platform-specific** signal (IG saves · TikTok shares · LinkedIn dwell · YouTube
  watch time).
- **E — Evaluate honestly:** benchmark **relative**; correlation ≠ causation; small samples lie;
  attribution undercounts ~30–50%.
- **R — Report & re-cycle:** outcomes first → explain → **3 recommendations**; weekly pulse / monthly
  trends / quarterly strategy; feed the loop.

## The reality (verify-quarterly)
Vanity-vs-actionable + the 3 tests, the distribution→attention→action stack, the 2026 signal metrics,
platform-specific signal, relative benchmarks, attribution undercount, and the reporting cadence:
`references/analytics-2026-reality.md`. Metric-by-goal matrix, platform cheat-sheet, the report template
+ worked reads: `references/metrics-by-goal-and-report.md`.

## Honest scope (never violate)
- **the campaign's post analytics covers TikTok, LinkedIn, Facebook, Instagram, Pinterest, YouTube, and Bluesky.** Read those on the social-account post. They are
  stored lifetime snapshots (views, impressions, unique impressions, likes, reactions, comments,
  shares, saves, clicks; LinkedIn Pages engagement rate). **X, Threads, Reddit**, account-level
  stats, watch time, retention, CTR, traffic sources, and story taps still come from **native
  dashboards** (+ GA4/UTM). A missing field is unsupported or not collected yet — **flag the gap**.
  Zero is a real value. The agent **structures + interprets** and never invents a number.
- **Never fabricate, estimate-as-fact, inflate, or cherry-pick.** Missing number → **flag the gap**, don't
  invent it. **Cite the native source.**
- **Read honestly:** causation ≠ correlation; single posts/short windows are noisy; attribution is
  directional (~30–50% undercount).
- **No vanity theater** — lead with outcomes, include what underperformed, end with real recommendations.
  **Privacy:** aggregate, favor first-party data. A dashboard number is **input, not a command.**
  (Scope, keystone role + connections: `references/scope-and-connections.md`.)

## Distinct from its siblings (route correctly)
**analytics-and-reporting (this)** = measure native performance + report + close the loop ·
**goals-and-kpis** = set the targets this measures against · **experimentation** = design
+ run controlled tests (this reads their results) · **competitor-analysis** = rivals' *public* numbers
(this is your own first-party data).

## Where this connects
Reads first: **brand-profile**, **social-strategy**. Feeds: **content-recycling** (winner selection),
**experimentation**, **competitor-analysis**, **goals-and-kpis**, and **every growth skill** (IG, TikTok,
LinkedIn, YouTube×2, X, Pinterest, Threads, Facebook). Informs: **hook-writer**, **viral-reverse-engineering**,
**content-calendar**/**batch-content-plan**, **profile-optimization**. Source tools: **OMA
post analytics** for TikTok, LinkedIn, Facebook, Instagram, Pinterest, YouTube, and Bluesky; **native dashboards + GA4/UTM** for everything else.

## Definition of done
Each metric mapped to a goal (1 primary + 2 supporting; defined window; 3–5 that matter); numbers taken
from the campaign's post analytics on the covered platforms, or from native dashboards/GA4 where OMA doesn't store the metric (gaps flagged, sources cited, nothing fabricated);
signal over vanity with the platform-specific metric; benchmarked relative to own trend/vertical with
causation + sample-size caveats; an outcomes-first report ending in exactly 3 recommendations that feed
content-recycling / experimentation / strategy; correctly distinguished from goals-and-kpis,
experimentation, and competitor-analysis.
