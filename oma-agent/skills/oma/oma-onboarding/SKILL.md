---
name: oma-onboarding
description: Set up a brand and paused campaign teams from a URL, a short description or files, with a review step.
version: 0.6.1
author: Open Marketing Agency (OMA)
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [oma, onboarding, brands, playbooks, campaigns, agents]
    related_skills: [oma-brand, oma-creatives, oma-competitors, oma-playbook, oma-campaigns, oma-agents]
---

# OMA Onboarding Skill

Set up OMA from a website, public brand profile, or GitHub repository URL, or from the user's own description of the business when they have no link, plus any files they gave about it, on the `oma-onboarding` Kanban board. Review the strategy and draft campaigns before confirming the remaining setup; confirmation installs new campaigns **paused**, not started. This session manages the board and reports progress; workers do the research and setup.

## When to Use

- Start or inspect onboarding, revise its drafts, or continue after the user confirms.
- Add competitor research or ads to an existing onboarding board only when the user asks for that stage. Missing evidence in a generation task is not a request to extend the board.
- For standalone brand research, a new campaign in a verified workspace, or an agent record, use `oma-brand`, `oma-campaigns`, or `oma-agents` respectively. Do not restart onboarding.

## Prerequisites

Use the default OMA profile and its bundled helper. The gateway dispatches the board's workers; the Console can start and confirm the board through the workspace API. In `terminal`, resolve `<home>` as the parent directory of the path returned by `hermes -p default config path`.

## How to Run

From the default OMA profile, run `hermes --run-module hermes_cli.oma_workspace.skill_script board status "<home>"` in `terminal`. Keep `--run-module` as the first launcher argument; do not prepend `-p default`. Use the same prefix through `board` for the subcommands below. Quote paths and URLs. Load [Onboarding stages](references/stages.md) with `skill_view` when explaining stages or diagnosing card dependencies.

## Procedure

Choose the action the user requested; an inspection does not authorize a repair or stage change.

| Request | Action |
| --- | --- |
| Check progress | Run `status "<home>"`. Report the stage, completed/running/waiting cards, and each blocked card with its `block_reason` (the worker's reason) or `failure` (a dispatch or crash error). Say when `awaiting_confirmation` is true. |
| Start or repair a partially created first stage | Check `status` first. If `first_stage_created` is true, report progress. Otherwise run `start "<home>" --url "<url>"`, or, when the user has no link, write their description to a file and run `start "<home>" --description-file "<file>"`; add `--file "<path>"` once per file the user gave (up to 10; files alone also start it). On a retry, pass the `url`, `description` and `files` that `status` returns. It reuses existing cards. Add `--synthesis-model <model>` only if the operator requested that override. |
| Revise the plan before confirmation | When `awaiting_confirmation` is true, use `write_file` to save `{"author": "<who asked>", "text": "<the changes>"}` (text up to 4,000 characters) as `<home>/oma/brand/.onboarding-request.json`, then run `revise "<home>" --request-file "<that file>"`. The helper saves the feedback and queues the revision card. Do not edit the playbook or the campaign drafts yourself. |
| Confirm the reviewed plan | When the user confirms and `awaiting_confirmation` is true, run `confirm "<home>"`. This adds the deferred setup cards and schedules paused provisioning. If confirmation failed partway through, the same command can safely be retried on request; it reuses existing cards. |
| Recover provisioning | If confirmation is recorded and campaign cards are done but a `provisioned` value is not `installed`, report that campaign's `provision_errors` entry. Run `provision "<home>"` only when asked to recover setup and after resolving any reported failure. Never reinstall an incomplete campaign over its existing board or profiles. |
| Add competitor research | Run `competitors "<home>"` on request. It adds research and posts for up to five direct competitors, not ads. |
| Add ads | Run `ads "<home>"` on request. It adds own ads and, if competitor research is on the board, competitor ads and a landscape update. If own ads were already added, a retry after adding competitor research adds only the missing cards. |

On start, ask for a URL or a few sentences about the business only if neither was supplied or saved. If inputs identify unrelated brands, ask which to onboard; do not merge them or replace a saved brand. After a write, read back board status, report what happened, and end the turn rather than polling or doing a card's work yourself.

## Pitfalls

- Confirmation is not campaign activation, account connection, or permission to write externally. On a separate request to start a campaign, follow `oma-campaigns` and verify access first.
- If cards remain `ready` with none `running`, run `hermes -p default gateway status`: the gateway's embedded dispatcher starts ready cards. A slow start alone does not prove the dispatcher stopped. If authorized to recover the board, run one dispatch pass with `hermes -p default kanban --board oma-onboarding dispatch`, or unblock a card with `hermes -p default kanban --board oma-onboarding unblock <id>` only after its cause is fixed. Never complete a blocked card by hand.

## Verification

- **Before confirmation:** Report the source, saved brand and playbook, search maturity and coverage gaps, own-posts coverage, and the draft campaigns with roles and prerequisites.
- **After confirmation:** Report the design system, refreshed strategy, and each verified installation's team, board, and lifecycle. `provisioned` alone is not lifecycle evidence: any value other than `installed`, `paused` included, is a failure that `provision_errors` explains. Check `oma-campaigns` status for each new campaign. Report `installed` and `paused` separately, and list any blockers or missing connections.
- **Optional stages:** Report competitors actually profiled and their posts coverage by source, or ads coverage by library and target. Name the reasons for blocked or limited coverage.
