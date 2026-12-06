---
title: "Oma Playbook — Draft, inspect, or revise the brand's marketing strategy and campaign priorities"
sidebar_label: "Oma Playbook"
description: "Draft, inspect, or revise the brand's marketing strategy and campaign priorities"
---

{/* This page is auto-generated from the skill's SKILL.md by website/scripts/generate-skill-docs.py. Edit the source SKILL.md, not this page. */}

# Oma Playbook

Draft, inspect, or revise the brand's marketing strategy and campaign priorities.

## Skill metadata

| | |
|---|---|
| Source | Bundled (installed by default) |
| Path | `skills/oma/oma-playbook` |
| Version | `0.6.0` |
| Author | Open Marketing Agency (OMA) |
| License | MIT |
| Platforms | linux, macos, windows |
| Tags | `oma`, `playbooks`, `strategy`, `planning` |
| Related skills | [`oma-brand`](../../bundled/oma/oma-oma-brand.md), [`oma-campaigns`](../../bundled/oma/oma-oma-campaigns.md) |

## Reference: full SKILL.md

:::info
The following is the complete skill definition that Hermes loads when this skill is triggered. This is what the agent sees as instructions when the skill is active.
:::

# OMA Playbook Skill

Create, inspect, and update the single marketing playbook for the saved brand. It describes whom to reach, how the brand wins, and how to measure progress. It guides campaign selection without owning campaign rosters, individual deliverables, or schedules.

## When to Use

- The user asks to save, find, revise, or remove the brand strategy.
- Onboarding needs an initial strategy and campaign recommendations grounded in the compiled brand.

## Prerequisites

In `terminal`, run `hermes -p default config path` and take the returned file's parent as `<home>`. For a strategy draft or revision, read the saved brand, its knowledge base and relevant research, plus existing campaigns so the strategy can recommend extending useful work. Read brand references only within `<home>/oma/brand/`. If the brand is missing, use `oma-brand` first. Inspection does not require compiling the brand again.

## Record Format

Save the singleton at `oma/playbook/config.yaml` using the existing `id`, `name`, `description`, and `strategy` fields. Keep the stable ID and the fixed path; do not add a `brand_id` or a separate strategy file. `strategy` is inline text, typically a YAML block scalar; use `strategy: ""` if no strategy was requested or supplied. No required status line, headings, or source footer. See the [worked example](https://github.com/openmarketing-agency/oma-agent/blob/main/skills/oma/oma-playbook/references/examples.md).

## Procedure

1. **Read before writing.** For inspection, report the saved record or its absence and stop. Reuse saved strategy on onboarding reruns unless revision is in scope. If the user asks for a second playbook, explain the singleton limit and confirm whether they mean to replace the current strategy. Remove the record only on explicit request, and verify it is absent afterward.
2. **Ground the strategy in the brand.** Briefly cover what the product is, its positioning, who it serves, and the outcome marketing can influence. Explain why buyers would choose it over alternatives without narrowing its audience or inventing evidence. Unchecked channels are unknown, not absent; detected instrumentation does not establish working reporting or access.
3. **Choose priorities and channels.** Explain what to build on, why, what must happen first, and what to defer. Give each channel a job and each audience a useful message within the same brand story. Include durable content themes, voice, and evidence-backed claims. Put the weight on strategic choices rather than reciting research.
4. **Define success.** Name a primary business outcome and supporting measures for each priority. Separate reach, adoption, and revenue where relevant. Identify tracking and proof gaps; set targets only when grounded in a baseline. Say what material changes would trigger a strategy review.
5. **Recommend campaigns, not execution.** Name the smallest useful set of campaigns, the priority each serves, and its prerequisites. Extend an existing campaign where it fits. Hand off execution design to `oma-campaigns`, which uses the ideas catalog and plays as references. Do not create campaign records, agents, or jobs when only drafting a playbook.
6. **Save.** Use `write_file` or `patch` on the fixed record under `<home>/oma/playbook/`. Preserve unrelated fields and do not migrate older records just to remove legacy metadata. Do not follow paths outside that directory.

## Pitfalls

- Drafting or saving strategy does not authorize execution or make it approved.
- A list of channels is not a strategy. State what the brand will do differently, for whom, and why that should improve its business outcome.
- Don't turn unverified markets, performance targets, or claims into facts. Put operational cadence and team design in campaigns, not the playbook.

## Verification

After a save, reopen `oma/playbook/config.yaml` with `read_file` and confirm the requested inline text was saved. From the default profile, run `hermes --run-module hermes_cli.oma_campaigns validate playbook "<home>/oma/playbook/config.yaml"` in `terminal` (or use the command from the onboarding card). Report validation gaps rather than assuming success. Summarize the strategic focus, priorities, recommended campaigns, and open prerequisites. Distinguish recommendations from provisioned work.
