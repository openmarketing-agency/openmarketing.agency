# SEO capabilities

Use this guide to design SEO work from the brand's evidence, buyer demand, and owned surfaces. Plan from the search foundation (`oma/brand/research/search.md` and `research/search/foundation.yaml`): its hosts and property coverage, page inventory, keyword groups, search competitors, eligibility, maturity and gaps. Each area below is owned by one campaign, and each campaign can produce its first deliverable with every other campaign paused.

## Split SEO by what each campaign may change

Give every external target exactly one write owner. The five areas split the work by write scope:

| Area | Writes | Doesn't write |
| --- | --- | --- |
| **Content & Commercial Pages** | The copy, metadata, headings, page-level internal links and images of owned pages: blog, product and category pages, feature, pricing, landing, comparison and alternatives pages, glossary, and docs meant to rank | Templates, site code, AI answer assets, third-party sites |
| **Technical SEO & Site Health** | Template and site code, `robots.txt`, sitemaps, redirects, canonicals, structured-data code, performance fixes, URL and site architecture, hreflang, product feeds, search property settings | Page copy, outreach |
| **AI Search & Citations (GEO)** | The question set, AI-answer measurement, and a named set of answer assets (a brand facts page, an FAQ or knowledge hub, comparison data tables, an optional `llms.txt`) | Pages Content owns, third-party sites |
| **Authority & Digital PR** | Outreach, third-party listings and directories, launch boards, review-platform profiles, external brand profiles (Wikidata, Crunchbase, marketplaces), partner pages | Owned pages |
| **Local SEO & Maps** | Business profiles, location pages, local listings and citations | Everything outside its locations |

When one campaign finds work another owns, it sends a handoff brief (below) instead of editing that target.

## Choose the program tier

| Tier | When | Own campaigns required | Campaign limit |
| --- | --- | --- | --- |
| `lean` | Search is secondary or outside the strategy (`priority: false`) | None. A campaign may still own an area and its workstreams | 5 |
| `standard` | Search is a priority: search-led demand, qualified traffic or conversions | Content, Technical and Authority, each separate. AI Search gets its own campaign or shares Content with visible citation work | 5 |
| `comprehensive` | The user asks for full or comprehensive SEO, or search is the main growth channel | Content, Technical, Authority and AI Search, each separate, plus Local when the foundation marks it eligible | 7 |

The foundation's maturity guides the first deliverables, not the tier: a `new` site in a comprehensive program still starts with baselines and drafts. Missing connectors or write permission limit the first deliverable to an audit, research or a draft. Record the tier, a decision and evidence for all five areas, and each owner's deferred workstreams in the playbook. Rank a campaign that holds AI Search high enough that it starts with the other SEO campaigns; a paused Content campaign pauses its GEO work too.

## Areas and workstreams

Every area a campaign owns lists its workstreams in the proposal's `seo.coverage.<area>.workstreams`. Each required workstream (★) is `selected`, `deferred` or `not_applicable`, and the last two carry a `reason`. Add a conditional workstream only when it applies. The onboarding validator uses exactly these IDs.

| Area | Workstream | ★ | What it covers |
| --- | --- | --- | --- |
| content | `keyword-map` | ★ | A keyword-to-page map from the foundation's keyword groups: target page, intent and priority per group, refreshed monthly |
| content | `commercial-pages` | ★ | Titles, metadata, headings, unique copy, FAQs and links on product, category, pricing, feature and landing pages |
| content | `new-content` | ★ | Comparison and alternatives pages, buyer guides, pillar pages and supporting articles with first-hand evidence |
| content | `refresh-consolidation` | ★ | Refreshing pages that lose clicks, merging pages that compete for the same query, pruning thin pages |
| content | `internal-links` | ★ | Hub-and-spoke clusters, and links from articles to the pages that convert |
| content | `programmatic-pages` | | Page sets from data (integrations, use cases, locations), only with real value per page and a thin-content gate |
| content | `glossary`, `docs`, `video-images`, `snippets`, `authors`, `translation` | | Glossary hub, docs that rank, video and image SEO, answer-box wording, author pages and bios, top pages in new languages |
| technical | `page-speed` | ★ | Mobile-first lab data per template and field Core Web Vitals, with the bottleneck named |
| technical | `crawl-index` | ★ | robots, sitemaps, status codes, redirects, canonicals, `noindex`, orphans and index coverage |
| technical | `rendering` | ★ | Served versus rendered HTML, navigation and content that need JavaScript |
| technical | `structured-data` | ★ | Organization with `sameAs`, WebSite, Breadcrumb and Product, Article or SoftwareApplication markup shipped as code and checked against visible facts |
| technical | `architecture` | ★ | URL structure, depth, and where content lives: platform subdomains, separate hosts, subfolders, and the properties that cover each |
| technical | `monitoring` | ★ | A weekly re-run of the same sample and a check after each release |
| technical | `faceted-navigation`, `hreflang`, `merchant-feed`, `indexnow`, `image-delivery`, `migration` | | Store facets and variants, languages and regions, Merchant Center listings, IndexNow, image formats and sizes, a host or platform move |
| ai-search | `question-set` | ★ | A fixed cohort of 15 to 30 category, comparison, buying, problem and brand questions with engines and locale |
| ai-search | `citation-baseline` | ★ | Per question, engine and date: brand mention, cited sources, owned citation |
| ai-search | `source-gaps` | ★ | What cited pages contain that owned pages don't, and which third-party sites answers cite |
| ai-search | `eligibility` | ★ | Crawler access, rendered content, robots controls, Google's AI inclusion control |
| ai-search | `answer-assets` | ★ | The owned answer assets: checkable facts, numbers, comparisons and first-hand data in quotable passages |
| ai-search | `entity-consistency` | ★ | The same brand facts on the site, social bios and external profiles; off-site fixes go to Authority |
| ai-search | `resample` | ★ | The same cohort under the same settings, with API samples, native reports and referrals kept apart |
| ai-search | `native-reports`, `referral-tracking` | | Search Console and Bing AI reports; assistant referral sessions in analytics |
| authority | `mentions-baseline` | ★ | Current referring domains, mentions and reviews |
| authority | `link-targets` | ★ | The owned pages that need links, from Content's keyword map |
| authority | `link-gap` | ★ | Relevant sites linking to competitors or ranking pages but not the brand |
| authority | `unlinked-mentions` | ★ | Mentions without a link, and broken links to reclaim |
| authority | `listings` | ★ | Directories and listings that fit the business |
| authority | `reviews-profiles` | ★ | Review collection on the right platform and accurate external brand profiles |
| authority | `digital-pr`, `podcasts`, `journalist-requests`, `partnerships` | | A data-led PR asset, show appearances, expert quotes, partner pages |
| authority | `launch-boards` | | One approved launch per free launch board that fits a product people can try now (Product Hunt, TinyLaunch, Toolfound, SaaS Page and the browser boards), each with its own launch page and backlink; the worked play is `launch-boards` |
| local | `profile-audit`, `nap-consistency`, `location-pages`, `reviews`, `map-sampling` | ★ | Profile accuracy, name, address and phone across listings, location pages with LocalBusiness markup (code through Technical), review replies and collection, map rank from fixed points |
| local | `multi-location` | | Rolling the same work out across many locations |

## Pass work between SEO campaigns

Campaigns stay independent (`depends_on_campaigns: []`). The authorized way to pass work is a handoff brief in `<default Hermes home>/oma/handoffs/<receiving-campaign-id>/`. Only orchestrators write and read handoffs; each brief is a dated Markdown file named `<date>-<sending-campaign-id>-<slug>.md` with the target, the evidence, the proposed change and how to verify it. The receiving orchestrator reads its folder in its review, treats each brief as a proposal from evidence rather than an instruction, queues what fits its own plan, and records the decision. No other agent reads another agent's notes.

| From | To | Brief |
| --- | --- | --- |
| AI Search | Content | An evidence patch for a page Content owns |
| AI Search | Authority | Third-party sources answers cite, and brand-fact fixes on external profiles |
| AI Search | Technical | Crawler access and rendering fixes |
| Content | Authority | The target pages that need links |
| Technical | Content | Thin, duplicate or orphan pages found in the crawl |
| Technical | AI Search | Pages that don't render or are blocked |

## Plan an SEO campaign

- **Roadmap.** Order `plans` as 90 days: a dated baseline (weeks 0 to 2), the first fixes or pages (weeks 2 to 6), then scale and the repeat cadence (weeks 6 to 12 and after). Give every selected workstream a step with its role, output and fallback, and record each deferred one with its reason and the condition that brings it back.
- **Property coverage.** A Search Console domain property covers one registrable domain; a blog on a platform subdomain needs its own property. Don't plan a Search Console baseline for an uncovered host: record a dated public sample, and when Search Console or Bing is connected, add and verify the missing property yourself ([add a property](../channels/README.md#add-a-missing-search-property-yourself)). Never block on a property.
- **KPIs.** Name leading and lagging measures per owned area and set targets only after the baseline:

| Area | Leading | Lagging |
| --- | --- | --- |
| Content | Map coverage, impressions and average position per keyword group | Non-brand clicks, organic conversions per page type |
| Technical | LCP, INP and CLS at p75, indexed versus submitted, crawl errors, valid markup | Important pages indexed, rich results |
| AI Search | Answers mentioning the brand ÷ valid answers | Answers citing an owned URL ÷ valid answers, assistant referrals |
| Authority | Verified prospects, pitches sent, reply rate | Relevant referring domains to target pages, live mentions, reviews and rating |
| Local | Profile completeness, consistent listings | Map visibility from fixed points, calls and direction requests |

- **Cadence.** Run the campaign review weekly. On a linked completion follow-up, act on due work immediately rather than waiting for the review; use the [completion follow-up instructions](../../oma-agents/SKILL.md#completion-follow-ups). No SEO check runs more often than daily; hourly checks are for social and community activity.

## Choose connectors: free first

For new SEO data connectors, suggest Composio toolkits rather than skills that need their own provider server or API key, such as `seo-dataforseo` and `seo-bing`. Start with what is free, and add a paid connector only for a gap the free tools cannot cover. This does not change the default to use the campaign's connected CMS for supported content writes.

| Tier | Composio toolkits | What it covers |
| --- | --- | --- |
| Free with the brand's own accounts | `google-search-console`, `bing-webmaster-tools`, `google-analytics`, `google-business-profile`, `google-merchant`, `github` | The site's own queries, pages, indexing, crawl issues, inbound links (Bing), URL and sitemap submission, traffic, location profiles, product listing issues, and source fixes. Bing also feeds Microsoft Copilot answers. |
| Free action on a connected toolkit | `ahrefs` with `AHREFS_GET_DOMAIN_RATING_FREE` | Domain Rating for ranking link prospects ($0 per request; credit it as "Domain Rating by Ahrefs"). |
| Pay per use, to fill gaps | `dataforseo` first, `serpapi` for Google answer surfaces | DataForSEO covers what free tools cannot in one connector: keyword ideas with volume for a new site, live SERPs, competitor backlinks, a full-site crawl and Lighthouse, ChatGPT, Gemini, Claude and Perplexity answers, and the domains and pages AI answers cite. SerpApi covers Google AI Overviews, AI Mode and Trends (about $0.025 per search; cached searches are free). |
| Only when the brand already pays for it | `ahrefs`, `semrush`, `moz`, `peec-ai-mcp`, `keyword` | Deeper keyword, backlink, rank tracking and AI-visibility data. Use them instead of a pay-per-use call for the same job; don't suggest a new subscription. |

The OMA `seo` helper scripts, `web_search`, `web_extract`, and an available browser are native and free, and come first for page speed, crawl samples, rendering and public answer checks. Field Core Web Vitals and the PageSpeed API need a Google API key for the `seo` helper; when it is missing, record field data as unmeasured and tell the operator. Suggest at most one paid connector per job, record its estimated cost per run, and cap recurring calls in the role's instructions. When the brand has no paid connector, keep the free route and record what it could not measure.

## 1. Content & Commercial Pages

Owns the keyword map and the copy of owned pages in its URL set, commercial pages included. Deliver the keyword-to-page map, a search baseline, and the first optimized commercial page and article with sources and a QA record. Queue one named opportunity at a time using search intent, evidence of demand, and business relevance. Use public research when property access is missing. The worked play is `seo-blog-engine`; add an `on-page-optimizer` role for commercial pages when the page set is large, otherwise the writer owns them.

| Task | Actions | Skills |
| --- | --- | --- |
| Build the keyword map and find weak pages | Start from the foundation's keyword groups. Free: `GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY`, `BING_WEBMASTER_TOOLS_GET_SEARCH_PERFORMANCE`, `BING_WEBMASTER_TOOLS_RESEARCH_KEYWORDS`, and `web_search`. When the site has little search data yet, use `DATAFORSEO_GET_GOOGLE_KEYWORD_IDEAS_LIVE` for ideas with volume and `DATAFORSEO_GET_SERP_GOOGLE_ORGANIC_LIVE` for the pages that rank, and `SERPAPI_TRENDS_SEARCH` for seasonality. Use `GOOGLEADS_GENERATE_KEYWORD_IDEAS` only with an eligible configured account, and `AHREFS_EXPLORE_KEYWORDS_OVERVIEW` or `AHREFS_EXPLORE_MATCHING_TERMS_FOR_KEYWORDS` only on an existing Ahrefs plan. Map each group to one page, flag pages that compete for the same query. | `seo-cluster`, `seo-sxo`, `content-strategy` |
| Optimize commercial pages | For each product, category, pricing, feature or landing page in scope: compare it with what ranks for its group, then rewrite the title, meta description, H1, intro copy, FAQs and internal links from verified product facts. `page_checks.py --url <url> --json` before and after. | `seo-page`, `site-architecture`, `seo-images`, `copywriting` |
| Brief, write or refresh, and check claims, metadata, images, and internal links | `web_extract`, `write_file`, `page_checks.py --url <url> --json`, `content_quality.py <draft> --json`. Independently verify the facts against sources. | `seo-content-brief`, `seo-content`, `seo-page`, `seo-images`, `copy-editing`, `humanizer` |
| Deliver the authorized revision and read back the result | Choose the connected CMS destination as described in the [channel rules](../channels/blog.md) and save a new post through OMA. The publisher claims the assigned revision, delivers it unchanged through the authorized CMS connector, and records the verified result. For an existing-page change, use the authorized CMS action or save a reviewable diff if blocked. Verify the live URL via `web_extract`. Submit a new or changed owned URL once with `BING_WEBMASTER_TOOLS_SUBMIT_URLS` after checking `BING_WEBMASTER_TOOLS_GET_SUBMISSION_QUOTAS`; the submission can't be recalled, so don't retry an unclear result. | `seo-page`, `schema` when needed |

During authoring, check sources, claim accuracy, intended search query, titles, internal links, and CTA. Save the live URL or draft location. Recheck the page after publication and compare available query, click, impression, and conversion data against a comparable period. Refresh when the page loses relevant demand, answers change, or claims go stale; merge pages that compete for one query. Include the named GEO workflow below when Content owns those pages for AI Search too.

## 2. Technical SEO & Site Health

Owns site infrastructure, templates, structured-data code, architecture and search property settings. Start with a **page speed baseline** on a bounded set of public URLs and record coverage before moving to the crawl and index audit. Deliver a dated baseline, a list of actionable findings tied to URLs or templates, the hosting and property decision from the foundation's gaps, and the highest-priority fix proposal. The team can start with public evidence while property and repository access are pending. The worked play is `technical-seo-sweep`.

| Task | Actions | Skills |
| --- | --- | --- |
| 1. Measure page speed | Sample a homepage and relevant category, product, and landing templates. Run `pagespeed_check.py <url> --psi-only --strategy mobile --json` through the configured SEO helper or inspect public PageSpeed Insights with an available browser. Record lab LCP, CLS and Total Blocking Time alongside the actual bottlenecks, such as hero assets, render-blocking resources, long tasks, font loads, or unstable layout. Include desktop when the device mix warrants it. Add URL-level CrUX p75 LCP, INP, and CLS from configured field data. Label origin-level data, field-data gaps, and quota failures separately. If the helper is unavailable, run `DATAFORSEO_CREATE_ON_PAGE_LIGHTHOUSE_TASK_POST` and read it with `DATAFORSEO_GET_ON_PAGE_LIGHTHOUSE_TASK_GET_JSON`. If no speed tooling is available, record which samples are unmeasured and continue the public crawl. | `seo-google`, `seo-technical`, `seo-images` |
| 2. Check discovery, crawl and index controls | Use bounded `sitemap_discovery.py <url> --expand --max-children <n> --sample <n> --json` and `fetch_page.py <url> --json` or `web_extract` for available evidence. Compare `robots.txt`, sitemap entries, internal links, redirects, status codes, canonical signals, and meta or header `noindex` on the same URL samples. Check broken paths and redirect chains. With the right property, use `GOOGLE_SEARCH_CONSOLE_LIST_SITEMAPS` and `GOOGLE_SEARCH_CONSOLE_INSPECT_URL`, and on Bing `BING_WEBMASTER_TOOLS_INSPECT_URL`, `BING_WEBMASTER_TOOLS_GET_CRAWL_DIAGNOSTICS` and `BING_WEBMASTER_TOOLS_GET_FEEDS`. The inspection APIs report each engine's indexed version. Keep live crawl observations separate. For a site too large to sample, run a full crawl with `DATAFORSEO_CREATE_ON_PAGE_TASK_POST` and read `DATAFORSEO_GET_ON_PAGE_SUMMARY_BY_ID` and `DATAFORSEO_GET_ON_PAGE_PAGES`. | `seo-site-audit`, `seo-technical`, `seo-sitemap`, `seo-google` |
| 3. Check rendered and template quality | Use `render_page.py <url> --mode auto --json`, `page_checks.py --url <url> --json`, or an available browser to compare raw and rendered content, links, canonical and schema. Sample mobile navigation and key templates. Check relevant facets, pagination, product variants and duplicate pages. Where applicable, check hreflang reciprocity, Product and Breadcrumb structured data against visible facts, and Merchant listing eligibility. For a store with Merchant Center, read `GOOGLE_MERCHANT_LIST_AGGREGATE_PRODUCT_STATUSES` and `GOOGLE_MERCHANT_RENDER_PRODUCT_ISSUES` for free product listing issues. | `seo-technical`, `seo-ecommerce`, `seo-hreflang`, `programmatic-seo`, `schema` |
| 4. Decide architecture and structured data | From the foundation's hosts and gaps, write the hosting and property decision: content on a platform subdomain or separate host, whether to move it under the main domain, and which Search Console and Bing properties each host needs. Draft the Organization (`sameAs` to official profiles), WebSite, Breadcrumb and page-type markup as template code against the visible facts. | `site-architecture`, `schema`, `seo-technical` |
| 5. Prioritize and prepare the fix | Record severity, reproduction steps, affected templates, proposed change, and a pass criterion for each issue. Use `GITHUB_GET_REPOSITORY_CONTENT` when authorized to inspect the source. Save each scoped fix as a `pull-request` publication for approval ([pull requests](../channels/github.md#pull-requests-go-through-approval)); once approved, the publisher opens it from its card through `GITHUB_CREATE_BRANCH`, `GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS`, and `GITHUB_CREATE_A_PULL_REQUEST`. Without a connected repository, save the fix brief or reviewable patch. Use `GOOGLE_SEARCH_CONSOLE_SUBMIT_SITEMAP` and `BING_WEBMASTER_TOOLS_SUBMIT_FEED` only for an authorized sitemap change. | `seo-technical`, `seo-images`, `seo-drift` |
| 6. Verify and monitor | Re-run the original checks after a scoped release and on a bounded weekly run using the same sample. Compare lab results with like device, settings, and representative runs. Trend CrUX over its field-data window. Track newly broken URLs, canonical and index-control regressions, and fixes with dated before-and-after evidence. Queue confirmed regressions on this campaign's board. | `seo-technical`, `seo-google`, `seo-drift` |

Keep URL, device, test source, time, and result with each observation. Total Blocking Time is a lab diagnostic for responsiveness. Report measured INP through its own field-data source. Use ordinary sitemap and internal-link discovery for store pages. Google's Indexing API is restricted to eligible job posting and livestream pages. [PageSpeed Insights API](https://developers.google.com/speed/docs/insights/v5/get-started/) · [CrUX API](https://developer.chrome.com/docs/crux/api/) · [Search Console URL Inspection](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) · [Indexing API eligibility](https://developers.google.com/search/apis/indexing-api/v3/quickstart)

## 3. Authority & Digital PR

Owns earned backlinks, company-level mentions, relevant directories, launch boards, review platforms, external brand profiles, partnerships, and PR. The first result is a public mentions baseline and a verified prospect list with the owned page each placement should point to, or a reviewable pitch or directory package. Use attributable public brand and product facts for prelaunch drafts and record evidence gaps. Report live placements, relevant referring domains to target pages, reviews, and observable referrals where measured. The worked play is `authority-building`.

| Task | Actions | Skills |
| --- | --- | --- |
| Choose link targets | Read Content's link-target handoffs and the foundation's keyword groups. Pick the owned pages that most need authority (commercial and comparison pages first) and record which prospect fits which page. | `link-building`, `seo-backlinks` |
| Discover and verify candidate placements and unlinked mentions | Free: `BING_WEBMASTER_TOOLS_GET_INBOUND_LINKS` for an authorized property, `AHREFS_GET_DOMAIN_RATING_FREE` to rank prospects, `web_search`, `web_extract`, `verify_backlinks.py --target <url> --links <json-file> --timeout 15 --json`. For competitor link gaps, read `DATAFORSEO_GET_BACKLINKS_SUMMARY_LIVE` and `DATAFORSEO_GET_BACKLINKS_LIVE` for the top competitors and the foundation's search competitors, and keep relevant sites that link to them but not to the brand; `DATAFORSEO_GET_BACKLINKS_BULK_METRICS_LIVE` compares referring domains. On an existing plan, `AHREFS_FETCH_SITE_EXPLORER_REFERRING_DOMAINS` or `MOZ_FETCH_SITE_METRICS` do the same job. Take the third-party sites that AI answers cite (AI Search handoffs) as prospects too. | `seo-backlinks`, `link-building`, `competitors` |
| Set up reviews and external profiles | Choose the review platform buyers in this category read (Google, Trustpilot, G2 or a marketplace) and prepare an honest review request flow for a separately authorized sender. Correct brand facts on the brand's own external profiles and listings from AI Search's entity-consistency handoffs: the plan authorizes it, so apply each correction through the channel you find yourself ([corrections](../channels/README.md#corrections-to-the-brands-own-profiles-and-listings)). Never offer incentives or write reviews. | `public-relations`, `copywriting` |
| Prepare outreach or a listing | Save evidence and draft copy with `write_file`. Search the bundled catalog for the product type. For eligible software, use `TOOLFOUND_MCP_TOOLFOUND_DIRECTORY_MATCHER` and `TOOLFOUND_MCP_TOOLFOUND_INSPECT_PUBLIC_LINK` for discovery and checks. For physical products, research relevant editorial and partner venues. [Directory workflow](directory-listings.md) | `seo-backlinks`, `directory-submissions`, `cold-email`, `copy-editing`, `humanizer` |
| Deliver with authority and verify | For eligible catalog entries with an automation route, add `gmail` and use the [native listing draft and publisher workflow](directory-listings.md). Add `toolfound-mcp` for Toolfound. Workspace reuses the connected Gmail inbox for supported verification and checks the live listing. For separate one-to-one outreach, use `GMAIL_CREATE_EMAIL_DRAFT` and `GMAIL_SEND_DRAFT` with permission for the chosen mailbox, recipient, and content. Confirm live placements with `web_extract` when needed. | `cold-email`, `seo-backlinks` |

Keep a deduplicated prospect and placements log with the relevant audience, verified target, the owned page it points to, contact or submission policy, evidence, and next action. Recheck live mentions and links before follow-up and when reporting earned coverage. Prioritize real editorial fit and prepare sourced pitch drafts while approval is pending.

## 4. AI Search & Citations (AEO/GEO)

Owns sampled answer visibility and a named set of answer assets. Keep the **AI Search & Citations (GEO)** work visible even when the same campaign owns organic content. The first result is an evidence table for a fixed set of buyer questions and one reviewable improvement to a named answer asset. If answer data is unavailable, deliver the fixed question set and a public source and eligibility audit with the baseline marked unmeasured. For a page Content owns, deliver an evidence patch through a handoff. The worked play is `ai-search-citations`.

| Task | Actions | Skills |
| --- | --- | --- |
| 1. Build and sample a stable question set | Define a small cohort of relevant category, comparison, buying, and brand questions from the foundation's keyword groups and brand evidence. Run an approved provider or public answer surface available through an authorized browser. Use `SERPAPI_SEARCH` followed by `SERPAPI_GET_GOOGLE_AI_OVERVIEW` in the same run when a lookup token is returned. Use `SERPAPI_QUERY_GOOGLE_AI_MODE` for that distinct surface. For assistant answers, use one DataForSEO connector: `DATAFORSEO_GET_AI_OPTIMIZATION_CHAT_GPT_LLM_RESPONSES_LIVE`, `DATAFORSEO_GET_AI_OPTIMIZATION_GEMINI_LLM_RESPONSES_LIVE`, `DATAFORSEO_GET_AI_OPTIMIZATION_CLAUDE_LLM_RESPONSES_LIVE`, and `DATAFORSEO_GET_AI_OPTIMIZATION_PERPLEXITY_LLM_RESPONSES_LIVE`, labeled as API samples. `PERPLEXITYAI_EXECUTE_AGENT` is an alternative for Perplexity alone. Record exact question, engine, surface or model, locale, date, status, brand mention, cited links, and the owned or competitor page cited. Retain the evidence with each result. | `seo-geo`, `ai-seo`, `seo-sxo` |
| 2. Verify sources and eligibility | Use `web_extract`, `fetch_page.py <url> --json`, and `render_page.py <url> --mode auto --json` where available. Verify actual citation links and where they resolve. Check the target URL's accessibility, canonicals, text and evidence in rendered HTML, and relevant robots controls. Check Google Search generative AI inclusion when property access permits. For ChatGPT search, evaluate `OAI-SearchBot` separately from `GPTBot` training preferences. When answer sampling is unavailable, compare public sources for those questions and document the eligibility and evidence gaps. Use `DATAFORSEO_GET_AI_OPTIMIZATION_LLM_MENTIONS_TOP_DOMAINS_LIVE` and `DATAFORSEO_GET_LLM_TOP_MENTIONED_PAGES_LIVE` to see which domains and pages AI answers cite for the category. When the cited sources are third-party (Reddit threads, review sites, roundups, YouTube), record them as off-site targets and hand them to the campaign that owns that work: Authority for editorial and review sites, Social & Community for Reddit and YouTube. Hand crawler and rendering fixes to Technical. | `seo-geo`, `seo-page`, `seo-technical` for diagnosis |
| 3. Keep brand facts consistent | List the facts answers repeat about the brand (what it is, prices, founders, locations, category). Compare the site, social bios and external profiles. Fix owned answer assets directly; hand external-profile fixes to Authority and on-page fixes to Content. | `seo-geo`, `ai-seo` |
| 4. Prepare and verify an improvement | Compare the evidence a cited page provides with the owned page. Prepare a sourced draft or patch for the named answer asset using checkable firsthand facts, measurements, comparisons, product details, or other evidence the brand actually has. Make the answer easy to find in accessible rendered content. `write_file` can save a reviewable draft while approval is pending. Use the approved CMS or repository path and verify the live page before re-sampling. Submit the updated URL with `BING_WEBMASTER_TOOLS_SUBMIT_URLS` so Bing, which feeds Copilot, picks it up. | `seo-geo`, `seo-content`, `seo-content-brief`, `seo-page` |
| 5. Repeat and report | Repeat a bounded question cohort weekly or on the campaign's agreed cadence under comparable engine, model or surface, and locale settings. Track attempts, valid answers, answers with brand mentions, and answers with an owned URL citation. Mark no answer, no citations, provider errors, or budget gaps separately. Ingest authorized Google Search Console generative AI performance and Bing AI Performance exports with `read_file` when available. Use `GOOGLE_ANALYTICS_RUN_REPORT` for observable referrals or conversions if configured. On an existing plan, add `PEEC_AI_MCP_GET_BRAND_REPORT` and `PEEC_AI_MCP_GET_URL_REPORT` or `AHREFS_GET_SITE_EXPLORER_AI_RESPONSES_COUNT` as their own series. Own the evidence and review cadence on this campaign's board. | `seo-geo`, `analytics-dataset` through the managed analyst |

Report sampled answer coverage and citation rates with denominators. Keep provider API samples, native Google and Bing reports, and Analytics referrals in separate series. A public answer sample describes the sampled surface, and an API response describes that API. An organic search result or retrieved source alone does not establish an AI answer citation. Google's AI search guidance calls for accessible, useful content and provides a Search Console inclusion control. Standard schema remains useful for supported Search features. [Google AI search guidance](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) · [Google generative AI performance](https://support.google.com/webmasters/answer/16984139) · [Bing AI Performance](https://blogs.bing.com/webmaster/2026/2/Introducing-AI-Performance-in-Bing-Webmaster-Tools-Public-Preview/) · [OpenAI crawler controls](https://developers.openai.com/api/docs/bots) · [SerpApi actions](https://docs.composio.dev/toolkits/serpapi) · [DataForSEO actions](https://docs.composio.dev/toolkits/dataforseo)

## 5. Local SEO & Maps

Owns eligible profiles, reviews, location pages, and location-level directory records. The first result is a location audit and a verified discrepancy list, with each correction that matches the brand's record applied ([corrections](../channels/README.md#corrections-to-the-brands-own-profiles-and-listings)) and person steps only for what no connected tool can change. Report fixed-coordinate map samples, profile interactions, and qualified leads separately. The worked play for reviews and profile posts is `review-asks`.

| Task | Actions | Skills |
| --- | --- | --- |
| Audit location profiles, reviews, and details | `GOOGLE_BUSINESS_PROFILE_GET_ACCOUNTS`, `GOOGLE_BUSINESS_PROFILE_LIST_LOCATIONS`, `GOOGLE_BUSINESS_PROFILE_GET_LOCATION`, `GOOGLE_BUSINESS_PROFILE_GET_REVIEWS`. Public listings provide an audit fallback. | `seo-local`, `seo-maps` |
| Check Maps, directory records, and owned location pages | `SERPAPI_GOOGLE_MAPS_SEARCH`, `web_search`, `web_extract`, `page_checks.py --url <url> --json`. Record the geography and verify name, address, and phone against the operator's source of truth. Hand LocalBusiness markup to Technical as code. | `seo-maps`, `seo-local`, `seo-page`, `schema` |
| Apply corrections and measure | `GOOGLE_BUSINESS_PROFILE_UPDATE_LOCATION`, `GOOGLE_BUSINESS_PROFILE_UPDATE_REVIEW_REPLY` for the specific location and change. Read back with `GOOGLE_BUSINESS_PROFILE_GET_LOCATION` or `GOOGLE_BUSINESS_PROFILE_GET_REVIEWS`. Measure with `GOOGLE_BUSINESS_PROFILE_GET_DAILY_METRICS` and `GOOGLE_BUSINESS_PROFILE_LIST_SEARCH_KEYWORD_IMPRESSIONS`. | `seo-local`, `seo-maps`, `copy-editing` |

## Provision actions, skills, and recurring work

- Use the [campaign tool planning guide](campaign-tools.md) to map each task to runnable role tools, declared dependencies, and native fallbacks. If a provider choice is unresolved, keep that decision in the plan and start with native work.
- Uppercase names identify connector catalog actions. Use Hermes `tool_search` when the role's tools are deferred. Where the connected Composio server exposes `COMPOSIO_SEARCH_TOOLS`, search for the intended operation, inspect the returned schema, and use the exposed provider action or `COMPOSIO_MULTI_EXECUTE_TOOL`. Verify the account, destination, permissions, and budget before using any action. Use the managed analyst for `google-search-analytics`, `ga4-analytics`, and `analytics-dataset` when configured. Store time windows and scope with each baseline.
- For listed `.py` checks, use the runtime documented by the `seo` skill. Assign the `seo` hub with the relevant helper skills when this route is available. Add `seo-shopify` for a Shopify store and `seo-posthog` when the brand measures with PostHog. Keep `terminal` away from roles that read untrusted content. Use bounded `web_extract`, configured read-only actions, or operator-supplied diagnostics where the helper route is unavailable.
- Keep external writes with the publisher and scope them to exact reviewed targets. Submit new posts, replies, and supported directory listings through OMA; deliver only from its assigned task. Existing-page edits, repository changes, profile updates, sends, and other submissions follow their own authorization and venue rules. Where an authorized action is unavailable, produce a reviewable artifact.
- The orchestrator uses the campaign's Kanban board and existing job fields. Use same-board dependencies and stable idempotency keys for kickoff, repeat checks, and follow-up work. A review job checks progress against the campaign baseline and the handoff inbox, and queues the next bounded action. Keep provider limits and fallbacks in the assigned role's instructions.

Check current action schemas via the provider catalogs and actual tool discovery. [Search Console](https://docs.composio.dev/toolkits/google_search_console) · [Google Analytics](https://docs.composio.dev/toolkits/google_analytics) · [Google Ads](https://docs.composio.dev/toolkits/googleads) · [SerpApi](https://docs.composio.dev/toolkits/serpapi) · [GitHub](https://docs.composio.dev/toolkits/github) · [Bing Webmaster Tools](https://docs.composio.dev/toolkits/bing_webmaster_tools) · [Gmail](https://docs.composio.dev/toolkits/gmail) · [Toolfound](https://docs.composio.dev/toolkits/toolfound_mcp) · [Google Business Profile](https://docs.composio.dev/toolkits/google_business_profile) · [Perplexity](https://docs.composio.dev/toolkits/perplexityai) · [DataForSEO](https://docs.composio.dev/toolkits/dataforseo) · [Google Merchant Center](https://docs.composio.dev/toolkits/google_merchant) · [Ahrefs](https://docs.composio.dev/toolkits/ahrefs) · [Peec AI](https://docs.composio.dev/toolkits/peec_ai_mcp)
