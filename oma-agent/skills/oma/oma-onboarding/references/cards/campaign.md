# Campaign: agents and plan for `{campaign}`

`{campaign}` is a draft in `oma/campaigns/{campaign}/config.yaml` with its name, description, and named agents. Load `oma-campaigns` and `oma-agents`, read the draft, the refreshed playbook, the brand record, `design/DESIGN.md`, and `research/competitors.md` if it exists, and do the campaign **Procedure** steps 1 to 5 for this one campaign only.

{execution_scope}
{seo_scope}

Keep the campaign ID and name. Preserve the reviewed roster unless the chosen workflow needs a missing role, and always retain the orchestrator and publisher. Use the worked play where it fits. For SEO, load `references/seo-capabilities.md` with `skill_view` in `oma-campaigns`, read `research/search.md` and `research/search/foundation.yaml`, and use the worked play for each SEO area this campaign owns (`technical-seo-sweep`, `seo-blog-engine` with the Content workstreams, `ai-search-citations`, `authority-building`, `review-asks` for Local). Select the tasks, exact skill IDs, and action paths for this campaign's scope.

Load `references/campaign-tools.md` with `skill_view` in `oma-campaigns`. Declare the canonical IDs of providers used in the plan in `integrations`, even when an account still needs to be connected, but only tools the operator can connect: an OMA local app or a Composio toolkit with one-click sign-in, no developer app needed (such as Toolfound MCP and Product Hunt MCP), or Instant ([tool rules](../../../oma-campaigns/references/campaign-tools.md)). Hosting and other observed providers that need the operator's own credentials, such as Vercel, are not campaign tools. Carry forward saved integrations and `integration_connections` from the draft. A public account or observed provider is evidence to evaluate, not proof of access. Confirm capability, account access, and action authority separately. Direct the operator to **Campaign → Tools** in Console for connection setup.

Honor the reviewed evidence, first deliverable, and write scope where supplied. An empty write scope means audit and draft only. Plan the first useful output so this board can complete it with every other campaign paused. Reuse read-only brand facts and dated evidence, and give the team a way to collect its own evidence when needed. Scope tasks, dependencies, artifacts, baselines, and approval receipts to this campaign. The write scope is planning metadata. Verify actual connector access and separate authority for each intended external action. When either is missing, keep the campaign's objective and deliver the audit, draft, or patch the team can produce now. A Technical SEO team can audit public pages, and an Authority team can research citations and prepare launch outreach using verified public evidence. If the reviewed scope combines Content and AI Search, include the named pages and repeatable citation measurement in the plan.

Write the full definition to `oma/staging/{campaign}.yaml` using the existing campaign fields. Use `goals` for the target audience, outcome and how it will be measured. Order `plans` around work that can start now, prerequisites and approvals for later steps, how to verify the result, and what to repeat. Give each step a short label, a role, a concrete output, and a fallback when a dependency can block it. For a prelaunch or release campaign, use the capture, readiness, distribution, release and measurement stages in the tool guide. If the scope ends at prelaunch, include the handoff conditions for the release.

For a broad social or community campaign, use the `organic-social` play as the reference: one job per connected platform, posts saved as OMA publications on a schedule, preview media, an hourly reply desk and twice-daily listening. Cover the platforms that fit the objective in `plans`, including how to grow an empty account when it makes sense. For Reddit, work in relevant existing subreddits. X, TikTok and Threads have no one-click sign-in: when the brand uses one that isn't connected, say once in the proposal that it starts when the brand adds its own app in Campaign → Tools (`channels/<platform>.md`, Connection), and plan the connected platforms now. Name platforms without assuming brand-research handles are connected. Give each platform a compatible format, a media owner, and a fallback asset or format. Use `references/social-publishing.md` in `oma-campaigns` for agent-selected destinations and the public-question rule.

For an SEO campaign, follow **Plan an SEO campaign** in the SEO capabilities guide:

- Give every `selected` workstream in the SEO scope at least one step in `plans`, with its role, output and fallback. Record each `deferred` workstream in one plan line with its reason and the condition that brings it back.
- Order the plan as a 90-day roadmap: a dated baseline (weeks 0 to 2), the first fixes or pages (weeks 2 to 6), then scale and the repeat cadence (weeks 6 to 12 and after).
- When the foundation lists a host that no Search Console or Bing property covers, make confirming that property an early step and use a dated public sample until it exists. Don't plan a Search Console baseline for a host the property doesn't cover.
- Pass work another SEO campaign owns through the handoff inbox the guide describes; never plan edits to another campaign's write targets.
- Name the leading and lagging KPIs for each owned area, with targets only after the baseline.
- Run the campaign review weekly. When a task finishes, the orchestrator may queue the next step of the roadmap at once instead of waiting for the review. No SEO check runs more often than daily.

Write each agent’s `config.yaml` and brand-specific `SOUL.md` with the needed toolsets and exact bundled `oma_skills` and honor the role’s `skills.enabled` policy. Give the review role a bounded job that reads the saved campaign `plans`, existing evidence and the board. It should queue the next missing deliverable and avoid duplicating open work. Use the existing job fields and spread checks across different times from other campaigns' jobs. Take cadences from the play the campaign follows; no job runs more often than hourly unless the play says so, since every run costs a model turn and platform rate limits. Declare the jobs only; OMA controls scheduling.

Do not edit the draft or provision: once every campaign card is done, the board replaces each draft with its staged definition and installs it paused.

**Check**

- Run `{python} {campaign_helper} validate campaign oma/staging/{campaign}.yaml` and `validate agent <path>` for each of its agents.
- Confirm the plan shows the first deliverable, its evidence and fallback, the channel decisions, and any verified write targets.
- For an SEO campaign, confirm every selected workstream in the SEO scope has a plan step, every deferred one is recorded with its reason, and no recurring job runs more often than daily.
