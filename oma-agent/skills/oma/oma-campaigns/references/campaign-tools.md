# Plan the tools a campaign needs

Use the campaign’s goals and ordered plan to identify actual dependencies. Keep native work and authorized provider actions with the plan step they support.

## Choose tools from the work

1. Read the saved brand channels and integration evidence. Use the [Composio toolkit catalog](https://docs.composio.dev/toolkits) to confirm provider capabilities. A public account, vendor script, or signup form is evidence of a provider, not account access. Check the intended account and live capability before relying on it.
2. Start with the plan step and its deliverable. Give the role enough native `file`, `web`, or other toolsets to finish a useful first step and record the evidence. Confirm any named action’s schema with `tool_search` or toolkit-scoped `COMPOSIO_SEARCH_TOOLS` when connected. For an existing managed provider, check the tools exposed by that deployment. Plan a step on a connector only for an action it can do; where a channel file says no connector can (for example social profile edits on X, Reddit and Instagram), plan the step as a person step from the start ([profile fields](../channels/README.md#corrections-to-the-brands-own-profiles-and-listings)).
3. Preserve the campaign’s selected integrations and declare providers the plan actually uses in `integrations`. Declare only tools the operator can connect: an OMA local app, a Composio toolkit marked `managed` (one-click sign-in), `instant`, or `auth: none` / `auth: dcr` (no sign-in, or a sign-in that needs no developer app, such as Toolfound MCP and Product Hunt MCP) in `hermes_cli/oma_campaigns/schemas/integrations.json`, or one the campaign already routes. Other Composio toolkits need the operator's own credentials, so leave them out and plan the step with a connectable or native tool; campaign creation refuses them. The `integrations` command lists the brand's observed providers that need them under `own_credentials`. For a social platform among them (X, TikTok, Threads), follow the channel file's Connection section: name it once in the proposal as starting when the brand adds its own app in Campaign → Tools. Direct the operator to **Campaign → Tools** in Console to configure a missing connection. Give every provider step a fallback with the connected or native tools, whether or not the provider has been chosen: a step never waits for its connection and runs on the fallback ([missing connections](../channels/README.md#a-missing-connection-is-never-a-blocker)).
4. Plan tasks to run with the other campaigns paused. Follow the [destination and blocker rules](../channels/README.md): use a usable campaign connection by default, never substitute for an explicit destination, and keep independent work moving. Missing analytics can leave a metric unmeasured while research and writing proceed. Submit new publications through OMA; a connector delivers the assigned revision, not a separate path around the handoff.

## Fill missing channels with OMA's local apps

OMA can host some apps for the brand on this machine. The campaign manager's `integrations` command lists them under `local_apps`, with what each provides and whether the brand's evidence suggests it:

| App | Provides | Suggest when |
| --- | --- | --- |
| `wordpress` | Blog and website | The brand has no blog (`channels.blog` is `not_found`). |
| `ghost` | Blog with members and newsletter | The user prefers Ghost to WordPress. Suggest one blog app, not both. |
| `listmonk` | Newsletter and mailing lists | The brand has no newsletter (`channels.newsletter` is `not_found`). |
| `umami` | Website analytics | No analytics provider was observed on the brand's site. |
| `shlink` | Short links with click counts | The campaign needs to count clicks on links it shares. |
| `openscreen` | Product demo videos | The campaign records a software product. |

1. When a plan needs a channel the brand doesn't have, add the matching app's ID to `integrations`. For example, an SEO or content campaign for a brand with no blog adds `wordpress`. Don't add an app for a channel the brand already has, or for one nobody has checked yet. Check first.
2. Plan the first deliverable so it doesn't wait on the app: research, briefs and drafts can start before the site exists.
3. Tell the user in your reply which local apps you suggested and why. Each one is in **Campaign → Tools**, where they can install the app and connect it as **OMA-managed (Local)**. If they'd rather use their own provider, they can connect that there instead. Don't claim an app is installed or connected until Campaign → Tools shows it as connected.

## Evidence and access by deliverable

| Work | First useful output | Access to verify |
| --- | --- | --- |
| Technical SEO & Site Health | Measure public templates on mobile first, then audit index controls, canonical signals, links, and markup. Save the evidence and a ranked fix list, then retest the same samples. | Verify the Search Console or Bing property before interpreting provider index and crawl data. Keep public diagnostics and a reviewable patch or fix brief available while connections are pending. [Technical SEO tasks](seo-capabilities.md#2-technical-seo--site-health) |
| AI Search & Citations (GEO) | Save a fixed question cohort and a table of verifiable citations. Inspect public sources and draft an evidence-backed improvement. Resample under comparable settings, or record the coverage gap. | Verify which engines and locales the source actually measures. Keep native reporting and provider API samples separate. [AI Search tasks](seo-capabilities.md#4-ai-search--citations-aeogeo) |
| Brand mentions and launch outreach | Use `web_search`, `web_extract`, and `file` to verify mentions, select relevant editors or partners, and prepare internal pitch drafts with supporting evidence. | Check the verified outreach mailbox before writing a provider draft. Sending requires authority for the exact recipient and content. Separate public mentions from property-owned backlink reports. |
| Prelaunch list and first drop | Audit the public signup journey, draft the welcome and launch sequence, and specify consent and conversion checks. | Verify the actual email service, opt-in audience, analytics events, and storefront before relying on their data. Subscriber and send work needs a separately authorized delivery path. |
| Social and community | Use `web_search`, `web_extract`, and `file` for permitted public listening and internal drafts. Pick channels, audiences and compatible formats that fit the brief. | Choose the destination before saving for delivery ([social publishing](social-publishing.md)); write an internal or unroutable draft if it can't be resolved. Verify write access and applicable limits before delivery. For Reddit, work through a connected user account in relevant existing subreddits. |

For Content, Authority and Local SEO, the program tiers and workstreams, and detailed provider capabilities, see [SEO capabilities](seo-capabilities.md#choose-connectors-free-first). For external social and email activity, follow the [channel rules](../channels/README.md).

### Prelaunch and first release

Choose the measurable conversion available today and the conversion the launch will open. Write the applicable stages in the campaign’s primary plan. Give each stage an owner, a deliverable, acceptance evidence, and the next action or fallback.

1. **Verify capture.** Audit the landing page and signup path. Test an approved signup into the intended list and record the response, consent record, confirmation and unsubscribe path. When capture fails, document the error and queue a scoped fix or patch proposal before increasing traffic.
2. **Prepare the release.** Validate the available storefront or product, mobile experience, offer, date, fulfillment or onboarding, sender and test delivery. Prepare the landing page, announcement sequence, campaign links and a testable launch checklist. Leave unavailable purchase or signup events unmeasured.
3. **Choose where to launch.** Name the audience, asset, date or launch condition, and tracking link for each venue. Use venues where the buyers are. For launch boards (Product Hunt, TinyLaunch, Toolfound, SaaS Page, LaunchOnIt, DevHunt, Fazier, Peerlist), follow the [product launch guide](product-launches.md): free launches only, a person approves each one, and OMA keeps each launch page and sends it to the person. [Product Hunt’s homepage criteria](https://help.producthunt.com/en/articles/9883485-product-hunt-featuring-guidelines) exclude commerce sites and off-topic non-tech submissions. Toolfound is for software products; use relevant footwear editors, creators, or retailers for a physical-product campaign.
4. **Launch and verify.** After the release conditions and approvals are met, follow the handoff for the exact sender, audience, content and venue. Verify the live URL and a successful conversion through the release path. Record delivery, link, checkout or onboarding failures and who handles them.
5. **Measure and follow up.** Compare new signups, sends and relevant purchases or activations by source against the baseline. Handle unsubscribes and support questions through approved paths. Save the launch recap, follow-up decisions, and the next review date.
