# Campaign: agents and plan for `{campaign}`

`{campaign}` is a draft in `oma/campaigns/{campaign}/config.yaml` with its name, description, and named agents. Load `oma-campaigns` and `oma-agents`, read the draft, the refreshed playbook, the brand record, `design/DESIGN.md`, and `research/competitors.md` if it exists, and do the campaign **Procedure** steps 1 to 5 for this one campaign only.

{execution_scope}

Keep the campaign ID and name. Preserve the reviewed roster unless the chosen workflow needs a missing role, and always retain the orchestrator and publisher. Use the worked play where it fits. For SEO, load `references/seo-capabilities.md` with `skill_view` in `oma-campaigns` and select the tasks, exact skill IDs, and action paths for this campaign's scope.

Load `references/campaign-tools.md` with `skill_view` in `oma-campaigns`. Write the campaign plan before choosing tools. Run `{python} {campaign_helper} integrations` from the default Hermes profile to find Composio toolkit matches for saved brand evidence. Connect each optional toolkit suggestion to an existing plan step it advances. Use `integrations: []` in a new staged definition and carry forward saved choices from an existing draft. A public account or observed provider is evidence to evaluate. Confirm capability, account access, and action authority separately.

Honor the reviewed evidence, first deliverable, and write scope where supplied. An empty write scope means audit and draft only. Plan the first useful output so this board can complete it with every other campaign paused. Reuse read-only brand facts and dated evidence, and give the team a way to collect its own evidence when needed. Scope tasks, dependencies, artifacts, baselines, and approval receipts to this campaign. The write scope is planning metadata. Verify actual connector access and separate authority for each intended external action. When either is missing, keep the campaign's objective and deliver the audit, draft, or patch the team can produce now. A Technical SEO team can audit public pages, and an Authority team can research citations and prepare launch outreach using verified public evidence. If the reviewed scope combines Content and AI Search, include the named pages and repeatable citation measurement in the plan.

Write the full definition to `oma/staging/{campaign}.yaml` using the existing campaign fields. Use `goals` for the target audience, outcome and how it will be measured. Order `plans` around work that can start now, prerequisites and approvals for later steps, how to verify the result, and what to repeat. Give each step a short label, a role, a concrete output, and a fallback when a dependency can block it. For a prelaunch or release campaign, use the capture, readiness, distribution, release and measurement stages in the tool guide. If the scope ends at prelaunch, include the handoff conditions for the release.

For a broad social or community campaign, give every connected or verified social account its work in `plans`, following the social rules in the campaign **Procedure** step 3: use the connected account whatever its name, build an empty account from its first post, and work Reddit through the connected account in existing subreddits. Cover the applicable work in the SEO capabilities guide. Technical SEO starts with mobile page speed and distinguishes lab data from field data, then checks crawl, indexation, rendering, canonicals, structured data, and regressions. AI Search includes a dated citation baseline, cited-source comparison, owned-asset improvement, and comparable resampling.

Write each agent’s `config.yaml` and brand-specific `SOUL.md` with the needed toolsets and exact bundled `oma_skills` and honor the role’s `skills.enabled` policy. Give the review role a bounded job that reads the saved campaign `plans`, existing evidence and the board. It should queue the next missing deliverable and avoid duplicating open work. Use the existing job fields and spread checks across different times from other campaigns' jobs. Respect the campaign mode's scheduling rules.

Write `oma/staging/{campaign}.tools.yaml` after drafting the primary plan. Follow the guide’s `suggestions` format and point each optional Composio toolkit at a numbered step. The staging file holds recommendations only. Use the saved campaign plan for recurring reviews.

Do not edit the draft or provision: once every campaign card is done, the board replaces each draft with its staged definition, installs it, and starts it.

**Check**

- Run `{python} {campaign_helper} validate campaign oma/staging/{campaign}.yaml` and `validate agent <path>` for each of its agents.
- Run `{python} {board} validate-tools {home} {campaign}`. Fix reported gaps before completing the card.
- Confirm the plan shows the first deliverable, its evidence and fallback, the channel decisions, and any verified write targets.
