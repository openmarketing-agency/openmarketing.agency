# Channel rules

One file per channel, shared by every campaign that uses it. Follow the rules for every channel used in the campaign's plans. Each agent's SOUL points to the files for the channels it works on, and the publisher's always does.

These rules cover the platform and the law. Craft rules live in each play's `rules.md`; business-specific constraints go in the campaign's `plans` and relevant personas.

The publisher uses the campaign's authorized official connector when it supports the exact action, account, and target and the platform and venue permit it.

- **New posts and replies:** Save the exact revision in OMA. Let OMA route it; the publisher claims the assigned task and sends only that revision. If OMA reports a pending decision, do not deliver around it.
- **Authorized live edits:** Apply only the requested changes and verify them without requesting new-publication approval.
- **Access:** Neither path grants access or overrides platform, venue, or budget rules. If a write can't proceed, carry forward the draft, an authorized alternative, or a handoff instead of stopping the rest of the work.

Each social file also lists the formats and media the platform accepts, what to do when the platform says no, and how to handle public questions. OMA checks saved posts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`; keep both in step. The [social publishing guide](../references/social-publishing.md) covers account choice, media sourcing and retries for every platform.

**Cadence is a planning default.** Suggested posting frequencies are starting points; adapt them to the campaign, audience, capacity, and venue. Treat actual provider limits, consent, and budget rules separately: those still apply at delivery.

Rules change. Each file says when it was checked; re-check the sources before relying on a file that is more than three months old. To change rules for one business, copy a file to `oma/plays/channels/<channel>.md` under the default Hermes home and edit the copy; it takes precedence over the bundled file.
