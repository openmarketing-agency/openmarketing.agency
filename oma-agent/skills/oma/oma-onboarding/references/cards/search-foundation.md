# Brand: search foundation

The brand core is done. Load `oma-brand` with `skill_view` and do its **Search foundation** row, following `references/search-foundation.md` in `oma-brand` to the depth it asks. This is the shared search evidence every SEO campaign plans from, so record what you observe and mark what you could not measure; never estimate a number you did not see.

1. **Domains and properties.** From `knowledge-base.md`, the website, its footer and its sitemap, list every host the brand publishes on (storefront, marketing site, blog, docs, help, app). Note when a channel such as the blog lives on a third-party host, because links and rankings then accrue to that host. For each host, record whether a connected Search Console or Bing Webmaster property covers it; a domain property does not cover a different registrable domain.
2. **Page inventory.** Read `robots.txt` and the sitemaps with the bundled `seo` helper scripts or `web_extract`, and group the pages by type with counts and two or three sample URLs each.
3. **Platform.** Record the CMS or framework, how pages render (server, client or static), and the likely route for a change (repository, CMS connector, or the owner).
4. **Search demand.** Build a keyword universe of at least three groups from the product, the categories, the buyer's problems, comparisons and the brand name. Give each group its intent, a few seed queries, the page type that should rank and the evidence. Use Search Console or Bing data when a property is connected; otherwise use public search results and mark volumes unmeasured.
5. **Search competitors.** For the top groups, note the domains that actually rank. They are often publishers, marketplaces or review sites rather than the brand's business competitors.
6. **Quick baseline.** Run a mobile page-speed sample on two or three templates when the helper or a browser is available, spot-check indexability on the same URLs, and sample two or three buyer questions on a public AI answer surface if one is reachable. Record what was unmeasured and why.
7. **Eligibility and maturity.** Decide local, international, ecommerce, video and app eligibility with a reason each, then the program maturity (`new`, `growing` or `established`) and the gaps a campaign must fix first.

Write `research/search.md` (the narrative, citing each source) and `research/search/foundation.yaml` (the structured record the reference describes). Merge `research: {search_report: research/search.md}` into the config.

Not in this card: fixes, outreach, content drafts, the playbook or campaigns. Do not log in to any property or connect accounts; use connected read-only access only where it already exists.

**Check:** `{python} {validate_search} {brand}` passes, and `{python} {campaign} validate brand {brand}/config.yaml` passes.
