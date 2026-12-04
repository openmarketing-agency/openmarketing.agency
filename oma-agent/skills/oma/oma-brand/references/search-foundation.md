# Search foundation

The search foundation is the shared, read-only search evidence for the brand. The playbook uses it to decide the SEO program tier, and every SEO campaign plans from it instead of rebuilding its own copy. It has two files under `oma/brand/`:

- `research/search.md`: the narrative, with a dated source for every finding.
- `research/search/foundation.yaml`: the structured record below, checked by `scripts/validate_search.py <path-to-oma/brand>`.

Record what you observed. Mark what you could not measure as unmeasured with the reason, and never estimate a number you did not see. Use the bundled `seo` helpers (`sitemap_discovery.py`, `fetch_page.py`, `pagespeed_check.py`, `render_page.py`) when their runtime is ready, `web_search` and `web_extract` otherwise. Connected Search Console or Bing data is read-only evidence; don't connect or log in to anything.

## `foundation.yaml`

```yaml
as_of: 2026-12-04
maturity: new                      # new | growing | established
properties:                        # every host the brand publishes on
  - host: www.example.shop
    role: storefront               # storefront | marketing_site | blog | docs | help | app | other
    owned_domain: true             # false when the host belongs to a platform (for example example.wordpress.com)
    search_console: verified       # verified | not_covered | not_connected | unknown
    bing: not_connected            # verified | not_covered | not_connected | unknown
    note: Domain property covers example.shop only.
  - host: example.wordpress.com
    role: blog
    owned_domain: false
    search_console: not_covered
    bing: unknown
    note: Blog links and rankings accrue to wordpress.com, not the store.
pages:
  source: sitemap                  # sitemap | crawl_sample | manual
  groups:
    - type: product                # home | category | product | pricing | feature | landing | comparison | blog | docs | help | location | other
      host: www.example.shop
      count: 11                    # null when the count could not be observed
      samples: ["https://www.example.shop/products/classic"]
platform:
  stack: Nuxt (Vue 3)
  rendering: server                # server | client | static | mixed | unknown
  change_route: unknown            # repository | cms | owner | unknown
keywords:
  source: public_serp              # search_console | bing | paid_provider | public_serp
  groups:
    - name: Comparison with the category leader
      intent: comparison           # informational | commercial | comparison | transactional | navigational | local
      seeds: ["brand-a vs brand-b", "brand-a alternatives"]
      target_page_type: comparison
      evidence: research/search.md#demand
    - name: Product category for a buyer
      intent: commercial
      seeds: ["lightweight clogs for women", "best everyday clogs"]
      target_page_type: category
      evidence: research/search.md#demand
    - name: Care and sizing questions
      intent: informational
      seeds: ["how to clean foam clogs", "clog sizing guide"]
      target_page_type: help
      evidence: research/search.md#demand
search_competitors:
  - domain: publisher.example
    groups: [Comparison with the category leader]
baseline:
  measured: [page_speed, index_spot_check]   # what this card measured
  unmeasured:
    - {what: field_core_web_vitals, reason: No Google API key for CrUX.}
eligibility:                       # every key, each with eligible and reason
  local: {eligible: false, reason: Online only; no locations or service area.}
  international: {eligible: false, reason: Sells to the United States only.}
  ecommerce: {eligible: true, reason: Product pages with prices; checkout not live yet.}
  video: {eligible: false, reason: No video library.}
  apps: {eligible: false, reason: No mobile app.}
gaps:
  - The blog is hosted on a platform domain, so search equity does not reach the store.
  - No Search Console property covers the blog host.
```

## What the playbook takes from it

- **Tier.** `new` sites with thin demand evidence usually start `standard`; a brand that depends on search, or a user who asks for full SEO, is `comprehensive`.
- **Ownership.** Hosting and property gaps go to Technical; keyword groups to Content; AI answer questions to AI Search; search competitors and link targets to Authority; eligibility decides Local and the conditional workstreams.
- **Measurement.** A host whose property is `not_covered` or `not_connected` can't supply a Search Console baseline. The campaign's first step records a public sample and asks the operator for the missing property.
