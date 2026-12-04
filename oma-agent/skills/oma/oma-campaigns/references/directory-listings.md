# Brand Authority directory listings

Use the bundled catalog to find directories that serve the product's buyers. Each supported route uses the approved site and the same connected Gmail address. Review venue requirements when selecting the campaign's listing targets.

## Choose a directory

1. Run `hermes --run-module hermes_cli.oma_campaigns directories --automated` from a trusted campaign role to find supported automatic routes. Use `directories [query] [--niche "General startups/SaaS"]` to search the full catalog by name, audience, or exact niche.
2. Check the official rules for category, region, product maturity, duplicate listings, fees, and submission access. A catalog entry is research evidence. For software, optionally use the Composio actions `TOOLFOUND_MCP_TOOLFOUND_DIRECTORY_MATCHER` and `TOOLFOUND_MCP_TOOLFOUND_INSPECT_PUBLIC_LINK`. Recheck any suggested destination.
3. For a matched row with an `automation` entry, use its exact platform and verification method. Connect `gmail` through Composio and sync tools for the publisher. Declare and connect `toolfound-mcp` as well when the plan includes Toolfound. Use the same approved Gmail address on each draft where the venue accepts it. For matches without an automation route, prepare the copy and record the official submission link and any operator step on the campaign board.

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
| `nowfound` | Put a JSON object with `tagline` and optional `description` in `content.text`. OMA submits to the free Agent API and tracks the response. The maker opens the confirmation email sent to the approved Gmail address. [NowFound agent guide](https://nowfound.app/agents) |
| `awesome-tools` | Put `tagline`, `description`, `submitter_name`, optional category slugs in `categories`, and optional `backlink_url` in a JSON string in `content.text`. Start with the badge already on the product site. OMA requests the free listing, checks screening, and verifies the badge. The directory's eligibility checks apply. [Awesome Tools agent API](https://awesome.tools/llms.txt) |
| `saas-page` | Put the documented Agent API details in `content.text` as a JSON string. The owner creates a key while signed in to SaaS Page with the listing Gmail. From the default OMA Agent profile, use `hermes --run-module hermes_cli.oma_campaigns directory-saas-page-key <connected-email>` and provide the key on standard input. OMA keeps the key private, validates the approved draft, and queues a free launch for review. [SaaS Page Agent API](https://www.saaspa.ge/agents) |
| `shapeless-directory` | Put `tagline`, `description`, `categories`, and `pricing` in a JSON string in `content.text`. The Approvals pane shows the directory terms before delivery. The free listing goes through editorial review and requires the Shapeless badge to publish. [Shapeless agent guide](https://shapelessai.com/ai-tools/agents.md) |
| `feedmystartup` | Put `article` with at least 700 words and `images` with exactly two public image URLs on the product's verified host in a JSON string in `content.text`. OMA sends the article and attachments from the approved Gmail account to the editor. A sent receipt means the submission is awaiting editorial review. [FeedMyStartup submission rules](https://feedmystartup.com/submit-your-startup/) |
| `indielineup`, `theaitoolsdir`, `thedevtoolsdir` | Put the approved `tagline`, `description`, exact category display labels in `categories`, the badge's `listing_slug`, and optional comma-separated `tags` in `content.text` as JSON. These routes use local Chromium and need the venue's badge on the product site. OMA chooses Free, verifies the existing badge, and uses the connected Gmail address as contact. A challenge pauses that submission. [IndieLineup](https://indielineup.com/llms.txt) · [TheAIToolsDir](https://theaitoolsdir.com/llms.txt) · [TheDevToolsDir](https://thedevtoolsdir.com/llms.txt) |

Review the exact draft in **Approvals** in Approve and Control modes. Yolo approves drafts automatically, with explicit review for Shapeless terms. The approved revision queues a publisher task. From that active task, run `hermes --run-module hermes_cli.oma_campaigns directory-submit <publication-id> <revision>`.

Workspace sends the approved copy through the venue's supported route. It handles email verification in the pinned Gmail account and keeps tokens private. Use `hermes --run-module hermes_cli.oma_campaigns directory-status <publication-id>` from a campaign profile to report the result. Treat verification and queued launch states as pending. Record live placement only when the provider confirms it. If a provider prerequisite is missing, surface it on the campaign board. An uncertain write triggers a status check before any further action.
