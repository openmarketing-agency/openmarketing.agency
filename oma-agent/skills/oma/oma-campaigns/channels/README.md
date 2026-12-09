# Channel rules

One file per channel, shared by every campaign that uses it. Follow the rules for every channel used in the campaign's plans. Each agent's SOUL points to the files for the channels it works on, and the publisher's always does.

These rules cover the platform and the law. Craft rules live in each play's `rules.md`; business-specific constraints go in the campaign's `plans` and relevant personas.

## Choose the destination before saving

Honor the user's exact destination and restrictions. If the request is draft-only, keep the draft out of delivery even when the destination is known. Otherwise, when no destination is specified, use the campaign's connected account or site that fits the brief and supports the intended action. Use the campaign plan and connected accounts to resolve a clear fit; don't ask just because a social handle is unfamiliar or a connected WordPress site is locally managed. Don't broadcast to every connection or silently substitute an account, site, or channel when the specified one is unusable.

Read-only discovery can identify the account or site, but cannot establish write capability. Check what the connector supports for the exact action and target; the publisher verifies its access before writing. Do not inspect credentials or make a test write to resolve a destination.

- **New posts and replies:** Save one explicit destination per publication (and the original target for a reply), with its exact go-live time in `scheduled_at` (see [When it goes live](../references/social-publishing.md#when-it-goes-live)). Read back the saved revision and let OMA route it. The publisher delivers only the assigned, approved revision unchanged through the authorized connector and records the verified URL or receipt. If OMA reports a pending decision, do not deliver around it.
- **Authorized live edits:** Apply only the requested changes and verify them without requesting new-publication approval.

## When only a person can unblock the work

If the exact destination is inaccessible, conflicting, or still ambiguous after checking authorized sources, keep the useful work. For a new publication that cannot be routed, use `publications save` without `account` or account-choice options to keep it as an unrouted draft. It still needs `scheduled_at`: use the go-live time on the task. Record its ID and the intended target or restriction on the task, and update the same draft once resolved. For an edit, save the proposed change on the task. If delivery is already assigned, keep it tied to that revision and use OMA's reporting or retry path; never re-save or send elsewhere to get around a blocker.

If the team cannot resolve the blocker, put only the affected action in **Blocked / Needs input** on its existing card. If that card can't isolate the blocked action, reuse or create one linked card for the same action and prerequisite, with a stable idempotency key. Include what was checked, the precise question or access action for the person who can resolve it, and a link to the draft, target, or relevant settings (for example, **Campaign → Tools** for a connection). Don't ask for secrets or duplicate a decision already waiting in OMA. Keep independent channels, drafting, and writing that doesn't require analytics moving. Neither route overrides permissions or platform, venue, or budget rules.

## Don't wait on a missing connection

A tool the operator hasn't connected, such as Bing Webmaster Tools, Search Console or analytics, is a gap to report, not a reason to stop. Ask once, keep working on everything else, and after 1 hour work with what is connected.

1. **Ask once, then keep going.** Block only the action that needs the connection, as above. Name the tool, say what it adds, and link **Campaign → Tools**. Don't wait on that card: queue the campaign's next independent steps in the same run, and don't make other cards depend on the blocked one.
2. **Fall back after 1 hour.** On every run, the orchestrator checks the cards blocked only on a missing connection. If the tool is still not connected and nobody has answered 1 hour after the card was blocked, the orchestrator adds a `kanban_comment` with the fallback and unblocks the card with `kanban_unblock`. The assignee then does the action with the connected tools and its own `web`, `browser` and `file` tools. It records what the missing tool would have added as unmeasured or skipped and keeps the evidence it did gather. For example:
   - **No Search Console or Bing data:** use public search results and the bundled SEO helpers, and mark volumes and clicks as unmeasured.
   - **No Bing inbound links:** use `web_search`, `web_extract` and any connected backlink provider.
   - **No Bing URL submission:** rely on the sitemap and internal links, and note the submission as skipped.
   - **No analytics:** record the metric as unmeasured.
3. **Don't ask again.** After the fallback, mention the missing connection in one line of the review note and the orchestrator's saves. Don't create another Blocked card for it unless the person asks or the plan changes.
4. **Use it once it's connected.** When a later run finds the tool connected, queue the work it unlocks once. For example, backfill the baseline, submit the URLs published while it was missing, and start the measured series from that date.

The fallback never replaces a destination the user named, a publication's approval, a pull request's merge decision, a payment, a password or other secret, a write or send that needs the missing account (save the draft instead), or a play channel whose `fallback` is `none`. Those stay blocked until a person acts, and the work around them keeps moving.

Each social file also lists the formats and media the platform accepts, what to do when the platform says no, and how to handle public questions. OMA checks saved posts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`; keep both in step. The [social publishing guide](../references/social-publishing.md) covers account choice, media sourcing and retries for every platform.

**Cadence is a planning default.** Suggested posting frequencies are starting points; adapt them to the campaign, audience, capacity, and venue. Treat actual provider limits, consent, and budget rules separately: those still apply at delivery.

Rules change. Each file says when it was checked; re-check the sources before relying on a file that is more than three months old. To change rules for one business, copy a file to `oma/plays/channels/<channel>.md` under the default Hermes home and edit the copy; it takes precedence over the bundled file.
