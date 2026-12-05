---
name: oma-campaigns
description: Design, validate, and activate local campaigns.
version: 0.8.0
author: Open Marketing Agency (OMA)
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [oma, campaigns, ideas, plays, provisioning, profiles]
    related_skills: [hermes-agent, oma-agents, oma-playbook]
---

# OMA Campaigns Skill

Design campaigns from the saved brand and marketing playbook. Creating a campaign provisions its team and an empty Kanban board and leaves it paused. Use the ideas catalog and worked plays as references, not as installer inputs. One orchestrator plans and assigns work and one publisher applies authorized changes.

## When to Use

- Create campaigns during onboarding, add a campaign, or revise its goals and plans.
- Inspect, provision, or start a saved campaign when requested.
- Find an idea, worked play, or channel rule to guide campaign design.

## Prerequisites

Resolve the default Hermes home with `hermes -p default config path`. Read `oma/brand/config.yaml`, its relevant research, and `oma/playbook/config.yaml`. Load `oma-agents` with `skill_view` for agent record and persona guidance. Use `skills_search` to find reusable OMA skill packages. Treat the onboarding URL as research, not as a source of executable definitions.

## How to Run

Use `terminal` from the installed skill directory reported by `skill_view`. Run `campaign.py` with `python3` on macOS/Linux or `python` on Windows. Run `plays.py` with Python in the activated Hermes environment, which supplies its YAML parser. Quote paths containing spaces and use the default profile. Pass `--home <default Hermes home>` to `plays.py` when automatic home discovery is unavailable.

| `scripts/campaign.py` arguments | Purpose |
| --- | --- |
| `list`, `status <id>` | Inspect installed or incomplete campaigns and verify the board and roster. |
| `validate <kind> <path>` | Validate a `brand`, `playbook`, `campaign`, or `agent` record without applying it. |
| `integrations` | Suggest canonical IDs from brand evidence. Does not verify account access. |
| `create <definition.yaml>` | Provision a new campaign, its team, and an empty Kanban board. Leaves it paused. |
| `install <id>` | Provision a legacy saved definition as a paused campaign. |
| `configure <id>` | Fill missing routing on a verified installation; does not change its roster. |
| `lifecycle <id> resumed` | Resume an installed campaign using its saved model. Does not verify connection access. |

| `scripts/plays.py` arguments | Purpose |
| --- | --- |
| `ideas [--section <name>] [--play <play-id>]` | Find options in the [ideas catalog](ideas/catalog.yaml). |
| `list`, `show <play-id>` | Find plays and their `play.yaml`, `rules.md`, `example.md`, and channel guidance. |
| `new <play-id> --from <play-id>` or `--blank` | Draft a custom reference under `oma/plays/`. Never overwrites. |
| `validate [<play-id>]` | Validate reference plays; use `campaign.py validate` for saved records. |
| `jobs <campaign-id> --play <play-id> --agent <role> --sources "..."` | Draft jobs using the chosen reference and that role's verified sources. Does not save or enable jobs. |

## Campaign Format

Write new definitions outside `oma/campaigns/`, for example `oma/staging/<campaign_id>.yaml`. The `create` command writes the canonical `oma/campaigns/<campaign_id>/config.yaml`; do not write it directly for a new campaign. Use `id`, `name`, `description`, `orchestrator`, `agents`, `integrations`, `goals`, and `plans`. See the [record examples](references/records.md) for a complete sample.

- `goals` and `plans` are inline YAML lists of text. Goals describe the audience, outcome and measurement; ordered plans describe what ships, prerequisites, channel sequence and how results inform later work. Put business-specific limits in plans and relevant personas.
- Use canonical IDs `<campaign_id>__<role>` for the ordered roster, with one `__orchestrator` and one `__publisher`. Put recurring job declarations in each owning agent's config, not in campaign YAML.
- Campaign mode gates new publications only: `approve` and `control` require exact-revision human approval after saving a new post or reply; `yolo` auto-approves without asking. Route authorized edits to existing live content to the publisher without publication approval. `control` disables all campaign cron, including analytics.
- Plays and ideas are reference material, not record fields. Do not add `play`, `ideas`, `rank`, `needs`, `deliverables`, `access_needed`, or `limits` as campaign keys. Do not author legacy `playbook` or `version`; do not set helper-managed installation or lifecycle state by hand.
- Use `integrations` for the canonical IDs of providers the ordered `plans` use, even if their accounts aren’t connected yet. A missing required connection can block activation, not paused provisioning. Verify account access separately and direct the operator to **Campaign → Tools** in Console to set up connections.
- Use `integration_categories` for broader provider discovery. Use exact category labels from `hermes_cli/oma_campaigns/schemas/composio-categories.json` (or the [Composio catalog](https://docs.composio.dev/data/toolkits-list.json)), without duplicates. Omit unrelated categories. Categories are discovery hints.

## Procedure

1. **Read the strategy and existing work.** Match campaigns to the saved strategy and brand evidence. Read existing campaign records and use `status` to verify installed ones. Reuse suitable teams and preserve manual pauses.
2. **Choose ideas and adapt a play.** Pick catalog ideas for this business, not one campaign per idea. Use the [worked plays](plays/README.md) for choices about roles, deliverables, and cadence; adapt the example rather than copying its facts. For a first run, consider launch (`show-hn-launch`), Reddit replies (`buying-intent-listening`), search (see [SEO capabilities](references/seo-capabilities.md) for the program tier, areas, workstreams and their plays), and social (`daily-shorts` or `comment-to-dm`). Choose what fits the brand and explain omitted or deferred options. Follow [Designing plays](references/designing-plays.md) and the [play schema](references/play-schema.md) for reusable custom plays. Put business decisions in existing campaign and agent fields.
3. **Plan work that ships.** Research the topics, audience, accounts, and applicable rules now. Write an ordered `plans` list with the first useful output, a role for each deliverable, prerequisites, acceptance evidence and follow-up. For broad social or community work, give every connected or verified social account a role and work with what is there. Treat the account the user connected as the brand's account, whatever its name or handle; don't check it against the brand name or look for a better-matching one. Name accounts by platform in plans, jobs and personas ("the connected Instagram account"), never by a handle from brand research; the account is settled when each post is saved, as the [social publishing guide](references/social-publishing.md) describes. For each platform, plan the format its channel rules require and who makes the media: Instagram, TikTok, YouTube and Pinterest need an image or video in every post, from the brand's own assets first, then edits, then generation. Plan the public-question rule (invite a message, answer privately where allowed) for every community role. An empty account gets a plan for its first posts and growth. A connected Reddit user account takes part in relevant existing subreddits; don't wait for a brand subreddit. Defer an account only when the brand's strategy excludes that platform, and say so. For launches, cover capture, readiness, distribution, release and measurement within scope. Use the [tool planning guide](references/campaign-tools.md) to document deliverables, dependencies, and native fallbacks. Give the campaign its own evidence and verification path and make its first output doable with every other campaign paused. Reuse read-only brand and research facts when available. For missing site infrastructure, route authorized hosting work via the `oma-agents` maintenance handoff and keep `maintenance` outside the roster. When posting access is missing, prepare drafts for an authorized person where the channel permits it.
4. **Prepare the definition and team.** Write the staging definition, each `oma/agents/<agent-id>/config.yaml`, and its role-specific `SOUL.md`. Give everyone distinct outputs, an absolute `saves/` path, and only needed tools and skills. Give standing `kanban` access to the orchestrator only. Roles reading untrusted content do not get `terminal`. Use authorized channel tools for writes, never browser-driven publication. The one exception is directory listings without a dedicated route: give that publisher the `browser` toolset and follow the [directory workflow](references/directory-listings.md). Publishers follow the [channel rules](channels/README.md), verify the destination, and record the resulting URL or receipt. For social channels the destination is the account the user connected, even when its handle differs from the one in the brand record. Publishers wait out platform limits with `publications retry` and record refusals with a `next_step`, following the [social publishing guide](references/social-publishing.md). New publications in `approve` and `control` require human approval through OMA. Other writes require separate authority for the exact action and destination. For human-only channels, hand material to the authorized person.
5. **Declare recurring work.** Follow [review signals](references/review-signals.md). For active social and community accounts, start with **one lightweight activity check per hour** for new comments, replies, mentions, or tagged posts. Keep performance reporting weekly. Use the requested cadence and prefer reliable events when available. Scope checks to verified sources, act only on new items since the last successful checkpoint, cap work, and don't queue duplicates. The Comment-to-DM publisher can scan eligible keyword replies hourly; polling is not permission to send. Save existing `jobs` fields (`id`, `schedule`, `prompt`, plus `timezone` or `repeat` only as needed); otherwise `jobs: []`.
6. **Validate and provision.** Run `campaign.py validate campaign <path>` and `validate agent <path>` in `terminal`. Read each persona back and check the roster, saves paths, integration IDs, suggested categories, and declared prompts. Complete missing role records before provisioning. Run `campaign.py create <definition.yaml>` for a new campaign. If the canonical config already exists and `status <id>` says to run `install`, use `install <id>` for that legacy definition instead. Reuse an already-installed campaign; report an incomplete installation as blocked rather than overwriting it. Read back `status <id>`: for a new installation, require `state: installed`, `lifecycle_state: paused`, the expected `campaign-<id>` board, and `present_profiles` matching the installed roster, including the managed analyst. OMA adds that analyst and gives it `ga4-analytics`, `google-search-analytics`, `social-media-analytics` and `composio-analytics`; don't list those skills on any other role, since sync refuses them there. Missing connections are start prerequisites, not reasons to stop at an uninstalled definition. If provisioning fails, report the error and don't claim the campaign was created.

## Finish Campaign Copy

Add `humanizer` to `oma_skills` for roles that own outward-facing copy, such as articles, social posts, replies, captions, scripts, ads, and emails. In the role's `SOUL.md`, ask the writer to load it with `skill_view` for a final editorial pass before saving or handing off the draft. Use the saved brand voice and preserve verified claims, exact quotes and numbers, sources, links, disclosures, and channel limits. Follow venue rules on AI-assisted text. For venues that require human-written copy, hand over only the facts the venue permits. The publisher delivers the approved revision unchanged.

## Make Launch and Feature Videos

When a campaign needs a motion-graphic launch film, feature or update video, teaser or social clip, add `cinetic` to `oma_skills` for the one role that makes it, and give that role `terminal`. Use a role that doesn't read untrusted content, such as a demo-builder, and feed it only the saved brand, the verified release and approved copy. In the role's `SOUL.md`, ask it to load `cinetic` with `skill_view`, scaffold each film in its scratch directory rather than the skill directory, use the saved brand as the film's world, show only shipped features, and hand the rendered MP4 and its `CREDITS.md` to the publisher. Rendering needs Node 22+, ffmpeg 6+ and Chromium on the host, plus network access for sounds, music and logos; if they're missing, report the blocker instead of substituting another tool. cinetic renders with Remotion, which needs a company license for teams above three people; note that in `plans` for the user to confirm before the first render.

When a campaign needs a recording of the product itself, such as a feature demo, a UI walkthrough, a pull-request or changelog clip, or a launch demo of the shipped app, give the one role that makes it `openscreen-demo` and `openscreen-capture` in `oma_skills`, and add `openscreen` to the campaign's integrations as an OMA-managed app. Use `cinetic` instead for a designed film with no real product footage; a role can have both. OpenScreen runs as the `openscreen` catalog app, and its tools reach the role through Workspace as the `oma-openscreen` MCP server. In the role's `SOUL.md`, ask it to:
- load `openscreen-demo` with `skill_view` and follow it;
- record with the `oma-openscreen` server's `capture` tool, never by running `scripts/capture.mjs` or calling `startRecording`, because the app has no screen;
- record only shipped features at a public or staging URL that the OpenScreen app can reach, never `localhost` on the host, and keep personal data and secrets out of frame;
- keep every take, project and export under `/srv/oma-media/<agent-id>/`;
- keep OpenScreen's 16:9, 30 fps defaults unless the video is for a vertical feed, then use 9:16;
- call `saveExport` on the final MP4 or GIF and hand the copy in `saves/openscreen/` to the publisher, and use `uploadMedia` to bring a voiceover or logo from `saves/` into OpenScreen.

OpenScreen needs the app installed on an x86_64 host and connected in **Campaign → Tools**. If it isn't, ask the role to report the blocker instead of substituting another recorder.

## Write Kanban Cards People Can Read

Put this guidance in each campaign orchestrator's `SOUL.md`, following the orchestrator examples in `oma-agents`. Apply it to kickoff cards and the follow-up cards the orchestrator creates. Give the card a short action title. In the body, tell the assignee what to do, why it matters when that isn't obvious, and what to hand back or check before calling it done. Include relevant links or constraints. Use plain sentences and short Markdown bullets when useful; don't paste JSON, YAML, raw tool output, or a wall of IDs. Set the board, assignee, task dependencies, and idempotency key in the Kanban fields rather than making the reader parse them from the body. See the [example kickoff card](references/records.md#kickoff-task).

## Activate a Campaign

Only when requested. Read back `status <id>` and verify the campaign is installed with its board and full team. Do not reinstall to extend an installed roster. Verify actual access to the intended accounts and work prerequisites before resuming or enabling anything; a missing required connection leaves the campaign paused. Use the console's start flow when available, or the campaign lifecycle command. A resume requires a saved model. In `control`, do not queue automatic kickoff work or register or run any cron, including the managed analytics collector. Human-approved publications can still be dispatched.

In `approve` or `yolo`, for an authorized kickoff, queue one task for the orchestrator on the campaign's recorded board via Tool Search, with idempotency key `kickoff:<campaign_id>`. Reuse jobs registered by the console or sync. For an eligible missing job, list the owning profile's jobs with `hermes -p <agent-id> cron list --all`; only create if no matching managed job exists. Use `cron create --name 'oma:<declared-id>' --deliver local -- <schedule> <prompt>` in that profile, placing applicable timezone or repeat flags before `--`. Pass schedule and prompt separately. Preserve operator pauses, don't force an immediate run, and never register a job that writes externally without verified authority.

## Pitfalls

- The examples are not installable templates. A play's role list, cadence, and prerequisites are drafting inputs, not new campaign fields.
- Editing goals or plans does not authorize running work or changing the installed roster or schedules.
- A saved integration declaration is not access or publishing authority. When in doubt, keep work unpublished and report what is missing.

## Verification

Report which campaigns were installed with their teams and boards, their first deliverables, and any blocked prerequisites. Verify that new campaigns are paused with no kickoff queued. If activation was requested, verify the resulting lifecycle state, queued kickoff, and scheduled jobs in their owning profiles. Distinguish an authored schedule, a registered job, and an observed run.
