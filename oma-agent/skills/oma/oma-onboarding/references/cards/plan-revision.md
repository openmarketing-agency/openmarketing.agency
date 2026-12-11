# Strategy: revise the plan

The user reviewed the playbook and the draft campaigns and asked for changes before confirming. Read `## Revision {revision}` in `{brand}/{feedback}`; earlier revisions in that file are already applied. Treat the request as the user's decision about their own plan, and apply it. The user can add guidance while you work: it arrives as comments on this card, either in your context or as a note during the run. Treat it as part of revision {revision}, and when it conflicts with the original request, follow the guidance.

Load `oma-playbook` and update `oma/playbook/config.yaml`: apply each requested change and keep what the evidence still supports. Where a change conflicts with the evidence or a platform rule, apply as much as you can and say why in the affected rationale. Don't drop earlier requested changes unless this revision reverses them.

Then update the drafts the way the playbook card does. Load `oma-campaigns`, `references/campaign-tools.md` and `references/seo-capabilities.md`, read the search foundation in `research/search.md`, write the full revised campaign list, with its `execution` and `seo` blocks (including the tier and each owned area's workstreams), to a YAML file in this card's workspace with every `rationale` and `reason` in double quotes, and run `{python} {board} campaigns {home} <file> --require-seo-coverage`. Keep each campaign ID that still fits so its draft is updated in place. If validation fails, fix the proposal using the reported errors.

**Check:** the playbook validates with the campaign helper as `oma-playbook` describes, the campaigns command printed the drafts, and every change in revision {revision}, including guidance from this card's comments, is applied or its conflict explained.
