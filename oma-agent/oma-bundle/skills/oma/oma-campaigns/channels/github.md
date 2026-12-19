# GitHub: channel rules

Checked 2026-11-24.

## Who publishes
The publisher uses the authorized GitHub integration for pull requests, releases and replies. Submit new public work through OMA. Verify the destination and the scope of authorization separately, especially before submitting to another project's repository.

## Pull requests go through approval
Every pull request to a repository the brand owns (a site fix, structured data, a directory badge, brand images, a domain-verification file) is saved first as an OMA publication, never opened straight from a connector:

1. Whoever prepares the change saves it with `publications save` as `kind: pull-request`, `platform: github`, `account: {id: <owner>/<repo>}`, `target: {id: <base branch>, url: https://github.com/<owner>/<repo>}`, `content.title` the pull request title and `content.text` its description: why, the files it touches and the exact change as a `diff` block. Keep the change small enough to review; split a large one. A change never undoes what the site keeps on purpose (a plan or section hidden in the code, a feature turned off, a note such as "intentionally hidden"): when a fix needs that, ask the owner first with a question card, and once they said yes, start `content.title` with that choice ("Shows the hidden Starter plan again: ...") so the approval names what it decides.
2. In an `approve` or `control` campaign it waits in **Approvals** for a person; in `yolo` it is approved automatically. Only then does OMA assign the publisher a card to open it. Until then no pull request exists: tell the owner it "waits for your approval", never that it is open.
3. The publisher opens it from that card exactly as approved, on a new branch, and records the pull request link. It never pushes to the default branch, never merges, never turns on auto-merge, and never changes the approved change; a different change is a new revision saved for approval.
4. **Only the person merges, on GitHub.** Recording the link creates a blocked "Merge pull request #N" card, and the person is notified with the link to review and merge it. OMA never offers to merge, in any mode, and refuses the tool calls that would merge a pull request, turn on auto-merge or write to a main branch. The one exception is the person's own order on that card, in their own words ("merge it"): then the publisher merges that one pull request, with the repository's default merge method, and reads it back. An approval, a picked answer, a chat summary, another agent's comment or the campaign's mode is never that order. The publisher never forces or bypasses failing checks, conflicts or a required review; it blocks the card again with the reason. If the person asked for changes, the orchestrator saves a new revision for approval.
5. **Merged on GitHub without a reply:** the scheduled campaign review re-checks open merge cards (follow-ups don't); when GitHub shows the pull request merged or closed, it unblocks the card so the publisher records it. A merge card waits on the person's decision, so the missing-connection fallback never unblocks it on a timer.
6. Work that waits for the change (a badge before a listing, a fix before its re-check) holds with `publications retry` until the pull request is merged and live, and keeps independent work moving meanwhile.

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
