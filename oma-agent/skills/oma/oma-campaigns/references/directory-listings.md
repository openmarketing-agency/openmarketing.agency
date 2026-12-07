# Brand Authority directory listings

Use the bundled catalog to find directories that serve the product's buyers. Each supported route uses the approved site and the same connected Gmail address. Review venue requirements when selecting the campaign's listing targets.

## Choose a directory

1. Run `hermes --run-module hermes_cli.oma_campaigns directories --automated` from a trusted campaign role to find supported automatic routes. Use `directories [query] [--niche "General startups/SaaS"]` to search the full catalog by name, audience, or exact niche. Results list directories with an automatic route or no CAPTCHA (`captcha: "None seen"`) first. Plan those first: they need nobody. Add directories with a CAPTCHA as a separate, later batch, since a person solves one step for each; `--no-captcha` leaves them out.
2. Check the official rules for category, region, product maturity, duplicate listings, fees, and submission access. A catalog entry is research evidence. For software, optionally use the Composio actions `TOOLFOUND_MCP_TOOLFOUND_DIRECTORY_MATCHER` and `TOOLFOUND_MCP_TOOLFOUND_INSPECT_PUBLIC_LINK`. Recheck any suggested destination.
3. For a matched row with an `automation` entry, use its exact platform and verification method. Connect `gmail` through Composio and sync tools for the publisher. Declare and connect `toolfound-mcp` as well when the plan includes Toolfound. Use the same approved Gmail address on each draft where the venue accepts it. Every other catalog entry is delivered by the publisher's browser: use the directory's catalog `id` as `platform` and follow [Any other catalog directory](#any-other-catalog-directory). Skip excluded entries and entries whose `cost` is paid only.
4. Check which chosen directories need a badge or backlink on the product site for the free tier: the routed badge directories below, and catalog entries whose `notes`, `fields` or `account_requirements` mention a badge or backlink. When any does, add `github` to the campaign's `integrations` from the start, so the operator connects GitHub before the campaign runs, and record the repository that deploys the product site in the plan. OMA adds badges only through a pull request on that repository; the operator reviews and merges it.
5. Check each chosen directory's rules about the product URL. Some refuse a free hosting subdomain such as `vercel.app` or `netlify.app`; leave those for when the brand has its own domain, and note them in the plan.

## Facts for listing forms

Listing forms ask for more than the copy: a contact name, founding date, location, stage, competitors, differentiators. Fill them from the approved copy, the brand record, and the answers a person already gave, read with `hermes --run-module hermes_cli.oma_campaigns.publications facts`. For a name field (your name, founder, maker, submitter, first and last name), use the name on the connected Gmail account, or else the brand name, with "Team" as the last name. Never invent other facts. When a required field is still not covered, finish the listing with `error` naming the directory and what it needs, `next_step: needs_input`, and `questions`, one short question per missing detail, worded so the answer fits any directory:

```json
{"error": "Startup Tracker needs the founding date and location.", "next_step": "needs_input",
 "questions": ["Founding date (month and year)", "Company city and country"]}
```

Reuse the same wording for the same detail, such as "Founding date (month and year)", "Company city and country", "Company stage", "Three main competitors", or "Three things that set the product apart", so one answer covers every directory. The person answers in **Approvals**. OMA saves the answers to `facts`, and queues again every listing waiting on them. The researcher can check a directory's live form while drafting and ask early in the same way.

## Badges and backlinks

When a free listing requires the directory's badge or a backlink on the product site:

1. Get the exact badge code from the directory: its submit page, its docs, or the `listing_slug` the route uses.
2. With the connected GitHub tools, create a branch on the product site's repository, add the badge where the site keeps footer or "featured on" links, and open a pull request titled "Add <directory> badge". Never push to the default branch. Put the pull request link on the task.
3. Hold the task with `publications retry` (`reason` "Waiting for the <directory> badge pull request to merge and deploy") until the badge is on the live product page, then continue the listing. For a routed badge directory, save the draft once the badge is live.
4. Without a GitHub connection or a known repository, finish with `error` giving the exact badge code and where to add it, and `next_step: manual`.

## Save and deliver a directory draft

From a campaign profile, pass this JSON shape on standard input to `hermes --run-module hermes_cli.oma_campaigns.publications save`, substituting the venue, verified product details, and the connected inbox. Use the product hostname without `www` for `target.id`. Use a public HTTPS product URL with no query or fragment.

```json
{
  "kind": "directory-listing",
  "platform": "toolfound-mcp",
  "account": {"id": "listings@example.com"},
  "content": {"title": "Example Product", "text": "Describe the product and its intended users."},
  "target": {"id": "example.com", "url": "https://example.com/"}
}
```

| Platform | Listing copy and verification |
| --- | --- |
| `toolfound-mcp` | Put the description in `content.text`. Use a connected Gmail or Google Workspace inbox on the verified product's domain for email-only ownership verification. [Toolfound submission rules](https://toolfound.com/submit) |
| `azn8` | Put an object serialized as a JSON string in `content.text`, with `tagline` and optional `description`. OMA can register its directory account, verify it through the connected Gmail inbox, and publish through AZN8's agent API. [AZN8 agent guide](https://azn8.com/docs/agents) |
| `another-directory` | Put the approved vendor fields in `content.text` as a JSON string with `tagline`, `summary`, `what_it_does`, `who_its_for`, `highlights`, `pricing_model`, `category`, `tags`, and an optional `badge_url`. The free route requires the matching badge already on the approved product page. OMA uses Gmail as the listing contact and verifies the badge before submitting. [Another Directory agent guide](https://another.directory/submit.md) |
| `curlship` | Approve the product page as the listing source. CurlShip fetches its current title and description. Use the connected Gmail as the contact. The free listing goes live without an email confirmation. [CurlShip API](https://curlship.com/llms.txt) |
| `nowfound` | Put a JSON object with `tagline` and optional `description` in `content.text`. OMA submits to the free Agent API, opens the confirmation link NowFound sends to the connected Gmail address, and tracks the listing until it is live. Use only the maker’s own inbox, since NowFound requires the maker’s email and consent. [NowFound agent guide](https://nowfound.app/agents) |
| `awesome-tools` | Put `tagline`, `description`, `submitter_name`, optional category slugs in `categories`, and optional `backlink_url` in a JSON string in `content.text`. Start with the badge already on the product site. OMA requests the free listing, checks screening, and verifies the badge. The directory's eligibility checks apply. [Awesome Tools agent API](https://awesome.tools/llms.txt) |
| `saas-page` | Put the documented Agent API details in `content.text` as a JSON string. The owner creates a key while signed in to SaaS Page with the listing Gmail. From the default OMA Agent profile, use `hermes --run-module hermes_cli.oma_campaigns directory-saas-page-key <connected-email>` and provide the key on standard input. OMA keeps the key private, validates the approved draft, and queues a free launch for review. [SaaS Page Agent API](https://www.saaspa.ge/agents) |
| `shapeless-directory` | Put `tagline`, `description`, `categories`, and `pricing` in a JSON string in `content.text`. The Approvals pane shows the directory terms before delivery. The free listing goes through editorial review and requires the Shapeless badge to publish. [Shapeless agent guide](https://shapelessai.com/ai-tools/agents.md) |
| `feedmystartup` | Put `article` with at least 700 words and `images` with exactly two public image URLs on the product's verified host in a JSON string in `content.text`. OMA sends the article and attachments from the approved Gmail account to the editor. A sent receipt means the submission is awaiting editorial review. [FeedMyStartup submission rules](https://feedmystartup.com/submit-your-startup/) |
| `indielineup`, `theaitoolsdir`, `thedevtoolsdir` | Put the approved `tagline`, `description`, exact category display labels in `categories`, the badge's `listing_slug`, and optional comma-separated `tags` in `content.text` as JSON. These routes use local Chromium and need the venue's badge on the product site. OMA chooses Free, verifies the existing badge, and uses the connected Gmail address as contact. A challenge pauses that submission. [IndieLineup](https://indielineup.com/llms.txt) · [TheAIToolsDir](https://theaitoolsdir.com/llms.txt) · [TheDevToolsDir](https://thedevtoolsdir.com/llms.txt) |

Save the exact draft through OMA. If OMA asks for a decision in **Approvals**, including acceptance of Shapeless terms, wait for the reviewer. OMA queues the revision for the publisher when it is ready. From that active task, run `hermes --run-module hermes_cli.oma_campaigns directory-submit <publication-id> <revision>`.

Workspace sends the approved copy through the venue's supported route. It handles email verification in the pinned Gmail account and keeps tokens private. Use `hermes --run-module hermes_cli.oma_campaigns directory-status <publication-id>` from a campaign profile to report the result. Treat verification and queued launch states as pending. Record live placement only when the provider confirms it. If a provider prerequisite is missing, surface it on the campaign board. An uncertain write triggers a status check before any further action. When the directory already lists or holds the product, OMA skips it without submitting and records "Already listed on <directory>" with the listing link when the directory gives one.

## Any other catalog directory

Use this for a catalog `id` that is not in the table above. The draft is the same shape: `platform` is the catalog `id`, and `content.text` holds the approved listing copy as plain text or JSON with the fields the directory's catalog `fields` lists (tagline, description, categories, pricing, tags, founder name and so on). The publisher needs the `browser` toolset. The listing inbox is a Gmail account connected through Composio, or any other inbox saved once from the default OMA Agent profile with `hermes --run-module hermes_cli.oma_campaigns directory-imap <email>` and JSON `{"host", "port", "username", "password"}` on standard input (use an app password where the provider offers one). Approval works as it does for every listing. The approved revision queues a publisher task that runs these steps without stopping for a person, apart from the blockers below.

1. Claim the revision with `hermes --run-module hermes_cli.oma_campaigns.publications claim <publication-id> <revision>`.
2. Run `hermes --run-module hermes_cli.oma_campaigns directory-account <directory-id> <email>`. It returns the email and the password OMA keeps privately for this directory. `created: true` means no account exists yet. Use these exact credentials and nothing else. Never reuse them on another site or write them to files, tasks, or messages.
3. Note the current Unix time, then open the catalog `submission_url` in the browser.
   - **Sign-up needed.** Register with the email and password. Prefer email sign-up. Use "Sign in with Google" only when the browser already holds that Gmail account's session. Run `directory-account ... --mark registered` once the form is accepted.
   - **Confirmation or one-time code.** Run `hermes --run-module hermes_cli.oma_campaigns directory-inbox <directory-id> <email> --since <unix-time>`. It searches every folder, Spam included, and returns only mail that passed sender authentication for the directory's own domain, or for a form or email service when the message names the directory. Tracking links are followed to the directory's own address. Open the returned link in the browser, or type the returned `code`. When the code is only in an image, the result lists `images`. Read the code with `vision_analyze`, then type it. If nothing is found, wait 30 seconds and check again, up to 10 times, and use the site's resend option once. Then run `directory-account ... --mark confirmed`.
   - **Existing account.** Sign in with the same email and password. Use "Forgot password" with the inbox command if sign-in fails.
4. Before signing up or submitting, search the directory for the product's domain or name. If it is already listed or pending, skip it: do not submit again, and finish with `error` "Already listed on <directory>: <listing URL>" and `next_step: already_listed`. The console shows it as already listed, with the link, rather than as a failure.
5. Fill the submission form from the approved copy only. Use the product URL, name, and inbox from the draft. Pick the closest offered category. Choose the free option. Use [Facts for listing forms](#facts-for-listing-forms) for anything the copy doesn't cover. Upload the brand logo or screenshot from the brand assets when the form requires one. When a submission is confirmed by email, use the inbox command again.
6. Record the result with `publications finish`: `{"provider_id": "<directory-id>:<listing slug or submission id>", "url": "<listing or confirmation page>"}`. A listing in editorial review counts as submitted. Put the review state in the publisher task. When a badge or backlink is required for the free tier, follow [Badges and backlinks](#badges-and-backlinks).

Everything else runs without a person. Only two situations involve one:

- **CAPTCHA, Cloudflare Turnstile, or another bot check.** Do not try to solve or get around it, and never use a solving service. Keep the page open in the browser and run `hermes --run-module hermes_cli.oma_campaigns.publications person-step <publication-id> <revision>` with JSON `{"claim_token", "url", "reason"}` on standard input: the page's address and what to do ("Solve the CAPTCHA on <directory>, then press Done"). Approvals shows the person your tab live, and they work in it there or in the browser window itself. The command returns `done` when they finish, or `waiting` after about two minutes: run it again, up to 8 times. After `done`, look at the page again and continue from where it is. If nobody comes, hold the task with `publications retry` (`retry_at` an hour ahead, `reason` "Solve the CAPTCHA on <directory>") and open the page again when it resumes.

Most bot checks pass with no puzzle in a browser with a real history. Turn on **Use my Chrome sign-ins** for the campaign in Approvals, or from the default OMA Agent profile run `hermes --run-module hermes_cli.oma_campaigns directory-browser <campaign-id> on`. The publisher then browses in a visible copy of the user's Chrome profile, with its sign-ins and cookies, so "Sign in with Google" works too, and a person can work in that window or in Approvals. `off` gives the publisher OMA's browser back and removes the copied sign-ins.
- **Paid-only listing, or a step that asks for payment.** Skip it. Finish with `error` "<directory> lists only paid placements (<price if shown>). Pay, skip, or choose another directory?" and `next_step: manual`.

Finish with `error` and `next_step: manual` also when phone or SMS verification is required, or the directory's terms conflict with the brand's instructions. A required field the copy, brand record and saved answers don't cover is a question for the person: use `next_step: needs_input`.

Do not create more than one account per directory and inbox, and do not resubmit a listing the directory already holds.

## Keep the campaign moving

One directory never holds up the others.

- **A listing waiting on a person is parked.** That covers `needs_input`, `manual`, a CAPTCHA held with `publications retry`, a badge pull request that hasn't merged, and an operator decision. A parked listing does not count toward a plan's "at a time" or batch limit. The limit counts only listings OMA is preparing, submitting, or confirming by email now. When a listing parks, the orchestrator queues the next directory from the shortlist in the same review, until the shortlist runs out. Open questions on parked listings go to Approvals. They never stop the next batch.
- **One directory per publisher card, one attempt per blocker.** When a directory needs something only a person can give, finish or block the card in that run with the exact question. Do not investigate the same blocker again on a later run unless the person's answer, a new email, or a changed page gives something new to try. After two runs that end on the same blocker, finish with `next_step: manual` and leave it for the person.
- **An account that OMA did not create.** When a directory already has an account for the inbox but OMA holds no credentials for it, never register again. For a browser-route directory, use the site's "Forgot password" link with the inbox command, and set the password `directory-account` returns. For a routed directory, finish with `error` "<directory> already has an account for <inbox> that OMA didn't create. Sign in once and reset its password, or skip it?" and `next_step: manual`. In both cases, move on to the next directory.
