# Campaign: agents and plan for `{campaign}`

`{campaign}` is a draft in `oma/campaigns/{campaign}/config.yaml` with its name, description, and named agents. Load `oma-campaigns` and `oma-agents`, read the draft, the refreshed playbook, the brand record, `design/DESIGN.md`, and `research/competitors.md` if it exists, and do the campaign **Procedure** steps 1 to 5 for this one campaign only.

{execution_scope}

Keep the campaign ID and name. Preserve the reviewed roster unless the chosen workflow needs a missing role, and always retain the orchestrator and publisher. Use the worked play where it fits. For SEO, load `references/seo-capabilities.md` with `skill_view` in `oma-campaigns` and select the tasks, exact skill IDs, and action paths for this campaign's scope.

Honor the reviewed evidence, first deliverable, and write scope where supplied. An empty write scope means audit and draft only. Plan the first useful output so this board can complete it with every other campaign paused. Reuse read-only brand facts and dated evidence, and give the team a way to collect its own evidence when needed. Scope tasks, dependencies, artifacts, baselines, and approval receipts to this campaign. The write scope is planning metadata. Verify actual connector access and separate authority for each intended external action. When either is missing, keep the campaign's objective and deliver the audit, draft, or patch the team can produce now. A Technical SEO team can audit public pages, and an Authority team can research citations and prepare launch outreach using verified public evidence. If the reviewed scope combines Content and AI Search, include the named pages and repeatable citation measurement in the plan.

Write the full definition to `oma/staging/{campaign}.yaml` using the existing campaign fields. Write each agent's `config.yaml` and brand-specific `SOUL.md`, assigning only the skills and toolsets needed for the role. Note the authorized action path and fallback in the persona. Put exact bundled skill IDs under `oma_skills` and honor the role's `skills.enabled` policy. For autonomous recurring work, declare a bounded review job that can seed the first work if no kickoff is queued. Use the existing job fields and spread checks across different minutes and hours from other campaigns' jobs. Respect the campaign mode's scheduling rules.

Do not edit the draft or provision: once every campaign card is done, the board replaces each draft with its staged definition, installs it, and starts it.

**Check:** `{python} {campaign} validate campaign oma/staging/{campaign}.yaml` and `validate agent <path>` pass for this campaign and each of its agents. The first deliverable, independent evidence path, and any verified write targets are visible in the plan.
