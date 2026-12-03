# Strategy: playbook and campaigns

The brand core, market research, and the brand's own posts are done. Load `oma-playbook` and follow its **Procedure** end to end to save `oma/playbook/config.yaml`: grounded in `knowledge-base.md`, `research/market.md`, and `research/own/creatives.md`. Competitor research and ads run only when the user asks for them, so note them as not run instead of looking for them; the design system comes after the user confirms. Recommend the campaigns in priority order, each with its job, prerequisites, and evidence.

Then draft the campaigns. Load `oma-campaigns` and read its ideas catalog and worked plays. Open the SEO decisions guide with `skill_view`, using `name: oma-campaigns` and `file_path: references/seo-capabilities.md`. Treat search as a priority when the user asks for comprehensive SEO or the strategy makes search-led demand, qualified traffic, or conversions a priority. A planned prelaunch search baseline and search content count when they support that strategy.

Load `references/campaign-tools.md` in `oma-campaigns`. Tie each proposal to the evidence and tools that can produce its first deliverable, even when its eventual delivery provider is unconnected. Build a broad social or community proposal on every connected or verified social account. A connected account is the brand's account whatever its name or handle, and an empty account is one to grow, not to defer. Choose the role of each account; defer one only when the strategy excludes that platform, and say why. A worked play can supply a workflow for one channel within a broader campaign.

For a search priority, reserve three independent draft slots for Blog & Content SEO, Technical SEO, and Brand Authority before allocating the remaining slots. Assign AI Search & Citations to a dedicated campaign when the user requests one or it owns distinct assets. Otherwise assign it to Content with visible citation work on the shared pages. Missing AI reporting changes the first task to a public eligibility and source audit with a planned citation baseline. Choose each campaign's name, evidence, ownership, and first deliverable for this brand. Lack of write access or a pending launch changes the first deliverable to useful research, an audit, or a draft with evidence. Evaluate Local SEO & Maps against its eligibility and scope criteria. In the reviewable playbook, give a decision and evidence-based rationale for each of the five options.

Across all marketing, choose up to five campaigns in priority order. Give each a lowercase, hyphenated ID, a short name, a one-line job, and a roster matched to the work. If Content also owns AI Search, mention citation measurement in the draft name or one-line job so the scope is visible in the campaign list. Always include `orchestrator` and `publisher`. Write the list to a YAML file in this card's workspace. Leave agent configs, personas, goals, plans, and schedules for after confirmation.

```yaml
campaigns:
  - id: <campaign-id>
    name: <Short name>
    description: <One line: the job this campaign does for the brand>
    agents: [orchestrator, <role>, <role>, publisher]
    execution:
      evidence: [<Source or saved research and the finding it supports>]
      first_deliverable: <A result this board can deliver with every other campaign paused>
      social_scope: false
      writes: []
      depends_on_campaigns: []
```

Include `execution` for SEO, broad social or community proposals, and other explicitly scoped proposals. Set `social_scope: true` when the campaign owns broad social or community work. Keep `writes: []` for audit or draft work. When a target and the user's authority are already verified, list the exact intended write targets using the same canonical target string across campaigns, such as `github:org/repo:template:src/pages/blog` or `url:https://example.com/blog/article:title`. Use lowercase host or account identifiers, specific resources and fields, and no wildcard or parent scopes. Give each target one owner. Use an audit, draft, or patch as the first deliverable when live access is missing. Leave campaign dependencies empty and cite shared evidence that is already available or can be collected by this campaign.

Always add this `seo` block at the same level as `campaigns`. Set `priority` to `false` when search is secondary or outside the strategy, and keep those decisions brief. Provide a `rationale` for every entry. Use different `campaign` IDs for Content, Technical, and Authority when `priority` is `true`. A selected option points to a scoped draft ID. Merged AI work points to the Content draft and names the shared URLs and repeatable citation measurement path. For a deferred or inapplicable option, use only its rationale. The IDs and rationales below are placeholders for this brand's choices.

```yaml
seo:
  priority: true
  coverage:
    content:
      campaign: <content-id>
      rationale: <Evidence and the site content this team owns>
    technical:
      campaign: <technical-id>
      rationale: <Evidence and a first audit, patch, or verified fix>
    authority:
      campaign: <authority-id>
      rationale: <Evidence and a first mentions baseline or prospect brief>
    ai-search:
      campaign: <dedicated AI search ID or the Content ID>
      rationale: <Assets and citation work this owner will deliver when search is a priority>
    local:
      rationale: <Local demand and eligible locations, or why it does not apply>
```

Run `{python} {board} campaigns {home} <file> --require-seo-coverage --require-tool-plan`. It saves each campaign as a draft in `oma/campaigns/<id>/config.yaml` with its agents named `<id>__<role>`. If validation fails, revise the proposal using the reported errors before completing the card. The execution scope informs the confirmed campaign card. Account access and approval are checked separately.

**Check:** the playbook validates with the campaign helper as `oma-playbook` describes, the SEO decisions agree with the submitted draft scopes, and the campaigns command printed the drafts.
