# Strategy: playbook and campaigns

The brand core, market research, and the brand's own posts are done. Load `oma-playbook` and follow its **Procedure** end to end to save `oma/playbook/config.yaml`: grounded in `knowledge-base.md`, `research/market.md`, and `research/own/creatives.md`. Competitor research and ads run only when the user asks for them, so note them as not run instead of looking for them; the design system comes after the user confirms. Recommend the campaigns in priority order, each with its job, prerequisites, and evidence.

Then draft the campaigns. Load `oma-campaigns` and read its ideas catalog and worked plays. Open the SEO decisions guide with `skill_view`, using `name: oma-campaigns` and `file_path: references/seo-capabilities.md`. Treat search as a priority when the user asks for comprehensive SEO or the strategy makes search-led demand, qualified traffic, or conversions a priority. A planned prelaunch search baseline and search content count when they support that strategy.

For a search priority, reserve three independent draft slots for Blog & Content SEO, Technical SEO, and Brand Authority before allocating the remaining slots. Choose each campaign's name, evidence, ownership, and first deliverable for this brand. Lack of write access or a pending launch changes the first deliverable to useful research, an audit, or a draft with evidence. Evaluate AI Search & Citations and Local SEO & Maps against their eligibility and scope criteria. In the reviewable playbook, give a decision and evidence-based rationale for each of the five options, including which campaign owns merged work and why any option is deferred or inapplicable.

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
      writes: []
      depends_on_campaigns: []
```

Include `execution` for SEO proposals and other explicitly scoped proposals. Keep `writes: []` for audit or draft work. When a target and the user's authority are already verified, list the exact intended write targets using the same canonical target string across campaigns, such as `github:org/repo:template:src/pages/blog` or `url:https://example.com/blog/article:title`. Use lowercase host or account identifiers, specific resources and fields, and no wildcard or parent scopes. Give each target one owner. Use an audit, draft, or patch as the first deliverable when live access is missing. Leave campaign dependencies empty and cite shared evidence that is already available or can be collected by this campaign.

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
      rationale: <Merge, split, or defer decision and its basis>
    local:
      rationale: <Local demand and eligible locations, or why it does not apply>
```

Run `{python} {board} campaigns {home} <file> --require-seo-coverage`. It saves each campaign as a draft in `oma/campaigns/<id>/config.yaml` with its agents named `<id>__<role>`. If validation fails, revise the proposal using the reported errors before completing the card. The execution scope informs the confirmed campaign card and does not grant authorization or become a campaign record field.

**Check:** the playbook validates with the campaign helper as `oma-playbook` describes, the SEO decisions agree with the submitted draft scopes, and the campaigns command printed the drafts.
