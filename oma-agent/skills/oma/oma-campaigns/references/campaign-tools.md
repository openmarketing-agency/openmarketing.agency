# Plan the tools a campaign needs

Use this guide to turn each campaign deliverable into a task an agent can run. Keep the native workflow visible and identify the provider actions that would improve research, measurement, or delivery after connection and approval.

## Choose tools from the work

1. Read the saved brand channels and integration evidence. Run `campaign.py integrations` from the default Hermes profile to find canonical connector candidates for observed apps and verified accounts. The result is a starting point. A public account, vendor script or signup form establishes an observation. Check the intended account and live capability before relying on it.
2. Start with the deliverable and its assignee. Give the role enough native `file`, `web`, or other toolsets to finish a useful first task and record the evidence. List the smallest set of connectors that would advance that task or a later delivery step. Name exact actions or read paths in the ordered campaign plan and role instructions after verifying their current schemas. Use `tool_search` and toolkit-scoped `COMPOSIO_SEARCH_TOOLS` when connected. For a managed provider, check the tools actually exposed by that deployment.
3. Declare a provider in `integrations` only when it is a deliberate required dependency of the chosen workflow. A missing required connection can block starting the campaign. Put optional concrete candidates in the tool plan's `connectors` list with a runnable fallback. Cover future delivery steps too. For example, name a credible outreach mailbox or opt-in email provider when the plan will eventually send. The onboarding board derives suggestions for candidates outside `integrations`. Keep provider categories for broader discovery when the provider still needs investigation.
4. Plan tasks to run with the other campaigns paused. Read saved facts or collect the evidence directly. Separate connection, permissions, and approval. Keep an internal draft or handoff ready when a mailbox, publishing account, storefront, or other destination is unavailable. Verify the exact account, content, recipient, and authorization before any direct external write. Sending through a connector does not use OMA's publication approval queue.
5. For an existing campaign tool-plan refresh, use the saved campaign scope and the roles and native toolsets already available to it. Keep existing campaign identity, approved write scope, and selected connections. Give each covered workstream a first task, a saved result, and a repeat check. An unavailable optional provider leaves a scoped task with an explicit fallback.

## Example choices by deliverable

| Work | First useful output and native tools | Connector candidates when the task fits |
| --- | --- | --- |
| Technical SEO | Measure page speed on representative public templates first. Use configured `pagespeed_check.py` or public PageSpeed Insights via an available browser. Then use the public sitemap and HTML or rendered samples to audit index controls, canonical signals, links, and schema. Save the evidence and a ranked fix list and re-test the same samples. | Consider `google-search-console` for verified index and sitemap data, `github` for approved source fixes, and configured PageSpeed or CrUX access for lab or field data. Keep public diagnostics and a reviewable patch or fix brief available while connections are pending. [Technical SEO tasks](seo-capabilities.md#2-technical-seo) |
| AI Search & Citations (GEO) | Save a fixed question cohort and a table of verifiable citations. Use available public answer surfaces and `web_extract` to inspect sources. Queue an evidence-backed page update and repeat the sample under comparable settings. When no answer surface is available, check public sources and page eligibility and record the measurement gap. | Consider `serpapi` for Google AI Overviews or AI Mode and `perplexityai` for a separately labeled API sample. Use verified native reporting exports when available. [AI Search tasks](seo-capabilities.md#4-ai-search--citations-aeogeo) |
| Brand mentions and launch outreach | Use `web_search`, `web_extract`, and `file` to verify mentions, select relevant editors or partners, and prepare internal pitch drafts with supporting evidence. Use `seo-backlinks` and `cold-email` as relevant. | Consider `gmail` or the brand's verified outreach mailbox for a named one-to-one delivery step. `GMAIL_CREATE_EMAIL_DRAFT` writes to the mailbox. `GMAIL_SEND_DRAFT` needs approval for the exact recipient and content. A verified Bing property may justify `bing-webmaster-tools` for `BING_WEBMASTER_TOOLS_GET_INBOUND_LINKS`. [Gmail actions](https://docs.composio.dev/toolkits/gmail) · [Bing Webmaster Tools actions](https://docs.composio.dev/toolkits/bing_webmaster_tools) |
| Prelaunch list and first drop | Use `web_extract` and `file` to audit the public signup journey, draft the welcome and launch sequence, and specify consent and conversion checks. Use `emails` or `email-and-newsletter` for campaign copy. | Start with the existing email service if verified. Where the provider is unknown, recommend one compatible option such as `mailchimp` for approval, with a verified list and events before any send. `MAILCHIMP_GET_LISTS_INFO` checks audiences. An installed OMA-managed `listmonk` connection checks the campaign list through read-only REST. Subscriber and send work needs a separately authorized delivery path. Suggest `google-analytics` for `GOOGLE_ANALYTICS_RUN_REPORT` on verified signup or purchase events, and the actual storefront's connector when a task depends on it. [Mailchimp actions](https://docs.composio.dev/toolkits/mailchimp) · [Google Analytics actions](https://docs.composio.dev/toolkits/google_analytics) |
| Social and community | Use `web_search`, `web_extract`, and `file` for permitted public listening, response triage, and internal drafts. Give each relevant verified owned account a distinct task or a reason to defer. Use `community-management` for triage and engagement. | Use `instagram` for media or comments (`INSTAGRAM_GET_IG_USER_MEDIA`, `INSTAGRAM_GET_IG_MEDIA_COMMENTS`). For relevant Reddit threads, consider `reddit` and `REDDIT_SEARCH_ACROSS_SUBREDDITS`. For mentions or buyer discussions on X, consider `x`, which maps to Composio's Twitter toolkit and `TWITTER_RECENT_SEARCH`. Check account permissions, API limits and venue rules before assigning writes. [Instagram actions](https://docs.composio.dev/toolkits/instagram) · [Reddit actions](https://docs.composio.dev/toolkits/reddit) · [X actions](https://docs.composio.dev/toolkits/twitter) |

For Content and Local SEO choices, follow [SEO capabilities](seo-capabilities.md). For external social and email activity, follow the [channel rules](../channels/README.md).

### When Toolfound fits

Toolfound is a software-product directory and launch board. Composio exposes its tools through the canonical OMA connector `toolfound-mcp`. For an eligible software product, `TOOLFOUND_MCP_TOOLFOUND_DIRECTORY_MATCHER` can find relevant launch directories and `TOOLFOUND_MCP_TOOLFOUND_INSPECT_PUBLIC_LINK` can inspect a public placement. Toolfound submissions and verification apply to its own venue and require the appropriate authority. Choose footwear editors, creators, retailers, or other relevant venues for a physical-product campaign. [About Toolfound](https://toolfound.com/about) · [Toolfound directory tools](https://toolfound.com/mcp/tools/directory) · [Composio Toolfound actions](https://docs.composio.dev/toolkits/toolfound_mcp)

## Record the tool plan during onboarding

Write `oma/staging/<campaign-id>.tools.yaml` alongside the staged campaign definition. Give every task a unique name, an exact agent ID on the campaign roster, native toolsets enabled in that agent's authored config, `work` describing the actual method, and `verification` describing the observable evidence that completes it. Use the `connectors` list for required integrations used by that task and optional named candidates. Give connector-dependent steps a fallback the agent can produce. Use `connectors: []` for work that needs only native tools.

The example shows a brand with a primary Instagram workflow and verified Reddit and X accounts. Work remains scoped to listening or approved publishing per channel. Reviewable drafts stay local until the operator authorizes an external action.

```yaml
tasks:
  - task: Triage Instagram comments
    agent: community__listener
    toolsets: [web, file]
    connectors: [instagram]
    fallback: Save a review brief from permitted public comments and identify any missing evidence.
    work: Group new product questions and identify any posts that need a response draft.
    verification: Record the account, time window, and links for all examples in the brief.
  - task: Review Reddit buyer questions
    agent: community__listener
    toolsets: [web, file]
    connectors: [reddit]
    fallback: Save sourced product questions and applicable subreddit rules from accessible public threads.
    work: Read a bounded set of relevant threads and collect recurring buyer questions.
    verification: Cite each thread and state which venues allow brand participation.
  - task: Review mentions on X
    agent: community__listener
    toolsets: [web, file]
    connectors: [x]
    fallback: Save a dated brief from accessible public evidence and mark gaps in coverage.
    work: Monitor mentions of the verified account and collect questions the campaign can answer.
    verification: Save dated message references and mark anything unavailable in public results.
channels:
  instagram:
    mode: use
    reason: Owned account and primary channel for customer questions.
    task: Triage Instagram comments
  reddit:
    mode: listen
    reason: Public buyer threads can inform the response plan while posting access is unverified.
    task: Review Reddit buyer questions
  x:
    mode: listen
    reason: The verified brand account gives the team a precise starting point for mention checks.
    task: Review mentions on X
```

For broad social or community scope, cover each verified owned platform. Use `use` with a task and the platform's supported connector. Use `listen` with a task and either a relevant connector or a native public research path. Give relevant secondary accounts a bounded listening or baseline task while access is pending. Use `defer` with a reason and no task when the platform falls outside the deliverable, serves a different audience, or lacks useful permitted coverage. Keep `channels: {}` when no owned social channels need a decision.

Use `checks` to map each required check ID to the exact name of a distinct task. Cover the checks even when an unavailable provider limits the evidence, and label the measurements the campaign can actually make.

- Content uses `content-demand`, `content-build`, `content-qa`, and `content-measure`.
- Technical uses `page-speed`, `crawl-index`, `render-canonicals`, `structured-data`, and `regression`. Page speed is its first task.
- Authority uses `authority-baseline`, `authority-prospects`, `authority-outreach`, and `authority-verify`.
- The AI Search owner uses `ai-baseline`, `ai-source-gap`, `ai-asset-improvement`, and `ai-resample` in addition to any other work it owns.
- Local uses `local-profile`, `local-maps-citations`, `local-plan`, and `local-measure`.

Run onboarding's `validate-tools <home> <campaign-id>` after writing the campaign and agent configs. Fix reported gaps in the staged files before completing the campaign card.
