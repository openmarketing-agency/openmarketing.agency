# Example: Brightpour

A made-up business, to show the play producing real work. Don't copy its details into a real campaign.

## Business
Brightpour sells a countertop cold-brew coffee maker online in the US for $89, with a 2-year warranty and a published lab test of extraction time. Buyers ask AI assistants things like "best cold brew maker for home" and "is a cold brew maker worth it". The site runs on Shopify with a blog the Content campaign owns. SerpApi is connected; no assistant-answer provider is. The search foundation found that answers cite two review sites and a Reddit thread, and the brand's own pages are never cited.

## Why this idea
Idea 22 (AI search and citations). The playbook's comprehensive search program gives AI Search its own campaign because the brand has a first-hand asset, its lab test, that no cited source has.

## Campaign
```yaml
id: ai-answers
name: AI Search & Citations
description: Get Brightpour mentioned and cited when US home brewers ask AI assistants which cold brew maker to buy.
orchestrator: ai-answers__orchestrator
agents: [ai-answers__orchestrator, ai-answers__geo-analyst, ai-answers__writer, ai-answers__publisher]
integrations: [serpapi, google-search-console]
integration_categories: ["seo & ai visibility", "web search & research", analytics]
goals:
  - US home coffee drinkers asking AI assistants about cold brew makers see Brightpour mentioned and its pages cited; measure mentions and owned citations per valid answer over a fixed 20-question set on Google AI Overviews and AI Mode, with targets after a four-week baseline.
plans:
  - "Question set (geo-analyst): fix 20 questions from the search foundation's keyword groups: buying, comparison, how-to and brand."
  - "Baseline (geo-analyst): sample the set on Google AI Overviews and AI Mode through SerpApi; mark assistant answers unmeasured until a provider is approved."
  - "Source gaps (geo-analyst): compare the two cited review sites and the Reddit thread with Brightpour's pages; check crawler access and the rendered product page."
  - "Answer asset (writer): publish a brand facts page and a 'cold brew extraction test' page from the lab report, every number sourced."
  - "Handoffs (orchestrator): the review sites go to Authority's handoff folder, the Reddit thread to Social & Community, and a product-page evidence patch to Content."
  - "Resample (geo-analyst): the same set twice a month, same surfaces and locale; report rates with denominators."
```

## Team
| Agent | Per run | Toolsets | Skills |
|---|---|---|---|
| ai-answers__orchestrator | The next gap queued, handoff briefs written, a five-line review note with rates | file, web, skills, memory, session_search, kanban, integrations | seo-geo, ai-seo, analytics |
| ai-answers__geo-analyst | One dated sample table or one audit, with unmeasured results | file, web, browser, skills, memory, kanban, integrations | seo-geo, ai-seo, seo-sxo, seo-page |
| ai-answers__writer | One sourced answer asset or evidence patch | file, web, skills, memory, kanban | seo-content, seo-content-brief, copywriting, humanizer |
| ai-answers__publisher | Each approved asset live and checked, with the Bing submission | file, web, skills, memory, kanban, integrations | seo-page, schema |

## First week
- The 20-question set saved, and a baseline showing the brand mentioned in 2 of 31 valid answers and cited in none.
- A source-gap note: the cited review sites publish extraction times; Brightpour's lab test is only in a PDF that doesn't render as text.
- The brand facts page drafted, and three handoff briefs sent.
