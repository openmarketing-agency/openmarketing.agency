# Example: Fernleaf Outdoor

A made-up business, to show the play producing real work. Don't copy its details into a real campaign.

## Business
Fernleaf Outdoor sells ultralight camping stoves online in the US, from $64. Its comparison page "Fernleaf vs canister stoves" and its stove category page rank on page two. The search foundation lists three gear publishers and a hiking forum as the domains that rank for its keyword groups. Two gear blogs mention Fernleaf without linking. A Gmail outreach mailbox is connected and the owner approves each pitch.

## Why this idea
Ideas 28 (unlinked mentions), 29 (broken link building), 33 (best-of submissions) and 34 (directory submissions). The playbook's standard search program gives Authority its own campaign because the pages that should rank have almost no relevant links.

## Campaign
```yaml
id: authority
name: Authority & Digital PR
description: Earn relevant links and mentions for Fernleaf's comparison and stove pages from gear publishers and hiking communities.
orchestrator: authority__orchestrator
agents: [authority__orchestrator, authority__outreach-researcher, authority__publisher]
integrations: [gmail, bing-webmaster-tools]
integration_categories: [email, "seo & ai visibility", "web search & research"]
goals:
  - Gear publishers and hiking communities that reach US backpackers mention Fernleaf and link to its comparison and stove pages; measure relevant referring domains to those pages, live mentions and reply rate, with targets after a four-week baseline.
plans:
  - "Baseline (outreach-researcher): log every public mention, link and review of Fernleaf, and the domains linking to the three ranking publishers but not to Fernleaf."
  - "Link targets (orchestrator): the comparison page and the stove category page first, from the Content campaign's keyword map handoff."
  - "Prospects (outreach-researcher): two unlinked mentions, broken gear-list links the stove page can replace, and 'best ultralight stove' roundups, each with audience, evidence and contact policy."
  - "Pitches (outreach-researcher): one sourced pitch per approved venue using the published burn-time test; no performance claims beyond it."
  - "Send and verify (publisher): send approved pitches unchanged from the connected Gmail mailbox, one follow-up at most, and verify each placement live."
  - "Reviews: ask the same honest question of every customer once checkout data is connected; no incentives."
```

## Team
| Agent | Per run | Toolsets | Skills |
|---|---|---|---|
| authority__orchestrator | The next prospect batch queued, link targets updated, a five-line review note | file, web, skills, memory, session_search, kanban, integrations | link-building, public-relations, analytics |
| authority__outreach-researcher | Up to 15 verified prospects and a pitch for each approved one | file, web, browser, skills, memory, kanban, integrations | seo-backlinks, link-building, prospecting, directory-submissions, competitors, copywriting, humanizer |
| authority__publisher | Approved pitches sent, each placement verified live | file, web, skills, memory, kanban, integrations | cold-email, copy-editing |

## First week
- A baseline of 4 mentions, 2 of them unlinked, and 31 referring domains in the link gap.
- 12 verified prospects, each tied to the comparison page or the stove page.
- Two unlinked-mention pitches drafted for approval.
