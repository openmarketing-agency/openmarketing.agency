# Example: Fieldnote

A made-up business, to show the play producing real work. Don't copy its details into a real campaign.

## Business
Fieldnote is a note-taking app for field researchers, sold by subscription. It has about 2,400 subscribers in Listmonk, collected with double opt-in from the signup form and the blog, and has sent nothing for three months. The brand record has a saved palette, two fonts, a logo and a design system. The blog publishes two posts a month and the changelog ships something most weeks.

## Why this idea
Idea 37 (weekly newsletter). The list already exists and has consent, and there is steady material to send, so the gap is a consistent issue that people recognise and click.

## Campaign
```yaml
id: newsletter
name: Fieldnote Weekly
description: A weekly Fieldnote issue on an on-brand template, built from the changelog, the blog and field tips.
orchestrator: newsletter__orchestrator
agents: [newsletter__orchestrator, newsletter__designer, newsletter__writer, newsletter__publisher]
integrations: [listmonk]
integration_categories: ["email newsletters"]
goals:
  - Subscribers to the Fieldnote list read and click every issue, and the newsletter drives trial upgrades; track clicks per issue and upgrades from newsletter links, with targets after a four-week baseline.
plans:
  - "Get the issue and announcement templates made from the brand and approved."
  - "Send an issue every Tuesday on the issue template: one changelog item, one blog post, one field tip."
  - "Use the announcement template only for launches, at most once a month."
```

## Team
| Agent | Per run | Toolsets | Skills |
|---|---|---|---|
| newsletter__orchestrator | Next issue planned and queued, plus a weekly review note | file, web, skills, memory, session_search, kanban, integrations | email-and-newsletter, emails, analytics |
| newsletter__designer | One template with a preview and the sections the writer fills | file, web, skills, memory, kanban | design-and-templates, brand-profile, emails |
| newsletter__writer | One issue with three subject lines, preview text and the body | file, web, skills, memory, kanban | email-and-newsletter, emails, copywriting, humanizer |
| newsletter__publisher | Approved templates and issues in Listmonk, test sends checked, sends scheduled | file, web, skills, memory, kanban, integrations | emails |

## First week
- The issue and announcement templates from the brand design, approved and added to Listmonk.
- The first issue planned, written on the approved template and scheduled for Tuesday.
- A baseline of list size and the last three months' click rate.
