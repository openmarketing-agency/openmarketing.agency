# SEO capabilities

Use these options to design SEO work from the brand's evidence, buyer demand, and owned surfaces. Select roles, tasks, and integrations for the work that fits. Each option has a deliverable the campaign can produce on its own.

## Select the campaign scope

1. Identify the business outcome and evidence for search. Search is a priority when the user asks for comprehensive SEO or the strategy relies on search-led demand, qualified traffic, or conversions. Record the site, page group, repository, location, or external channel in each campaign's scope. Note missing permissions, measurement, and first-hand evidence.
2. When search is a priority, include Blog & Content SEO, Technical SEO, and Brand Authority as separate campaigns. Tailor their names and first outputs to the brand. For a public prelaunch site, Technical can baseline discovery, metadata, and rendering, and Authority can baseline brand mentions and prepare a verified prospect brief. Missing connectors, write permission, or checkout availability can limit the first deliverable to an audit, research, or a draft. When search is secondary, select the options that fit the business priorities and explain the rest.
3. Combine AI Search with Content only if they would improve the same named pages for the same buyer questions and the combined campaign has a repeatable citation measurement path. Choose independent AI Search when it has distinct assets and a way to establish a baseline. If measurement is unavailable, record what is missing and when to revisit. Select Local SEO when customers search geographically and there are eligible locations or a service area. Give each external target and field one write owner.
4. Record the decision and evidence for all five options in the playbook. For each chosen campaign, record the evidence, first deliverable, and write scope in onboarding. Give it an independent way to gather evidence, verify changes, and report outcomes. Reuse dated, read-only brand facts, public research, and tools. Keep tasks, approvals, reports, and recurring work on each campaign's own board.

An online-only store prioritizing search before its first drop could propose buyer guides, a storefront crawl baseline, and a launch mentions and prospect brief. AI Search can share the buyer guides if an available source can measure their citations on repeat. Local is inapplicable when the store has no eligible locations or service area. A software business with owned documentation and a repeatable AI citation sample can instead give AI Search those documentation pages. A service business with eligible locations can prioritize Local when geographic search drives demand.

## 1. Blog & Content SEO

Owns articles, editorial landing pages, refreshes, and page-level internal links within an assigned URL set. The first result is a publication-ready article or refresh with a search baseline, sources, and a QA record. Use public research when property access is missing. Report observed clicks, impressions, and organic conversions when measured.

| Task | Actions | Skills |
| --- | --- | --- |
| Discover demand, weak pages, and matching search intent | `GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY`, `SERPAPI_SEARCH`, and `web_search`. Use `GOOGLEADS_GENERATE_KEYWORD_IDEAS` only with an eligible configured account. | `seo-cluster`, `seo-sxo` |
| Brief, write or refresh, and check claims, metadata, images, and internal links | `web_extract`, `write_file`, `page_checks.py --url <url> --json`, `content_quality.py <draft> --json`. Independently verify the facts against sources. | `seo-content-brief`, `seo-content`, `seo-page`, `seo-images`, `copy-editing`, `humanizer` |
| Deliver the authorized revision and read back the result | Use OMA's `python -m hermes_cli.oma_campaigns.publications save` for a new managed WordPress post, then the publisher's `deliver <id> <revision>` and `show <id>` under the applicable mode. For an existing-page change, use the authorized CMS action or deliver a reviewable diff. Verify the live URL via `web_extract`. | `seo-page`, `schema` when needed |

## 2. Technical SEO

Owns site infrastructure and templates, including crawl and index controls, redirects, canonicals, rendering, structured data, and performance. Include international variants and ecommerce templates when relevant. The first result is a reproducible audit using available surfaces and a prioritized fix proposal. Add a patch or authorized PR when repository access allows it. Recheck the original issue after deployment and record the outcome.

| Task | Actions | Skills |
| --- | --- | --- |
| Inspect discovery, crawl, canonicals, and indexing | `sitemap_discovery.py <url> --expand --max-children <n> --sample <n> --json`, `fetch_page.py <url> --json`, `GOOGLE_SEARCH_CONSOLE_LIST_SITEMAPS`, `GOOGLE_SEARCH_CONSOLE_INSPECT_URL`. Use a bounded public sample without property access. | `seo-site-audit`, `seo-technical`, `seo-sitemap`, `seo-hreflang`, `seo-google` |
| Inspect rendering, performance, structured data, and regressions | `render_page.py <url> --mode auto --json`, `pagespeed_check.py <url> --strategy mobile --json`, `page_checks.py --url <url> --json`. Keep URL, date, and coverage with the campaign's observations. | `seo-technical`, `seo-drift`, `seo-images`, `schema`. Add `programmatic-seo` or `seo-ecommerce` for relevant surfaces. |
| Prepare a fix and verify | `GITHUB_GET_REPOSITORY_CONTENT`. With repo authority and branch scope, use `GITHUB_CREATE_BRANCH`, `GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS`, `GITHUB_CREATE_A_PULL_REQUEST`. Rerun the checks after deployment. `GOOGLE_SEARCH_CONSOLE_SUBMIT_SITEMAP` is an optional authorized action for a sitemap change. | `seo-technical`, `seo-drift` |

## 3. Brand Authority

Owns earned backlinks, company-level mentions, relevant directories, partnerships, and PR. The first result is a public mentions baseline and verified prospect list or a reviewable pitch or directory package. Use attributable public brand and product facts for prelaunch drafts and record evidence gaps. Report live placements, relevant referring domains, and observable referrals where measured.

| Task | Actions | Skills |
| --- | --- | --- |
| Discover and verify candidate placements and unlinked mentions | `BING_WEBMASTER_TOOLS_GET_INBOUND_LINKS` for an authorized property. `web_search`, `web_extract`, `verify_backlinks.py --target <url> --links <json-file> --timeout 15 --json`. | `seo-backlinks`, `competitors` |
| Prepare outreach or a listing | `write_file` for the reviewable content and list. For eligible products, `TOOLFOUND_MCP_TOOLFOUND_DIRECTORY_MATCHER` and `TOOLFOUND_MCP_TOOLFOUND_INSPECT_PUBLIC_LINK`. | `seo-backlinks`, `cold-email`, `copy-editing`, `humanizer` |
| Deliver with authority and verify | `GMAIL_CREATE_EMAIL_DRAFT` and `GMAIL_SEND_DRAFT` for the exact approved recipient and content. `TOOLFOUND_MCP_TOOLFOUND_SUBMIT_PRODUCT` and `TOOLFOUND_MCP_TOOLFOUND_VERIFY_SUBMISSION` apply to Toolfound's own venue. Use `web_extract` to confirm any live placement. Use assisted delivery where supported. | `cold-email`, `seo-backlinks` |

## 4. AI Search & Citations (AEO/GEO)

Owns sampled answer visibility and a specific set of pages or evidence assets. The first result is a fixed prompt list, a cited-source comparison, and an evidence-backed asset improvement. When answer data is unavailable, deliver a source and accessibility gap audit and label the visibility baseline unmeasured.

| Task | Actions | Skills |
| --- | --- | --- |
| Sample Google AI Overviews, AI Mode, and relevant answer engines | `SERPAPI_SEARCH` followed by `SERPAPI_GET_GOOGLE_AI_OVERVIEW` in the same run if a lookup token is returned. `SERPAPI_QUERY_GOOGLE_AI_MODE`. Optionally sample `PERPLEXITYAI_EXECUTE_AGENT` or use OpenAI Responses `POST /v1/responses` with `web_search` and cite the API surface measured. | `seo-geo`, `seo-sxo` |
| Compare cited pages and improve first-hand evidence on owned assets | `web_extract`, `fetch_page.py <url> --json`, `render_page.py <url> --mode auto --json`, `write_file`. Verify claims and follow the approved CMS or patch path for the assigned surface. | `seo-geo`, `seo-content`, `seo-content-brief`, `seo-page` |
| Repeat the measurement | Record counts of valid results, brand mentions, and cited URLs by platform, locale, and sampling date. Rerun the same prompt set. Use `read_file` for operator-provided Google or Bing AI visibility exports and `GOOGLE_ANALYTICS_RUN_REPORT` for observable referrals and conversions. | `seo-geo`, `analytics-dataset` through the managed analyst |

Report API samples, native AI visibility exports, and referrals as separate measures. Check indexing and published evidence through normal search practices. Claims of citation eligibility or growth require corresponding observations.

## 5. Local SEO & Maps

Owns eligible profiles, reviews, location pages, and location-level directory records. The first result is a location audit and a verified discrepancy list with an approved correction or operator-ready instructions. Report fixed-coordinate map samples, profile interactions, and qualified leads separately.

| Task | Actions | Skills |
| --- | --- | --- |
| Audit location profiles, reviews, and details | `GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS`, `GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS`, `GOOGLE_BUSINESS_PROFILE_GET_LOCATION`, `GOOGLE_BUSINESS_PROFILE_GET_REVIEWS`. Public listings provide an audit fallback. | `seo-local`, `seo-maps` |
| Check Maps, directory records, and owned location pages | `SERPAPI_GOOGLE_MAPS_SEARCH`, `web_search`, `web_extract`, `page_checks.py --url <url> --json`. Record the geography and verify name, address, and phone against the operator's source of truth. | `seo-maps`, `seo-local`, `seo-page`, `schema` |
| Apply consented corrections and measure | `GOOGLE_BUSINESS_PROFILE_UPDATE_LOCATION`, `GOOGLE_BUSINESS_PROFILE_UPDATE_REVIEW_REPLY` for the specific location and change. Read back with `GOOGLE_BUSINESS_PROFILE_GET_LOCATION` or `GOOGLE_BUSINESS_PROFILE_GET_REVIEWS`. Measure with `GOOGLE_BUSINESS_PROFILE_GET_DAILY_METRICS` and `GOOGLE_BUSINESS_PROFILE_LIST_SEARCH_KEYWORD_IMPRESSIONS`. | `seo-local`, `seo-maps`, `copy-editing` |

## Provision actions, skills, and recurring work

- Uppercase names identify connector catalog actions. Use Hermes `tool_search` when the role's tools are deferred. Where the connected Composio server exposes `COMPOSIO_SEARCH_TOOLS`, search for the intended operation, inspect the returned schema, and use the exposed provider action or `COMPOSIO_MULTI_EXECUTE_TOOL`. Verify the account, destination, permissions, and budget before using any action. Use the managed analyst for `google-search-analytics`, `ga4-analytics`, and `analytics-dataset` when configured. Store time windows and scope with each baseline.
- For listed `.py` checks, use the runtime documented by the `seo` skill. Assign the `seo` hub with the relevant helper skills when this route is available. Keep `terminal` away from roles that read untrusted content. Use bounded `web_extract`, configured read-only actions, or operator-supplied diagnostics where the helper route is unavailable.
- Keep external writes with the publisher and scope them to exact reviewed targets. OMA's publication mode applies to new posts and replies on its supported workflow. Existing-page edits, repository changes, profile updates, sends, and submissions follow their own authorization and venue rules. Where an approved action is unavailable, produce a reviewable artifact.
- The orchestrator uses the campaign's Kanban board and existing job fields. Use same-board dependencies and stable idempotency keys for kickoff, repeat checks, and follow-up work. A review job checks progress against the campaign baseline and queues the next bounded action. Keep provider limits and fallbacks in the assigned role's instructions.

Check current action schemas via the provider catalogs and actual tool discovery. [Search Console](https://docs.composio.dev/toolkits/google_search_console) · [Google Analytics](https://docs.composio.dev/toolkits/google_analytics) · [Google Ads](https://docs.composio.dev/toolkits/googleads) · [SerpApi](https://docs.composio.dev/toolkits/serpapi) · [GitHub](https://docs.composio.dev/toolkits/github) · [Bing Webmaster Tools](https://docs.composio.dev/toolkits/bing_webmaster_tools) · [Gmail](https://docs.composio.dev/toolkits/gmail) · [Toolfound](https://docs.composio.dev/toolkits/toolfound_mcp) · [Google Business Profile](https://docs.composio.dev/toolkits/google_business_profile) · [Perplexity](https://docs.composio.dev/toolkits/perplexityai) · [OpenAI web search](https://developers.openai.com/api/docs/guides/tools-web-search)
