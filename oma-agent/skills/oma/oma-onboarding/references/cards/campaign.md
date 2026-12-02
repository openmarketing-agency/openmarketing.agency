# Campaign: agents and plan for `{campaign}`

`{campaign}` is a draft in `oma/campaigns/{campaign}/config.yaml` with its name, description, and named agents. Load `oma-campaigns` and `oma-agents`, read the draft, the refreshed playbook, the brand record, `design/DESIGN.md`, and `research/competitors.md` if it exists, and do the campaign **Procedure** steps 1 to 5 for this one campaign only.

{execution_scope}

Keep the campaign ID and name. Preserve the reviewed roster unless the chosen workflow needs a missing role, and always retain the orchestrator and publisher. Use the worked play where it fits. For SEO, load `references/seo-capabilities.md` with `skill_view` in `oma-campaigns` and select the tasks, exact skill IDs, and action paths for this campaign's scope.

Load `references/campaign-tools.md` with `skill_view` in `oma-campaigns`. Run `{python} {campaign_helper} integrations` from the default Hermes profile to learn canonical candidate IDs from saved brand evidence. For each planned deliverable, choose its owner, runnable native tools, and any concrete connector that advances the work. Keep deliberately selected required providers in the staged definition's `integrations`. Put connector candidates for later work in the tool plan so they can be suggested even when no account is connected. A public account or an observed integration is evidence to evaluate. Confirm current capability, account access, and action authority separately.

Honor the reviewed evidence, first deliverable, and write scope where supplied. An empty write scope means audit and draft only. Plan the first useful output so this board can complete it with every other campaign paused. Reuse read-only brand facts and dated evidence, and give the team a way to collect its own evidence when needed. Scope tasks, dependencies, artifacts, baselines, and approval receipts to this campaign. The write scope is planning metadata. Verify actual connector access and separate authority for each intended external action. When either is missing, keep the campaign's objective and deliver the audit, draft, or patch the team can produce now. A Technical SEO team can audit public pages, and an Authority team can research citations and prepare launch outreach using verified public evidence. If the reviewed scope combines Content and AI Search, include the named pages and repeatable citation measurement in the plan.

Write the full definition to `oma/staging/{campaign}.yaml` using the existing campaign fields. Write each agent's `config.yaml` and brand-specific `SOUL.md`, assigning only the skills and toolsets needed for the role. Note the authorized action path and fallback in the persona. Put exact bundled skill IDs under `oma_skills` and honor the role's `skills.enabled` policy. For autonomous recurring work, declare a bounded review job that can seed the first work if no kickoff is queued. Use the existing job fields and spread checks across different minutes and hours from other campaigns' jobs. Respect the campaign mode's scheduling rules.

Write `oma/staging/{campaign}.tools.yaml` alongside the definition. Follow the `tasks`, `channels`, and `checks` format in the tool planning guide. Give each task an exact role, native tools, a method, acceptance evidence, and a runnable fallback for connector-dependent work. Every selected integration must support a named task. For a broad social or community campaign, account for each verified owned social channel with a decision to use, listen, or defer. Put mobile page-speed measurement first for Technical SEO and cite the available lab and field sources separately. When this campaign owns AI Search, include a dated citation baseline, cited-source comparison, owned-asset improvement, and comparable resampling. In the campaign's ordered plans and review role instructions, start review with the saved tool-plan tasks and respect existing permissions. The board saves the tool plan and derives optional connector suggestions from it.

Do not edit the draft or provision: once every campaign card is done, the board replaces each draft with its staged definition, installs it, and starts it.

**Check**

- Run `{python} {campaign_helper} validate campaign oma/staging/{campaign}.yaml` and `validate agent <path>` for each of its agents.
- Run `{python} {board} validate-tools {home} {campaign}`. Fix reported gaps before completing the card.
- Confirm the plan shows the first deliverable, its evidence and fallback, the channel decisions, and any verified write targets.
