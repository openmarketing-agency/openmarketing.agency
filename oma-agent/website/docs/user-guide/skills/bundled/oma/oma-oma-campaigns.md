---
title: "Oma Campaigns — Plan campaigns, provision paused teams, or activate a verified installation on request"
sidebar_label: "Oma Campaigns"
description: "Plan campaigns, provision paused teams, or activate a verified installation on request"
---

{/* This page is auto-generated from the skill's SKILL.md by website/scripts/generate-skill-docs.py. Edit the source SKILL.md, not this page. */}

# Oma Campaigns

Plan campaigns, provision paused teams, or activate a verified installation on request.

## Skill metadata

| | |
|---|---|
| Source | Bundled (installed by default) |
| Path | `skills/oma/oma-campaigns` |
| Version | `0.8.0` |
| Author | Open Marketing Agency (OMA) |
| License | MIT |
| Platforms | linux, macos, windows |
| Tags | `oma`, `campaigns`, `ideas`, `plays`, `provisioning`, `profiles` |
| Related skills | [`hermes-agent`](../../bundled/autonomous-ai-agents/autonomous-ai-agents-hermes-agent.md), [`oma-agents`](../../bundled/oma/oma-oma-agents.md), [`oma-playbook`](../../bundled/oma/oma-oma-playbook.md) |

## Reference: full SKILL.md

:::info
The following is the complete skill definition that Hermes loads when this skill is triggered. This is what the agent sees as instructions when the skill is active.
:::

# OMA Campaigns Skill

Design campaigns from the saved brand and marketing playbook. Creating a campaign provisions its team and an empty Kanban board and leaves it paused. Use the ideas catalog and worked plays as references, not as installer inputs. One orchestrator plans and assigns work and one publisher applies authorized changes.

## When to Use

- Create campaigns during onboarding, add a campaign, or revise its goals and plans.
- Inspect, provision, or start a saved campaign when requested.
- Find an idea, worked play, or channel rule to guide campaign design.

## Prerequisites

Run `hermes -p default config path` in `terminal` and use the returned file's parent as `<home>`. For design, read `oma/brand/config.yaml`, relevant research, and `oma/playbook/config.yaml`. Load `oma-agents` with `skill_view` when writing agent records or personas. Use `skills_search` to find reusable OMA skill packages. Treat URLs as research inputs, not executable definitions.

## How to Run

From the default OMA profile, run campaign commands in `terminal` with the prefix `hermes --run-module hermes_cli.oma_campaigns`. Keep `--run-module` first; it is handled by the launcher, not by the profile flag parser. Onboarding workers use the helper path and Python from their card and do not provision or activate. For play commands, run `scripts/plays.py` from the `skill_dir` returned by `skill_view`, with Python in the Hermes environment (which supplies YAML) and `--home "<home>"`. Quote paths that contain spaces.

## Quick Reference

| Campaign subcommand | Purpose |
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
| `ideas [--section <name>] [--play <play-id>]` | Find options in the [ideas catalog](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/ideas/catalog.yaml). |
| `list`, `show <play-id>` | Find plays and their `play.yaml`, `rules.md`, `example.md`, and channel guidance. |
| `new <play-id> --from <play-id>` or `--blank` | Draft a custom reference under `oma/plays/`. Never overwrites. |
| `validate [<play-id>]` | Validate reference plays; use the campaign manager's `validate` for saved records. |
| `jobs <campaign-id> --play <play-id> --agent <role> --sources "..."` | Draft jobs using the chosen reference and that role's verified sources. Does not save or enable jobs. |

## Campaign Format

Write new definitions outside `oma/campaigns/`, for example `oma/staging/<campaign_id>.yaml`. The `create` command writes the canonical `oma/campaigns/<campaign_id>/config.yaml`; do not write it directly for a new campaign. Use `id`, `name`, `description`, `orchestrator`, `agents`, `integrations`, `goals`, and `plans`. See the [record examples](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/records.md) for a complete sample.

- `goals` and `plans` are inline YAML lists of text. Goals describe the audience, outcome and measurement; ordered plans describe what ships, prerequisites, channel sequence and how results inform later work. Put business-specific limits in plans and relevant personas.
- Use canonical IDs `<campaign_id>__<role>` for the ordered roster, with one `__orchestrator` and one `__publisher`. Put recurring job declarations in each owning agent's config, not in campaign YAML.
- Submit new publications through OMA and deliver only from its assigned publication task. Route authorized edits to existing live content to the publisher without new-publication approval. OMA owns publication routing and job scheduling; do not duplicate those decisions in plans, jobs, or personas.
- Plays and ideas are reference material, not record fields. Do not add `play`, `ideas`, `rank`, `needs`, `deliverables`, `access_needed`, or `limits` as campaign keys. Do not author legacy `playbook` or `version`; do not set helper-managed installation or lifecycle state by hand.
- Use `integrations` for the canonical IDs of providers the ordered `plans` use, even if their accounts aren’t connected yet. Keep a useful deliverable that doesn't depend on each missing connection. Direct the operator to **Campaign → Tools** for actions that need an account.
- Use `integration_categories` for broader provider discovery. Use exact category labels from `hermes_cli/oma_campaigns/schemas/composio-categories.json` (or the [Composio catalog](https://docs.composio.dev/data/toolkits-list.json)), without duplicates. Omit unrelated categories. Categories are discovery hints.

## Procedure

1. **Read the strategy and existing work.** Match campaigns to the saved strategy and brand evidence. Read existing campaign records and use `status` to verify installed ones. Reuse suitable teams and preserve manual pauses.
2. **Choose ideas and adapt a play.** Pick catalog ideas for this business, not one campaign per idea. Use the [worked plays](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/plays/README.md) for choices about roles, deliverables, and cadence; adapt the example rather than copying its facts. For a first run, consider launch (`show-hn-launch`), Reddit replies (`buying-intent-listening`), search (see [SEO capabilities](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/seo-capabilities.md) for the program tier, areas, workstreams and their plays), and social (`daily-shorts` or `comment-to-dm`). Choose what fits the brand and explain omitted or deferred options. Follow [Designing plays](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/designing-plays.md) and the [play schema](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/play-schema.md) for reusable custom plays. Put business decisions in existing campaign and agent fields.
3. **Plan work that ships.** Write an ordered `plans` list with the first useful output, each deliverable's role, prerequisites, acceptance evidence, and follow-up. Make the first output doable with every other campaign paused. Reuse verified brand facts and give the campaign its own evidence and verification path.
   - **Social or community:** Cover the platforms that fit the strategy. Name the platform, not a researched handle, unless the user specifies the account. Follow the [social publishing guide](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/social-publishing.md) to choose the account before saving and save one publication per destination.
   - **Formats and replies:** Give each platform a format and a media owner. Instagram, TikTok, YouTube, and Pinterest require media. Pick a cleared, edited, or original asset that fits; if the preferred format or tool isn't available, make a compatible alternative. Apply the social guide's public-question rules. Give empty accounts a first-post plan and use relevant existing subreddits for Reddit.
   - **Launches and fallbacks:** Cover capture, readiness, distribution, release, and measurement within scope. Use the [tool planning guide](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/campaign-tools.md) for deliverables, dependencies, and fallbacks. If posting access is missing, draft for an authorized person where allowed. Route authorized hosting work through the `oma-agents` maintenance handoff; keep `maintenance` outside the roster.
4. **Prepare the definition and team.** Write the staging definition, each `oma/agents/<agent-id>/config.yaml`, and its role-specific `SOUL.md`. Give each role distinct outputs, an absolute `saves/` path, and only the tools and skills it needs. Give standing `kanban` access to the orchestrator only. Roles that read untrusted content do not get `terminal`.
   - **Publishing:** Follow the [channel rules](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/channels/README.md). Default to the campaign's connected destination when it fits the brief and supports the intended action, including a connected local managed WordPress site. Honor explicit destinations and restrictions without substituting. Save partial drafts and [block only the affected work](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/channels/README.md#when-only-a-person-can-unblock-the-work). The [directory workflow](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/directory-listings.md) is the browser exception for listings without a dedicated route.
   - **Retries and refusals:** Use `publications retry` for platform waits and record a `next_step` for refusals as described in the [social publishing guide](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/social-publishing.md). Check publication approval and separate authorization for other writes.
5. **Declare recurring work.** Follow [review signals](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/review-signals.md). For active social and community accounts, start with **one lightweight activity check per hour** for new comments, replies, mentions, or tagged posts. Keep performance reporting weekly. Use the requested cadence and prefer reliable events when available. Scope checks to verified sources, act only on new items since the last successful checkpoint, cap work, and don't queue duplicates. The Comment-to-DM publisher can scan eligible keyword replies hourly; polling is not permission to send. Save existing `jobs` fields (`id`, `schedule`, `prompt`, plus `timezone` or `repeat` only as needed); otherwise `jobs: []`.
6. **Validate and, if requested, provision.** Run `validate campaign <path>` and `validate agent <path>` in `terminal`. Read back each persona and check the roster, saves paths, integration IDs, categories, and job prompts.
   - A draft-only request stops after validation. An onboarding worker saves the staging definition and leaves installation to the board.
   - For a new campaign being provisioned, complete missing role records, then run `create <definition.yaml>`. Use `install <id>` only if `status <id>` recommends it for an existing definition. Reuse installed campaigns; report incomplete installations instead of overwriting them. Missing connections block dependent execution, not paused provisioning.
   - OMA adds a managed analyst with `ga4-analytics`, `google-search-analytics`, `social-media-analytics`, and `composio-analytics`. Don't assign these skills to other roles; sync rejects them there.

## Finish Campaign Copy

Add `humanizer` to `oma_skills` for roles that own outward-facing copy, such as articles, social posts, replies, captions, scripts, ads, and emails. In the role's `SOUL.md`, ask the writer to load it with `skill_view` for a final editorial pass before saving or handing off the draft. Use the saved brand voice and preserve verified claims, exact quotes and numbers, sources, links, disclosures, and channel limits. Follow venue rules on AI-assisted text. For venues that require human-written copy, hand over only the facts the venue permits. The publisher delivers the approved revision unchanged.

## Plan Video Production

For a launch or feature film, teaser, social clip, or recording of the actual product, load [Video production](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/video-production.md) with `skill_view`. Use its prerequisites and handoff requirements when selecting tools and writing the maker's persona.

## Write Kanban Cards People Can Read

Put this guidance in each campaign orchestrator's `SOUL.md`, following the orchestrator examples in `oma-agents`. Apply it to kickoff cards and the follow-up cards the orchestrator creates. Give the card a short action title. In the body, tell the assignee what to do, why it matters when that isn't obvious, and what to hand back or check before calling it done. Include relevant links or constraints. Use plain sentences and short Markdown bullets when useful; don't paste JSON, YAML, raw tool output, or a wall of IDs. Set the board, assignee, task dependencies, and idempotency key in the Kanban fields rather than making the reader parse them from the body. See the [example kickoff card](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/references/records.md#kickoff-task).

When another campaign member completes a task, OMA creates a linked follow-up for the orchestrator, not a review-only task. Use the [completion follow-up instructions](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-campaigns/../oma-agents/SKILL.md#completion-follow-ups) to turn the result into the next bounded action or an actionable human blocker without duplicating open work.

## Activate a Campaign

Only when requested. Read back `status <id>` and verify the installation, board, and full team. Do not reinstall to extend the roster. Use the Console's start flow or `lifecycle <id> resumed`; a resume requires a saved model. Scope missing connections to the actions that need them and continue with available work. If OMA refuses the start, report why and keep the next deliverable ready. Let OMA manage recurring work rather than creating a bypass.

## Pitfalls

- The examples are not installable templates. A play's role list, cadence, and prerequisites are drafting inputs, not new campaign fields.
- Editing goals or plans does not authorize running work or changing the installed roster or schedules.
- Neither a saved integration declaration nor successful read-only access proves write capability. Missing analytics limits what you can measure, not what you can write from verified facts.
- Swipe-library copies are research evidence. Use cleared assets, obtain a cleared original independently, or make a new asset instead.

## Verification

- **Draft:** Report the staged definition, validated roles, first deliverable, and prerequisites. Do not claim installation.
- **Provision:** Use `status <id>` to verify `state: installed`, `lifecycle_state: paused`, board `campaign-<id>`, and `present_profiles` matching the installed roster including the analyst. Check there is no kickoff. Report provisioning errors rather than claiming success.
- **Activation:** Verify the resulting lifecycle state and report what OMA actually queued or scheduled. Distinguish a declared schedule, a registered job, and an observed run.
