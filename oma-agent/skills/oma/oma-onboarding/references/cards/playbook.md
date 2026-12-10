# Strategy: playbook and campaigns

The brand core, market research, the search foundation, and the brand's own posts are done. Load `oma-playbook` and follow its **Procedure** end to end to save `oma/playbook/config.yaml`: grounded in `knowledge-base.md`, `research/market.md`, `research/search.md` with `research/search/foundation.yaml`, and `research/own/creatives.md`. Competitor research and ads run only when the user asks for them, so note them as not run instead of looking for them; the design system comes after the user confirms. Recommend the campaigns in priority order, each with its job, prerequisites, and evidence.

Then draft the campaigns. Load `oma-campaigns` and read its ideas catalog and worked plays. Open the SEO decisions guide with `skill_view`, using `name: oma-campaigns` and `file_path: references/seo-capabilities.md`, and follow its **Choose the program tier** and **Areas and workstreams** sections. Treat search as a priority when the user asks for comprehensive SEO or the strategy makes search-led demand, qualified traffic, or conversions a priority. A planned prelaunch search baseline and search content count when they support that strategy. Take the hosts, property coverage, page types, keyword groups, search competitors, eligibility, maturity and gaps from the search foundation instead of guessing them.

Load `references/campaign-tools.md` in `oma-campaigns`. Tie each proposal to the evidence and tools that can produce its first deliverable, even when its eventual delivery provider is unconnected. For social or community work, propose channels that fit the audience and objective. An empty account can be a growth opportunity; an available connection is not a reason to publish to it. Leave the exact destination for each post to the agent preparing it. A worked play can supply a workflow for one channel within a broader campaign.

Choose the tier: `lean` when search is secondary, `standard` when it is a priority, and `comprehensive` when the user asks for full or comprehensive SEO or search is the brand's main growth channel. A standard program reserves independent campaigns for Content & Commercial Pages, Technical SEO & Site Health, and Authority & Digital PR, and gives AI Search & Citations its own campaign or the Content campaign with visible citation work. A comprehensive program also gives AI Search its own campaign, and Local SEO & Maps one when the foundation marks local eligible. Content owns product, category and other commercial pages as well as articles; hosting and property gaps from the foundation belong to Technical. Missing AI reporting changes the first AI Search task to a public eligibility and source audit with a planned citation baseline. For a software, developer-tool or open-source product people can try now, decide the free launch boards ([product launches](../../../oma-campaigns/references/product-launches.md)): select Authority's `launch-boards` workstream, or give launches their own campaign when search isn't a priority, or record why not. Choose each campaign's name, evidence, ownership, and first deliverable for this brand. Lack of write access or a pending launch changes the first deliverable to useful research, an audit, or a draft with evidence. In the reviewable playbook, give the tier and a decision and evidence-based rationale for each of the five areas, and name the workstreams each campaign defers.

Across all marketing, choose up to five campaigns in priority order, or up to seven when the search tier is `comprehensive` so search does not crowd out the rest of the strategy. Give each a lowercase, hyphenated ID, a short name, a one-line job, and a roster matched to the work. If Content also owns AI Search, mention citation measurement in the draft name or one-line job so the scope is visible in the campaign list. Always include `orchestrator` and `publisher`. Write the list to a YAML file in this card's workspace. Leave agent configs, personas, goals, plans, and schedules for after confirmation.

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

Always add this `seo` block at the same level as `campaigns`. Set `priority` to `false` and `tier` to `lean` when search is secondary or outside the strategy, and keep those decisions brief. Provide a `rationale` for every area. Use different `campaign` IDs for Content, Technical, and Authority when `priority` is `true`. A selected area points to a scoped draft ID. Merged AI work points to the Content draft and names the shared URLs and repeatable citation measurement path. For a deferred or inapplicable area, use only its rationale.

Every area that names a campaign also lists `workstreams`: each required workstream from the guide marked `selected`, `deferred` or `not_applicable`, with a `reason` for the last two. Put every `rationale` and `reason` in double quotes: an unquoted comma inside `{...}` cuts the text into a new key. Add a conditional workstream only when it applies. Select at least the first deliverable's workstream. The IDs, rationales and decisions below are placeholders for this brand's choices.

```yaml
seo:
  priority: true
  tier: standard
  coverage:
    content:
      campaign: <content-id>
      rationale: "<Evidence and the pages this team owns, commercial pages included>"
      workstreams:
        keyword-map: selected
        commercial-pages: selected
        new-content: selected
        refresh-consolidation: {decision: deferred, reason: "<Why, and when to revisit>"}
        internal-links: selected
    technical:
      campaign: <technical-id>
      rationale: "<Evidence and a first audit, patch, or verified fix>"
      workstreams:
        page-speed: selected
        crawl-index: selected
        rendering: selected
        structured-data: selected
        architecture: selected
        monitoring: selected
    authority:
      campaign: <authority-id>
      rationale: "<Evidence and a first mentions baseline or prospect brief>"
      workstreams:
        mentions-baseline: selected
        link-targets: selected
        link-gap: selected
        unlinked-mentions: {decision: deferred, reason: "<Why>"}
        listings: selected
        reviews-profiles: selected
    ai-search:
      campaign: <dedicated AI search ID or the Content ID>
      rationale: "<Assets and citation work this owner will deliver>"
      workstreams:
        question-set: selected
        citation-baseline: selected
        source-gaps: selected
        eligibility: selected
        answer-assets: selected
        entity-consistency: selected
        resample: selected
    local:
      rationale: "<Local demand and eligible locations, or why it does not apply>"
```

Run `{python} {board} campaigns {home} <file> --require-seo-coverage`. It saves each campaign as a draft in `oma/campaigns/<id>/config.yaml` with its agents named `<id>__<role>`. If validation fails, revise the proposal using the reported errors before completing the card. The execution scope informs the confirmed campaign card. Account access and approval are checked separately.

**Check:** the playbook validates with the campaign helper as `oma-playbook` describes, the SEO tier and decisions agree with the submitted draft scopes and the search foundation, and the campaigns command printed the drafts.
