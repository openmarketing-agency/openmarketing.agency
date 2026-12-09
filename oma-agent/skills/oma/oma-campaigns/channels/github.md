# GitHub: channel rules

Checked 2026-11-24.

## Who publishes
The publisher uses the authorized GitHub integration for pull requests, releases and replies. Submit new public work through OMA. Verify the destination and the scope of authorization separately, especially before submitting to another project's repository.

## Pull requests go through approval
Every pull request to a repository the brand owns (a site fix, structured data, a directory badge, brand images, a domain-verification file) is saved first as an OMA publication, never opened straight from a connector:

1. Whoever prepares the change saves it with `publications save` as `kind: pull-request`, `platform: github`, `account: {id: <owner>/<repo>}`, `target: {id: <base branch>, url: https://github.com/<owner>/<repo>}`, `content.title` the pull request title and `content.text` its description: why, the files it touches and the exact change as a `diff` block. Keep the change small enough to review; split a large one.
2. In an `approve` or `control` campaign it waits in **Approvals** for a person; in `yolo` it is approved automatically. Only then does OMA assign the publisher a card to open it.
3. The publisher opens it from that card exactly as approved, on a new branch, and records the pull request link. It never pushes to the default branch, never merges, and never changes the approved change; a different change is a new revision saved for approval.
4. Work that waits for the change (a badge before a listing, a fix before its re-check) holds with `publications retry` until the pull request is merged and live, and keeps independent work moving meanwhile.

A directory listing whose submission is itself a pull request to someone else's list is approved as that listing.

## Rules
- Spam and inauthentic activity are banned. No bulk or unsolicited issues, pull requests or comments on other people's repositories, and no fake stars, forks or accounts.
- A pull request to someone else's list follows that list's contribution guide: one entry, in the right section, in their format.
- Replies on issues answer the actual problem, link to docs or a fix, and say when something is a known limitation.
- Release notes describe what changed, with breaking changes first.

## Limits
- At most 1 pull request per external list, and no resubmission after a rejection.
- Never ask for stars in exchange for anything.

## Sources to re-check
- GitHub Acceptable Use Policies: https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies
