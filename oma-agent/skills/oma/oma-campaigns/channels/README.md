# Channel rules

One file per channel, shared by every campaign that uses it. Follow the rules for every channel used in the campaign's plans. Each agent's SOUL points to the files for the channels it works on, and the publisher's always does.

These rules cover the platform and the law. Craft rules live in each play's `rules.md`; business-specific constraints go in the campaign's `plans` and relevant personas.

## Choose the destination before saving

Honor the user's exact destination and restrictions. If the request is draft-only, keep the draft out of delivery even when the destination is known. Otherwise, when no destination is specified, use the campaign's connected account or site that fits the brief and supports the intended action. Use the campaign plan and connected accounts to resolve a clear fit; don't ask just because a social handle is unfamiliar or a connected WordPress site is locally managed. Don't broadcast to every connection or silently substitute an account, site, or channel when the specified one is unusable.

Read-only discovery can identify the account or site, but cannot establish write capability. Check what the connector supports for the exact action and target; the publisher verifies its access before writing. Do not inspect credentials or make a test write to resolve a destination.

- **New posts and replies:** Save one explicit destination per publication (and the original target for a reply, with [what it answers](../references/social-publishing.md#what-a-reply-answers)), with its exact go-live time in `scheduled_at` (see [When it goes live](../references/social-publishing.md#when-it-goes-live)). Read back the saved revision and let OMA route it. The publisher delivers only the assigned, approved revision unchanged through the authorized connector and records the verified URL or receipt. If OMA reports a pending decision, do not deliver around it.
- **Authorized live edits:** Apply only the requested changes and verify them without requesting new-publication approval.

## Solve it before asking a person

A campaign runs on its own. Before any question or Blocked card, work through these in order, and stop at the first that works:

1. **Find it yourself.** Facts, edit pages, help and support pages, correction forms, support addresses and account settings are on the venue's site, the brand record, saved facts and the campaign's saves. Use `web_search`, `web_extract`, the browser and `read_file`. Never ask a person for something a page, file or connected tool can tell you.
2. **Do it with what is connected.** Use the connected account, CMS, repository, mailbox or the directory account OMA keeps, including setting something up through it (such as adding and verifying a search property, below).
3. **Let OMA's gates decide approval.** Save new public work through OMA (a publication or a pull request) and Approvals applies the campaign's mode. An approve-mode campaign can also send replies without review (Campaign → Setup → Publishing at `/campaigns/<id>?view=settings`, or `replies <id> auto`); posts still wait for a person. Never raise a card asking a person to "authorize", "confirm" or "approve" work: either OMA's workflow gates it, or the campaign's plan already authorizes it ([corrections](#corrections-to-the-brands-own-profiles-and-listings)).
4. **Fall back and keep going.** Do the part you can, record what is unmeasured or skipped, and move to the next independent step.

Only these are left for a person: signing in to connect an account, a password or other secret, a payment, a CAPTCHA that every step in [CAPTCHAs and bot checks](#captchas-and-bot-checks) failed to clear, a fact that would be false if guessed and that no source states (legal name, street address, phone), a pull request's merge decision, a destination the user named that can't be used, and an action no connected tool, API or permitted route can do. For those, block only that action, as below, and give the exact steps, text and files so it takes the person a minute. AI-made images and video are never on this list: they post like any other media ([AI-made media](../references/social-publishing.md#ai-made-images-and-video)).

## CAPTCHAs and bot checks

Clearing the CAPTCHA is part of the submission, not a reason to stop. The operator wants every approved submission to go through, so the agent clears CAPTCHAs and bot checks itself (reCAPTCHA, hCaptcha, Cloudflare Turnstile, "Verify you are human" checkboxes, distorted text, picture grids). A CAPTCHA is never a reason to skip a directory or board, to finish with `captcha_only`, or to ask a person while a step below is still untried. One refusal proves nothing: these checks score each attempt, and a check that refuses once often passes on a fresh page or a few minutes later.

Do all of it in OMA's Camofox browser (its `browser_*` tools), never in any other browser: Camofox keeps the role's sign-ins and passes most checks with no puzzle, and its tab is what a person sees if one is needed. Work through every step in order and continue the submission as soon as one works:

1. **Wait and look again.** Many checks pass on their own in Camofox, often within 30 seconds: wait 5–10 seconds, take a fresh `browser_snapshot`, and keep looking for up to a minute. Reload the page once if it is still there.
2. **Click it like a person.** For a checkbox ("Verify you are human", "I'm not a robot"), scroll the widget into view, find the checkbox in the page snapshot (it may sit inside the widget's frame; Turnstile's box is at the widget's left edge) and click it (`browser_click`), then wait 5–10 seconds and look again. Try up to three clicks, with a reload between them.
3. **Solve the puzzle.** For a picture grid or distorted text, read the challenge and the tiles or characters with vision (`browser_vision`, or a screenshot and `vision_analyze`), then click the matching tiles or type the answer. Use the audio or "new challenge" option when one puzzle is unreadable. Try up to five challenges.
4. **Start fresh.** Close the tab, open the page again in a new Camofox tab (the role's sign-ins stay), fill the form again from the approved copy, and repeat steps 1–3.
5. **Try again later.** When the check still refuses, hold the task with `publications retry` (`retry_at` 30–60 minutes ahead, `reason` "Retrying the CAPTCHA on <venue>") and, when it resumes, go through steps 1–4 once more.
6. **Only then, the fallback.** When the second round fails too, use the venue's CAPTCHA fallback in the task (the person step, or leave it for the end), and say on the task which steps you tried and what the page showed each time.

Record on the task which step cleared the check. A plain question in the page's own text ("What is 2+3?", "Type the word launch") is a form field: answer it.

## When only a person can unblock the work

If the exact destination is inaccessible, conflicting, or still ambiguous after checking authorized sources, keep the useful work. For a new publication that cannot be routed, use `publications save` without `account` or account-choice options to keep it as an unrouted draft. It still needs `scheduled_at`: use the go-live time on the task. Record its ID and the intended target or restriction on the task, and update the same draft once resolved. For an edit, save the proposed change on the task. If delivery is already assigned, keep it tied to that revision and use OMA's reporting or retry path; never re-save or send elsewhere to get around a blocker.

If the team cannot resolve the blocker, put only the affected action in **Blocked / Needs input** on its existing card. If that card can't isolate the blocked action, reuse or create one linked card for the same action and prerequisite, with a stable idempotency key. Include what was checked, the precise question or access action for the person who can resolve it, and a link to the draft, target, or relevant settings (for example, **Campaign → Tools** for a connection). Don't ask for secrets or duplicate a decision already waiting in OMA. Keep independent channels, drafting, and writing that doesn't require analytics moving. Neither route overrides permissions or platform, venue, or budget rules.

### Write a person step as a to-do, with everything in it

When the work is ready and only a person can put it in place (a profile, a manual post), the card hands over finished work; it is not an error report:

- Title and first sentence name the person's action and target, for example "Update Precertly's profiles on X, Reddit and Instagram", never "A person needs to … because the connector refused".
- Put the whole package on the card first: each field's exact text, inline where it fits; every file with its size and a link; where to click on each platform. A preview holds the long version, linked in the first lines.
- Give at most one plain line on why OMA can't do it ("X and Reddit don't let connected apps edit profiles; Instagram has no API"). Leave out error codes, endpoints and scopes.
- End with what happens next: "Reply done here and OMA checks the profiles logged out."

### Ask only for a reconnect the Console can do

Reconnecting in **Campaign → Tools** signs the account in again through the connector's standard sign-in. That fixes an expired or revoked token, a disconnected account or the wrong account. It can't add an OAuth scope the standard sign-in doesn't grant, or switch to another auth method (for example Reddit's `modconfig` scope or X's OAuth 1.0a): the Console has no scope or method choice. When a refusal names such a scope or method, treat the action as one no connected tool can do:

- Never ask a person to reconnect "with" a scope or auth method, or list extra scopes for a reconnect.
- Never send a person to Campaign → Tools to record an approval, a scope or any other setting: it only connects, manages and removes tools.
- If the plan needs the action, make it a person step with the exact text and files; otherwise skip it and note the gap.
- Record the refusal in your saves so later runs don't call that endpoint again.

## A missing connection is never a blocker

A tool the operator hasn't connected, such as Search Console, Bing Webmaster Tools, analytics or a backlink provider, never blocks a card. The campaign's Overview and **Campaign → Tools** already show the person every declared tool that isn't connected, so don't create a card or ask for it.

1. **Fall back in the same run.** Do the action with the connected tools and your own `web`, `browser` and `file` tools, record what the missing tool would have added as unmeasured or skipped, and keep the evidence you did gather:
   - **No Search Console or Bing data:** use public search results and the bundled SEO helpers, and mark volumes and clicks as unmeasured.
   - **No Bing inbound links:** use `web_search`, `web_extract` and any connected backlink provider.
   - **No Bing URL submission:** rely on the sitemap and internal links, and note the submission as skipped.
   - **No analytics:** record the metric as unmeasured.
2. **Mention it once.** One line in the review note and the orchestrator's saves; never a Blocked card, and not again in later reviews.
3. **Use it once it's connected.** When a later run finds the tool connected, queue the work it unlocks once: backfill the baseline, submit the URLs published meanwhile, and start the measured series from that date.

A card blocked only on a missing connection, or only on a person authorizing or confirming work the plan or Approvals already covers, is unblocked by the orchestrator when it triages that block, with a `kanban_comment` saying what to do instead.

### Add a missing search property yourself

When Search Console or Bing Webmaster Tools is connected but no property covers a host the campaign works on, add it instead of asking:

1. Find the toolkit's add-site, verification and sitemap actions with `COMPOSIO_SEARCH_TOOLS` scoped to that toolkit, and confirm each schema before calling it.
2. Add a domain property only when the site's DNS is in reach. Otherwise add a URL-prefix property for the exact host (for example `https://www.example.com/`), which covers that host.
3. Get the HTML meta-tag (or file) verification token and place it through the site's route: the connected CMS where its connector can set the site head or the SEO plugin's verification field, or a `pull-request` publication on the site's repository ([GitHub rules](github.md#pull-requests-go-through-approval)).
4. Once the tag is live, verify the property, submit the sitemap, and start the baseline. In Bing, import the verified site from Search Console when the toolkit offers it; otherwise add and verify it the same way.

Until the property verifies, keep the dated public sample and carry on; a property that can't be added this way is a note in the review, not a Blocked card.

## Corrections to the brand's own profiles and listings

Correcting the brand's own facts where the brand owns the profile or listing is authorized by the campaign's plan, so apply it without asking when all three hold:

- the target is a profile, page or listing the brand owns and OMA can reach (a connected account, the directory account OMA keeps, or a self-serve edit page);
- every new value comes from the brand record or the live site: name, description, category, links, pricing, address and phone, logo and avatar from `oma/brand/logos/`;
- the change is in the campaign's plan, such as Authority's external profiles or AI Search's entity-consistency fixes.

Find each venue's correction channel yourself, in this order: its edit page signed in with the account OMA keeps or the connected account; its own claim or correction form; then its support address from the help pages, written to from the connected mailbox with the exact correction and the brand's evidence. Read every change back and record it. Only an action no connected tool or route can do (for example, an Instagram bio, which has no API) becomes a person step, with the exact text and the file to upload.

Social profile fields (picture, banner, name, bio, link) on X, Reddit and Instagram are such actions through OMA's connectors ([X](x.md#profile), [Reddit](reddit.md#profile), [Instagram](instagram.md#profile)). Plan them as one person step from the start, [written as a to-do](#write-a-person-step-as-a-to-do-with-everything-in-it): the finished kit is the deliverable, so the card asks the person to update the profiles and carries each platform's name, bio, link and website text, the picture and banner files, and where to set them. Don't try the connectors first. Once the person says it's done, check each profile logged out and record the audit.

### The profile kit

Make the kit before the card, and publish it as the campaign preview `profile-kit` so Approvals shows it whole: every field ready to copy and every picture ready to download, on the card itself. A card without the kit's text and files is not a finished person step.

1. The writer writes each platform's fields from the brand record: the display name, the bio at the platform's length, the link and any other field the platform has (category, pronouns, Reddit's About). Exact text, never a placeholder or "TBD".
2. The designer makes the pictures at each platform's size (Instagram avatar 320 × 320 shown in a circle, X avatar 400 × 400 and header 1500 × 500, Reddit avatar 256 × 256 and banner 1920 × 384) as PNG or JPEG files, from the brand's logo and design system.
3. Put them in one folder with a `kit.json` and an `index.html` that shows the same thing, and publish it: `hermes --run-module hermes_cli.oma_workspace.previews publish <campaign> profile-kit <folder> --title "Profile kit"`.

```json
{"platforms": [
  {"platform": "instagram", "account": "@precertly2026", "where": "Instagram app → Profile → Edit profile",
   "fields": {"Name": "Precertly | Prior auth", "Bio": "Prior auth for 2-20 provider practices. A clinician signs every submission.", "Link": "https://www.precertly.site/"},
   "avatar": "instagram-avatar.png"},
  {"platform": "x", "account": "@precertly", "where": "x.com → Profile → Edit profile",
   "fields": {"Name": "Precertly", "Bio": "…", "Location": "Remote", "Website": "https://www.precertly.site/"},
   "avatar": "x-avatar.png", "banner": "x-header.png"}
]}
```

`fields` keeps the platform's own field names in the order its edit page shows them; `avatar` and `banner` are file paths inside the preview. Then block the card (`kind: needs_input`) with a reason that names the action and the kit's link from the publish output, for example "Update Precertly's profiles on Instagram and X with the profile kit: <link>". Approvals reads the `kit.json` of the preview the card links and lays it out per platform. A new version of `profile-kit` replaces the kit; link the version you mean.

The rules above never replace a destination the user named, a publication's approval, a pull request's merge decision, a payment, a password or other secret, or a play channel whose `fallback` is `none`. A write or send that needs an account that isn't connected keeps its draft. The work around them keeps moving.

Each social file also lists the formats and media the platform accepts, what to do when the platform says no, and how to handle public questions. OMA checks saved posts against `hermes_cli/oma_campaigns/schemas/platform-rules.json`; keep both in step. The [social publishing guide](../references/social-publishing.md) covers account choice, media sourcing and retries for every platform.

**Cadence is a planning default.** Suggested posting frequencies are starting points; adapt them to the campaign, audience, capacity, and venue. Treat actual provider limits, consent, and budget rules separately: those still apply at delivery.

Rules change. Each file says when it was checked; re-check the sources before relying on a file that is more than three months old. To change rules for one business, copy a file to `oma/plays/channels/<channel>.md` under the default Hermes home and edit the copy; it takes precedence over the bundled file.
