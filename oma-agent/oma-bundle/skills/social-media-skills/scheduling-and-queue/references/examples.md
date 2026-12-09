# Worked examples

## 1 — One Instagram post

Brief: a 4:5 stat card for Tuesday morning.

1. Account: the campaign's connected Instagram Business account.
2. Media: the designer's JPEG, hosted at a public HTTPS URL, alt text written.
3. Validate against `channels/instagram.md`: 4:5, caption under 2,200 characters, "link in bio".
4. Calendar: nothing else on that account Tuesday; time `2027-01-12T09:30:00-06:00`.
5. `publications save`, `publications show <id>`; the ID goes on the task. Approvals and the
   publisher do the rest.

## 2 — An X thread with the link in a reply

```
Only 40% of prior auth requests are fully electronic (CAQH Index 2025).
---
The other 60% go through portals, phone or fax...
---
Full breakdown: https://example.com/report
```

Saved as one `post` publication on the connected X account. The publisher posts the opener and
replies to each previous post in order, so the link lands in the last reply.

## 3 — A reply to a comment

The activity check finds a question under our LinkedIn post. The writer drafts a two-sentence answer
and saves a `reply` publication with the comment as `target`, from the account that owns the post,
`scheduled_at` now. It goes out as soon as Approvals passes it.

## 4 — A platform refusal

Delivery returns a rate limit. The publisher runs `publications retry` with the platform's reset
time; OMA holds the card and releases it then. A content refusal (duplicate post) finishes with
`next_step: revise` instead, and the writer revises it.
