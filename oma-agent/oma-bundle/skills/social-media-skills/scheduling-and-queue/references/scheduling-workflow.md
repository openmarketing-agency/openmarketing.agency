# Scheduling workflow in OMA

Every finished post or reply becomes one OMA publication with an exact go-live time. OMA holds it
until then, applies Approvals by campaign mode, and the publisher sends it.

## Now, scheduled, or queued

- **Now** — replies and urgent items: `scheduled_at` is the current time. It goes out as soon as it
  is approved.
- **Scheduled** — a planned post: `scheduled_at` is the exact time, with offset, in the brand's time
  zone (for example `2027-01-12T09:30:00-06:00`).
- **Queued** — "add to the queue" means: read the calendar, take the next free slot that fits the
  plan's cadence for that account, and save it with that time.

## Order of work

1. **Destination** — the campaign's connected account on that platform (read-only account tool).
2. **Media** — a public HTTPS URL for each file, with alt text.
3. **Validate** — against `channels/<platform>.md`; OMA re-checks on save.
4. **Time** — read `publications calendar`, space posts on the same account, then pick the time.
5. **Save and read back** — `publications save`, then `publications show <id>`; record the ID.

## Batching and spacing

- Save a month's plan as individual publications, each with its own time; the Console calendar
  shows the plan and reviewers can move times there.
- Respect the plan's cadence per account; don't stack posts on one account within the same hour.
- Keep the `scheduled_at` that `show` returns when updating a draft: a reviewer may have moved it.

## Dedup

- Before saving, check the calendar and the task for an existing publication of the same content
  and account; update it with `--id/--revision` instead of saving a second one.
- After an unclear delivery outcome, the publisher checks the platform before any resend.
