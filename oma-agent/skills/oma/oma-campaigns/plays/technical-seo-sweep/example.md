# Example: Northwind Atlas

A made-up business, to show the play producing real work. Don't copy its details into a real campaign.

## Business
Northwind Atlas sells route-planning software to regional delivery fleets. The marketing site runs on Next.js at `northwindatlas.com`, the product docs are on a hosted docs platform at `northwind-atlas.docsplatform.io`, and the code lives in a connected GitHub repository. Search Console has a domain property for `northwindatlas.com`; Bing Webmaster Tools is not connected. The search foundation found 140 docs pages outside the domain property, client-rendered pricing tables, and no Organization markup.

## Why this idea
Idea 21 (Technical SEO sweep). Search is a priority in the playbook's standard program, and the foundation's gaps are technical: the docs host, rendering, and missing markup.

## Campaign
```yaml
id: site-health
name: Technical SEO & Site Health
description: Keep the Northwind Atlas site and docs fast, crawlable and indexed under the brand's own domain.
orchestrator: site-health__orchestrator
agents: [site-health__orchestrator, site-health__technical-auditor, site-health__publisher]
integrations: [google-search-console, bing-webmaster-tools, github]
integration_categories: [analytics, "seo & ai visibility", "developer tools"]
goals:
  - Fleet operations managers reach Northwind Atlas pages that load fast on mobile and are indexed under northwindatlas.com; measure lab speed on a fixed 10-URL sample, field Core Web Vitals and indexed versus submitted pages, with targets after a two-week baseline.
plans:
  - "Baseline (technical-auditor): record mobile lab LCP, CLS and Total Blocking Time with the bottleneck for the home, pricing, one feature page, one blog post and two docs pages. Mark field data unmeasured until a Google API key exists."
  - "Architecture (technical-auditor): recommend moving the docs from northwind-atlas.docsplatform.io to northwindatlas.com/docs with redirects, or adding its own Search Console property; the operator decides."
  - "Crawl and index (technical-auditor): compare robots.txt, sitemaps, canonicals and noindex on the sample; inspect the sample in Search Console."
  - "Rendering and markup (technical-auditor): server-render the pricing table and add Organization, WebSite, Breadcrumb and SoftwareApplication markup matching the visible facts."
  - "Fixes (technical-auditor, publisher): save each scoped fix as a pull request for approval, with a pass criterion; once approved the publisher opens it in the connected repository, and the live pages are re-checked after merge."
  - "Monitor (technical-auditor): re-run the same sample weekly and after each release; queue regressions on this board."
  - "Handoffs: thin or duplicate docs pages go to the Content campaign's handoff folder."
```

## Team
| Agent | Per run | Toolsets | Skills |
|---|---|---|---|
| site-health__orchestrator | The next roadmap step queued, the backlog re-ranked, a five-line review note | file, web, skills, memory, session_search, kanban, integrations | seo-technical, seo-drift, analytics |
| site-health__technical-auditor | One dated audit section with ranked, URL-linked findings and pass criteria | file, web, browser, skills, memory, kanban, integrations | seo, seo-technical, seo-site-audit, seo-sitemap, seo-google, seo-images, schema, site-architecture |
| site-health__publisher | Each approved fix as a pull request with its live re-check | file, web, skills, memory, kanban, integrations | seo-technical, seo-drift |

## First week
- A dated baseline for 10 URLs, with the hero image on the home page and a blocking chat script named as the main bottlenecks.
- The docs-host decision written for the operator, with both options and their redirect plan.
- A URL-prefix Search Console property for the docs host, verified through a meta tag in an approved pull request; Bing stays a one-line note because it isn't connected, and its data is marked unmeasured.
