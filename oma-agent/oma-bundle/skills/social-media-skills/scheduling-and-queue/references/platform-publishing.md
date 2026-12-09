# Platform publishing rules

The per-platform rules OMA publishes against live in one place, so they stay in step with the
checks OMA runs on save:

- `channels/<platform>.md` in `oma-campaigns` — who posts, formats and media, limits, what each
  refusal means and what to do, and the actions the platform's API can't do (those go to a person
  as one to-do).
- `hermes_cli/oma_campaigns/schemas/platform-rules.json` — the limits OMA enforces when a draft is
  saved (lengths, media counts and types).

## Checks before saving

- [ ] The connected account's type can publish this (e.g. Instagram Business or Creator).
- [ ] Text length, hashtags and links fit the platform.
- [ ] Media count, type, aspect ratio and size fit, each with a public HTTPS URL and alt text.
- [ ] Threads and links-in-first-reply are split with a `---` line.
- [ ] AI-made media is labeled where the platform requires it.

Specs change; re-check the sources listed at the end of each channel file before relying on one
that is more than three months old.
